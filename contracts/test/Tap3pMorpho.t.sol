// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {TestBase} from "./TestBase.sol";
import {Tap3pHub} from "../src/Tap3pHub.sol";
import {UnderwriterPool} from "../src/UnderwriterPool.sol";
import {MorphoAdapter} from "../src/adapters/MorphoAdapter.sol";
import {ILendingAdapter} from "../src/interfaces/ILendingAdapter.sol";
import {MarketParams} from "../src/interfaces/IMorpho.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockMorpho, MockMorphoOracle} from "./mocks/MockMorpho.sol";
import {MockSwapRouter} from "./mocks/MockSwapRouter.sol";

/// @notice Full test suite for Morpho Blue integration via MorphoAdapter:
///         - Instant Protection (Stage 1 re-borrow, Stage 2 fallback collateral sale, tail bad debt)
///         - Fill-or-Kill syndicated underwriting & pro-rata payouts
///         - Atomic migration of existing Morpho Blue positions via zero-fee flashLoan
///         - Strict encumbrance lockout (original owner blocked on MorphoAdapter AND directly on Morpho)
///         - Market liquidity cap awareness
contract Tap3pMorphoTest is TestBase {
    uint256 constant WAD = 1e18;
    uint256 constant ORACLE_PRICE_SCALE = 1e36;

    address owner = address(0xA11CE);
    address borrower = address(0xB0B);
    address lp = address(0x1001);
    address morphoSupplier = address(0x1002);
    address uw1 = address(0x2001);
    address uw2 = address(0x2002);
    address keeper = address(0x3001);

    MockERC20 weth;
    MockERC20 dai;
    MockMorpho morpho;
    MockMorphoOracle oracle;
    MockSwapRouter swapRouter;

    Tap3pHub hub;
    MorphoAdapter morphoAdapter;
    UnderwriterPool pool;
    MarketParams market;

    function setUp() public {
        vm.warp(1_700_000_000);

        weth = new MockERC20("Wrapped Ether", "WETH");
        dai = new MockERC20("Dai Stablecoin", "DAI");
        morpho = new MockMorpho();
        oracle = new MockMorphoOracle(3200e36); // $3,200 WETH in 1e36 Morpho scale
        swapRouter = new MockSwapRouter();
        swapRouter.setPrice(address(weth), 3200e18);

        // Morpho Blue WETH / DAI market at 86% LLTV
        market = MarketParams({
            loanToken: address(dai),
            collateralToken: address(weth),
            oracle: address(oracle),
            irm: address(0),
            lltv: 0.86e18
        });
        morpho.createMarket(market);

        vm.startPrank(owner);
        hub = new Tap3pHub(owner, address(swapRouter));
        morphoAdapter = new MorphoAdapter(address(hub), owner, address(morpho));

        pool = new UnderwriterPool(
            address(hub),
            address(dai),
            owner,
            UnderwriterPool.PoolParams({
                baseDailyFeeWad: 0.0005e18,
                timeFactorWad: 0.03e18,
                riskSpreadMultiplierWad: 0.0004e18,
                maxCoveragePerLoan: 150_000e18,
                maxUtilizationWad: 0.85e18,
                minDurationDays: 1,
                maxDurationDays: 45,
                maxInitialLtvWad: 0.78e18,
                minProtectedHfWad: 1.4e18
            })
        );
        pool.setAllowedAdapter(address(morphoAdapter), true);
        pool.setAllowedCollateral(address(weth), true);

        hub.setAdapter(address(morphoAdapter), true);
        hub.setPool(address(pool), true);
        vm.stopPrank();

        // Seed Morpho market with $300,000 DAI supply liquidity
        dai.mint(morphoSupplier, 300_000e18);
        vm.startPrank(morphoSupplier);
        dai.approve(address(morpho), 300_000e18);
        morpho.supply(market, 300_000e18, 0, morphoSupplier, "");
        vm.stopPrank();

        // Seed UnderwriterPool with $200,000 DAI
        dai.mint(lp, 200_000e18);
        vm.startPrank(lp);
        dai.approve(address(pool), 200_000e18);
        pool.deposit(200_000e18);
        vm.stopPrank();

        // Seed borrower & FOK underwriters
        weth.mint(borrower, 60e18);
        dai.mint(borrower, 10_000e18);
        dai.mint(uw1, 50_000e18);
        dai.mint(uw2, 50_000e18);
    }

    function _openMorphoPosition() internal returns (bytes32 positionId, address vault) {
        vm.startPrank(borrower);
        (positionId, vault) = morphoAdapter.openPosition(market);
        weth.approve(address(morphoAdapter), 30e18);
        morphoAdapter.supplyCollateral(positionId, 30e18); // 30 WETH = $96,000
        morphoAdapter.borrowUser(positionId, 65_000e18); // $65,000 DAI (~67.7% LTV)
        vm.stopPrank();
    }

    function _setEthPrice(uint256 ethPriceWad) internal {
        oracle.setPrice(ethPriceWad * 1e18); // 1e18 -> 1e36
        swapRouter.setPrice(address(weth), ethPriceWad);
    }

    function test_Morpho_InstantProtection_Stage1ReborrowHappyPath() public {
        log("[Morpho Stage1] Opening Morpho position: 30 WETH ($96k) / 65,000 DAI (86% LLTV)");
        (bytes32 positionId, address vault) = _openMorphoPosition();

        uint256 coverage = 30_000e18;
        uint32 durationDays = 14;
        (bool eligible,, uint256 feeAmount,) = pool.quote(address(morphoAdapter), positionId, coverage, durationDays);
        logWad("Quoted 14d fee for $30k coverage", feeAmount, "DAI");
        assertTrue(eligible, "Morpho quote should be eligible");

        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(morphoAdapter), positionId, address(pool), coverage, durationDays
        );

        // Verify encumbrance blocks borrower via MorphoAdapter AND directly via Morpho Blue
        log("[Morpho Stage1] Verifying borrower locked out on MorphoAdapter & directly on Morpho Blue");
        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.borrowUser(positionId, 1_000e18);

        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.withdrawCollateral(positionId, 1e18);

        vm.expectRevert(); // Morpho/unauthorized
        morpho.borrow(market, 1_000e18, 0, vault, borrower);

        vm.expectRevert(); // Morpho/unauthorized
        morpho.withdrawCollateral(market, 1e18, vault, borrower);
        vm.stopPrank();

        ILendingAdapter.PositionState memory stMid = morphoAdapter.getPositionState(positionId);
        logWad("Protected debt", stMid.debtWad, "DAI");
        assertApproxEqRel(stMid.debtWad, 35_000e18, 0.0001e18, "Debt reduced to $35k");
        assertTrue(stMid.isEncumbered, "Encumbered");

        // ETH crashes to $2,400 during window, recovers to $3,000 before expiry
        log("[Morpho Stage1] ETH crashes $3,200 -> $2,400, recovers to $3,000 at day 14");
        _setEthPrice(2400e18);
        _setEthPrice(3000e18);
        vm.warp(block.timestamp + 14 days);

        uint256 poolBalBefore = dai.balanceOf(address(pool));
        vm.prank(keeper);
        hub.settle(protId, 0);

        ILendingAdapter.PositionState memory stAfter = morphoAdapter.getPositionState(positionId);
        logWad("Post-settlement collateral", stAfter.collateralAmount, "WETH");
        logWad("Post-settlement debt", stAfter.debtWad, "DAI");
        logWad("Pool principal recovered", dai.balanceOf(address(pool)) - poolBalBefore, "DAI");

        assertEq(stAfter.collateralAmount, 30e18, "Zero collateral sold on happy path");
        assertApproxEqRel(stAfter.debtWad, 65_000e18, 0.0001e18, "Debt restored to $65k");
        assertTrue(!stAfter.isEncumbered, "Encumbrance released");
        assertEq(dai.balanceOf(address(pool)) - poolBalBefore, coverage, "Pool received 100% principal");
        assertEq(pool.realizedLoss(), 0, "Zero realized loss");
    }

    function test_Morpho_InstantProtection_Stage2FallbackCollateralSale() public {
        log("[Morpho Stage2 Fallback] Activating $30k protection (10d), crashing ETH -28% to $2,300");
        (bytes32 positionId,) = _openMorphoPosition();

        uint256 coverage = 30_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(morphoAdapter), positionId, coverage, 10);

        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(morphoAdapter), positionId, address(pool), coverage, 10
        );
        vm.stopPrank();

        // Crash WETH to $2,300: 30 WETH * $2,300 = $69,000 -> max safe debt @ 86% / 1.05 = $56,514 < $65,000
        _setEthPrice(2300e18);
        vm.warp(block.timestamp + 10 days);

        uint256 poolBalBefore = dai.balanceOf(address(pool));
        vm.prank(keeper);
        hub.settle(protId, 0);

        (, , , , , , Tap3pHub.ProtectionStatus status, , , , , , , , , uint256 recovered) = hub.protections(protId);
        ILendingAdapter.PositionState memory stAfter = morphoAdapter.getPositionState(positionId);
        logWad("Pool principal recovered", recovered, "DAI");
        logWad("Collateral sold", 30e18 - stAfter.collateralAmount, "WETH");
        logWad("Residual borrower collateral", stAfter.collateralAmount, "WETH");

        assertEq(uint256(status), uint256(Tap3pHub.ProtectionStatus.SETTLED_FALLBACK), "Settled via fallback");
        assertEq(recovered, coverage, "100% underwriter recovery");
        assertEq(dai.balanceOf(address(pool)) - poolBalBefore, coverage, "Pool received full coverage");
        assertTrue(stAfter.collateralAmount < 30e18 && stAfter.collateralAmount > 0, "Partial collateral sold");
        assertTrue(!stAfter.isEncumbered, "Encumbrance released");
    }

    function test_Morpho_InstantProtection_Stage2TailBadDebt() public {
        log("[Morpho TailBadDebt] Activating $30k protection, crashing ETH -45% to $1,800");
        (bytes32 positionId,) = _openMorphoPosition();

        uint256 coverage = 30_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(morphoAdapter), positionId, coverage, 10);

        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(morphoAdapter), positionId, address(pool), coverage, 10
        );
        vm.stopPrank();

        _setEthPrice(1800e18);
        vm.warp(block.timestamp + 10 days);

        vm.prank(keeper);
        hub.settle(protId, 0);

        (, , , , , , Tap3pHub.ProtectionStatus status, , , , , , , , , uint256 recovered) = hub.protections(protId);
        logWad("Partial recovery", recovered, "DAI");
        logWad("Pool realized bad debt", pool.realizedLoss(), "DAI");

        assertEq(uint256(status), uint256(Tap3pHub.ProtectionStatus.SETTLED_FALLBACK), "Settled via fallback");
        assertTrue(recovered > 0 && recovered < coverage, "Partial recovery");
        assertEq(pool.realizedLoss(), coverage - recovered, "Exact bad debt recorded");
    }

    function test_Morpho_FillOrKillIntent_SyndicatedAndProRata() public {
        log("[Morpho FOK] Creating $30k FOK intent ($600 fee, 7d) syndicated 40%/60% by UW1 & UW2");
        (bytes32 positionId,) = _openMorphoPosition();

        uint256 coverage = 30_000e18;
        uint256 fee = 600e18;
        uint64 deadline = uint64(block.timestamp + 6 hours);

        vm.startPrank(borrower);
        dai.approve(address(hub), fee);
        uint256 protId = hub.createFokIntent(address(morphoAdapter), positionId, coverage, 7, fee, deadline);
        vm.stopPrank();

        vm.startPrank(uw1);
        dai.approve(address(hub), 12_000e18);
        hub.fundFokIntent(protId, 12_000e18);
        vm.stopPrank();

        vm.startPrank(uw2);
        dai.approve(address(hub), 18_000e18);
        hub.fundFokIntent(protId, 18_000e18);
        vm.stopPrank();

        vm.warp(block.timestamp + 7 days);
        vm.prank(keeper);
        hub.settle(protId, 0);

        vm.prank(uw1);
        uint256 p1 = hub.claimUnderwriterPayout(protId);
        vm.prank(uw2);
        uint256 p2 = hub.claimUnderwriterPayout(protId);
        logWad("UW1 payout", p1, "DAI");
        logWad("UW2 payout", p2, "DAI");

        assertEq(p1, 12_240e18, "UW1 exact pro-rata payout");
        assertEq(p2, 18_360e18, "UW2 exact pro-rata payout");
    }

    /// @notice Atomically migrates an existing Morpho Blue EOA position via zero-fee flashLoan,
    ///         enforces protection, and completely locks out the original owner.
    function test_Morpho_MigrateExistingPositionViaFlashLoan_AndLockOutOwner() public {
        log("[Morpho Migrate] Borrower opens position directly on Morpho Blue (30 WETH / 65,000 DAI)");
        vm.startPrank(borrower);
        weth.approve(address(morpho), 30e18);
        morpho.supplyCollateral(market, 30e18, borrower, "");
        morpho.borrow(market, 65_000e18, 0, borrower, borrower);

        // Authorize MorphoAdapter & atomically migrate into isolated custodial MorphoPositionVault
        morpho.setAuthorization(address(morphoAdapter), true);
        (bytes32 positionId, address vault) = morphoAdapter.migratePosition(market);
        vm.stopPrank();

        // Borrower's EOA position on Morpho is now 0 collateral / 0 debt; vault holds the entire position
        (, uint128 eoaShares, uint128 eoaColl) = morpho.position(morpho.id(market), borrower);
        assertEq(uint256(eoaShares), 0, "Borrower EOA debt cleared");
        assertEq(uint256(eoaColl), 0, "Borrower EOA collateral cleared");

        ILendingAdapter.PositionState memory stBefore = morphoAdapter.getPositionState(positionId);
        logWad("Migrated vault collateral", stBefore.collateralAmount, "WETH");
        logWad("Migrated vault debt", stBefore.debtWad, "DAI");
        assertEq(stBefore.collateralAmount, 30e18, "Vault holds 30 WETH");
        assertApproxEqRel(stBefore.debtWad, 65_000e18, 0.0001e18, "Vault holds $65k debt");
        assertTrue(morphoAdapter.verifyEncumbranceReady(positionId, address(hub)), "Ready for protection");

        // Activate protection immediately
        uint256 coverage = 30_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(morphoAdapter), positionId, coverage, 14);
        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(morphoAdapter), positionId, address(pool), coverage, 14
        );

        // Original owner cannot borrow/withdraw via MorphoAdapter OR directly via Morpho Blue on vault
        log("[Morpho Migrate] Verifying original owner cannot borrow/withdraw via MorphoAdapter or Morpho directly");
        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.borrowUser(positionId, 1_000e18);

        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.withdrawCollateral(positionId, 1e18);

        vm.expectRevert(); // Morpho/unauthorized
        morpho.borrow(market, 1_000e18, 0, vault, borrower);

        vm.expectRevert(); // Morpho/unauthorized
        morpho.withdrawCollateral(market, 1e18, vault, borrower);
        vm.stopPrank();

        // Settle at expiry -> unlocks position -> borrower can withdraw/borrow again
        vm.warp(block.timestamp + 14 days);
        vm.prank(keeper);
        hub.settle(protId, 0);

        ILendingAdapter.PositionState memory stEnd = morphoAdapter.getPositionState(positionId);
        logWad("Settled migrated position debt", stEnd.debtWad, "DAI");
        assertTrue(!stEnd.isEncumbered, "Unlocked after settlement");
        assertApproxEqRel(stEnd.debtWad, 65_000e18, 0.0001e18, "Debt restored to $65k");
    }

    /// @notice Verifies maxSafeBorrowWad is bounded by available Morpho market liquidity (Section 6.1).
    function test_Morpho_MaxSafeBorrowBoundedByMarketLiquidity() public {
        log("[Morpho LiquidityCap] Draining Morpho market idle liquidity to $10k and checking maxSafeBorrowWad");
        (bytes32 positionId,) = _openMorphoPosition();

        // Supplier withdraws $225,000 DAI, leaving $300k - $225k - $65k = $10,000 idle liquidity in Morpho
        vm.prank(morphoSupplier);
        morpho.withdraw(market, 225_000e18, 0, morphoSupplier, morphoSupplier);

        ILendingAdapter.PositionState memory st = morphoAdapter.getPositionState(positionId);
        logWad("Bounded maxSafeBorrowWad", st.maxSafeBorrowWad, "DAI");
        assertEq(st.maxSafeBorrowWad, 10_000e18, "maxSafeBorrowWad must be capped by available Morpho liquidity");
    }

    /// @notice Verifies generic `execute(...)` on isolated MorphoPositionVault when protection is inactive,
    ///         custody invariant enforcement, and strict revert when protection is active.
    function test_Morpho_IsolatedVaultAndGenericExecute() public {
        log("[Morpho execute()] Testing borrow/accrueInterest via execute() when inactive, and blocking when active");
        (bytes32 pos1, address vault1) = _openMorphoPosition();
        vm.prank(borrower);
        (, address vault2) = morphoAdapter.openPosition(market);
        assertTrue(vault1 != vault2, "Each Morpho position has its own isolated vault");

        vm.startPrank(borrower);
        // 1) Accrue interest via generic execute()
        morphoAdapter.execute(
            pos1,
            address(morpho),
            0,
            abi.encodeWithSignature("accrueInterest((address,address,address,address,uint256))", market)
        );

        // 2) Borrow 5,000 more DAI directly on Morpho via generic execute()
        uint256 daiBefore = dai.balanceOf(borrower);
        morphoAdapter.execute(
            pos1,
            address(morpho),
            0,
            abi.encodeWithSignature(
                "borrow((address,address,address,address,uint256),uint256,uint256,address,address)",
                market,
                5_000e18,
                0,
                vault1,
                borrower
            )
        );
        assertEq(dai.balanceOf(borrower) - daiBefore, 5_000e18, "Borrowed 5k DAI via MorphoAdapter.execute()");

        // 3) Revoking MorphoAdapter authorization via execute() MUST revert (CustodyInvariantViolated)
        vm.expectRevert(MorphoAdapter.CustodyInvariantViolated.selector);
        morphoAdapter.execute(
            pos1,
            address(morpho),
            0,
            abi.encodeWithSignature("setAuthorization(address,bool)", address(morphoAdapter), false)
        );

        // 4) Activate protection -> ALL mutating operations & execute() are strictly blocked (PositionEncumbered)
        uint256 coverage = 30_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(morphoAdapter), pos1, coverage, 7);
        dai.approve(address(hub), feeAmount);
        hub.activateInstantProtection(address(morphoAdapter), pos1, address(pool), coverage, 7);

        // Borrow blocked
        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.borrowUser(pos1, 1_000e18);

        // Repay blocked (must use Tap3pHub.earlyRepay)
        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.repayUserDebt(pos1, 1_000e18);

        // Withdraw collateral blocked
        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.withdrawCollateral(pos1, 1e18);

        // Generic execute() blocked for borrow, repay, withdraw, and accrueInterest
        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.execute(
            pos1,
            address(morpho),
            0,
            abi.encodeWithSignature(
                "borrow((address,address,address,address,uint256),uint256,uint256,address,address)",
                market,
                1_000e18,
                0,
                vault1,
                borrower
            )
        );

        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.execute(
            pos1,
            address(morpho),
            0,
            abi.encodeWithSignature(
                "withdrawCollateral((address,address,address,address,uint256),uint256,address,address)",
                market,
                1e18,
                vault1,
                borrower
            )
        );

        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.execute(
            pos1,
            address(morpho),
            0,
            abi.encodeWithSignature("accrueInterest((address,address,address,address,uint256))", market)
        );

        // Direct call to MorphoPositionVault.execute by borrower blocked (OnlyAdapter)
        vm.expectRevert();
        (bool ok,) = vault1.call(
            abi.encodeWithSignature(
                "execute(address,uint256,bytes)",
                address(morpho),
                0,
                abi.encodeWithSignature("accrueInterest((address,address,address,address,uint256))", market)
            )
        );
        ok;

        // Direct call on Morpho Blue blocked (Morpho/unauthorized)
        vm.expectRevert();
        morpho.borrow(market, 1_000e18, 0, vault1, borrower);

        vm.expectRevert();
        morpho.withdrawCollateral(market, 1e18, vault1, borrower);
        vm.stopPrank();
        log("  Morpho isolated vaults & all active-protection guards verified cleanly");
    }
}
