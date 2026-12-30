// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {TestBase} from "./TestBase.sol";
import {Tap3pHub} from "../src/Tap3pHub.sol";
import {UnderwriterPool} from "../src/UnderwriterPool.sol";
import {AaveAdapter} from "../src/adapters/AaveAdapter.sol";
import {ILendingAdapter} from "../src/interfaces/ILendingAdapter.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockAaveV3Oracle, MockAaveV3Pool} from "./mocks/MockAaveV3.sol";
import {MockSwapRouter} from "./mocks/MockSwapRouter.sol";

/// @notice Full test suite for Aave v3 integration (NEW loans only, isolated AavePositionVault per loan):
///         - Instant Protection Stage 1 re-borrow happy path
///         - Stage 2 fallback collateral sale & tail bad debt
///         - Fill-or-Kill syndicated underwriting & pro-rata payout
///         - Generic `execute(...)` when protection is inactive
///         - Active-protection guards (borrow, repay, withdraw, execute, direct vault & Aave pool bypasses)
contract Tap3pAaveTest is TestBase {
    uint256 constant WAD = 1e18;

    address owner = address(0xA11CE);
    address borrower = address(0xB0B);
    address lp = address(0x1001);
    address aaveSupplier = address(0x1002);
    address uw1 = address(0x2001);
    address uw2 = address(0x2002);
    address keeper = address(0x3001);

    MockERC20 weth;
    MockERC20 dai;
    MockAaveV3Oracle oracle;
    MockAaveV3Pool aavePool;
    MockSwapRouter swapRouter;

    Tap3pHub hub;
    AaveAdapter aaveAdapter;
    UnderwriterPool pool;

    function setUp() public {
        vm.warp(1_700_000_000);

        weth = new MockERC20("Wrapped Ether", "WETH");
        dai = new MockERC20("Dai Stablecoin", "DAI");
        oracle = new MockAaveV3Oracle();
        oracle.setAssetPrice(address(weth), 3200e8); // $3,200 (8-dec Aave base)
        oracle.setAssetPrice(address(dai), 1e8); // $1.00

        aavePool = new MockAaveV3Pool(address(oracle));
        aavePool.initReserve(address(weth), 18, 8000, 8300); // 80% LTV, 83% liquidation threshold
        aavePool.initReserve(address(dai), 18, 7500, 8000);

        swapRouter = new MockSwapRouter();
        swapRouter.setPrice(address(weth), 3200e18);

        vm.startPrank(owner);
        hub = new Tap3pHub(owner, address(swapRouter));
        aaveAdapter = new AaveAdapter(address(hub), owner, address(aavePool), address(oracle), address(aavePool));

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
        pool.setAllowedAdapter(address(aaveAdapter), true);
        pool.setAllowedCollateral(address(weth), true);

        hub.setAdapter(address(aaveAdapter), true);
        hub.setPool(address(pool), true);
        vm.stopPrank();

        // Seed Aave v3 DAI reserve with $300,000 liquidity
        dai.mint(aaveSupplier, 300_000e18);
        vm.startPrank(aaveSupplier);
        dai.approve(address(aavePool), 300_000e18);
        aavePool.supply(address(dai), 300_000e18, aaveSupplier, 0);
        vm.stopPrank();

        // Seed UnderwriterPool with $200,000 DAI
        dai.mint(lp, 200_000e18);
        vm.startPrank(lp);
        dai.approve(address(pool), 200_000e18);
        pool.deposit(200_000e18);
        vm.stopPrank();

        weth.mint(borrower, 60e18);
        dai.mint(borrower, 10_000e18);
        dai.mint(uw1, 50_000e18);
        dai.mint(uw2, 50_000e18);
    }

    function _openAavePosition() internal returns (bytes32 positionId, address vault) {
        vm.startPrank(borrower);
        (positionId, vault) = aaveAdapter.openPosition(address(weth), address(dai));
        weth.approve(address(aaveAdapter), 30e18);
        aaveAdapter.supplyCollateral(positionId, 30e18); // 30 WETH = $96,000
        aaveAdapter.borrowUser(positionId, 65_000e18); // $65,000 DAI (~67.7% LTV)
        vm.stopPrank();
    }

    function _setEthPrice(uint256 ethPriceWad) internal {
        oracle.setAssetPrice(address(weth), ethPriceWad / 1e10); // 1e18 -> 1e8
        swapRouter.setPrice(address(weth), ethPriceWad);
    }

    function test_Aave_InstantProtection_Stage1ReborrowHappyPath() public {
        log("[Aave Stage1] Opening new Aave v3 position: 30 WETH ($96k) / 65,000 DAI (83% LT)");
        (bytes32 positionId,) = _openAavePosition();

        uint256 coverage = 30_000e18;
        (bool eligible,, uint256 feeAmount,) = pool.quote(address(aaveAdapter), positionId, coverage, 14);
        logWad("Quoted 14d fee for $30k coverage", feeAmount, "DAI");
        assertTrue(eligible, "Aave quote should be eligible");

        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(aaveAdapter), positionId, address(pool), coverage, 14
        );
        vm.stopPrank();

        ILendingAdapter.PositionState memory stMid = aaveAdapter.getPositionState(positionId);
        logWad("Protected debt", stMid.debtWad, "DAI");
        assertEq(stMid.debtWad, 35_000e18, "Debt reduced to $35k");
        assertTrue(stMid.isEncumbered, "Position encumbered");

        // ETH crashes to $2,400 then recovers to $3,000 at expiry
        _setEthPrice(2400e18);
        _setEthPrice(3000e18);
        vm.warp(block.timestamp + 14 days);

        uint256 poolBalBefore = dai.balanceOf(address(pool));
        vm.prank(keeper);
        hub.settle(protId, 0);

        ILendingAdapter.PositionState memory stAfter = aaveAdapter.getPositionState(positionId);
        logWad("Post-settlement collateral", stAfter.collateralAmount, "WETH");
        logWad("Post-settlement debt", stAfter.debtWad, "DAI");
        assertEq(stAfter.collateralAmount, 30e18, "Zero collateral sold");
        assertEq(stAfter.debtWad, 65_000e18, "Debt restored to $65k");
        assertTrue(!stAfter.isEncumbered, "Unlocked");
        assertEq(dai.balanceOf(address(pool)) - poolBalBefore, coverage, "Pool 100% whole");
    }

    function test_Aave_InstantProtection_Stage2FallbackCollateralSale() public {
        log("[Aave Stage2 Fallback] Activating $30k protection (10d), crashing ETH -28% to $2,300");
        (bytes32 positionId,) = _openAavePosition();

        uint256 coverage = 30_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(aaveAdapter), positionId, coverage, 10);
        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(aaveAdapter), positionId, address(pool), coverage, 10
        );
        vm.stopPrank();

        _setEthPrice(2300e18);
        vm.warp(block.timestamp + 10 days);

        uint256 poolBalBefore = dai.balanceOf(address(pool));
        vm.prank(keeper);
        hub.settle(protId, 0);

        (, , , , , , Tap3pHub.ProtectionStatus status, , , , , , , , , uint256 recovered) = hub.protections(protId);
        ILendingAdapter.PositionState memory stAfter = aaveAdapter.getPositionState(positionId);
        logWad("Pool principal recovered", recovered, "DAI");
        logWad("Collateral sold", 30e18 - stAfter.collateralAmount, "WETH");
        logWad("Residual borrower collateral", stAfter.collateralAmount, "WETH");

        assertEq(uint256(status), uint256(Tap3pHub.ProtectionStatus.SETTLED_FALLBACK), "Settled via fallback");
        assertEq(recovered, coverage, "100% pool recovery");
        assertEq(dai.balanceOf(address(pool)) - poolBalBefore, coverage, "Pool received full coverage");
        assertTrue(stAfter.collateralAmount < 30e18 && stAfter.collateralAmount > 0, "Borrower kept residual WETH");
    }

    function test_Aave_InstantProtection_Stage2TailBadDebt() public {
        log("[Aave TailBadDebt] Activating $30k protection, crashing ETH -45% to $1,800");
        (bytes32 positionId,) = _openAavePosition();

        uint256 coverage = 30_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(aaveAdapter), positionId, coverage, 10);
        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(aaveAdapter), positionId, address(pool), coverage, 10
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

    function test_Aave_IsolatedVaults_ExecuteWhenInactive_AndAllGuardsWhenProtected() public {
        log("[Aave Guards & execute()] Verifying isolated vaults, execute() when inactive, and all guards when active");
        (bytes32 pos1, address vault1) = _openAavePosition();
        vm.prank(borrower);
        (, address vault2) = aaveAdapter.openPosition(address(weth), address(dai));
        assertTrue(vault1 != vault2, "Each Aave loan has its own isolated vault");

        vm.startPrank(borrower);
        // 1) When protection is INACTIVE: borrower can borrow via generic execute()
        uint256 daiBefore = dai.balanceOf(borrower);
        aaveAdapter.execute(
            pos1,
            address(aavePool),
            0,
            abi.encodeWithSignature("borrow(address,uint256,uint256,uint16,address)", address(dai), 5_000e18, 2, 0, vault1)
        );
        aaveAdapter.execute(
            pos1, address(dai), 0, abi.encodeWithSignature("transfer(address,uint256)", borrower, 5_000e18)
        );
        assertEq(dai.balanceOf(borrower) - daiBefore, 5_000e18, "Borrowed 5k DAI via AaveAdapter.execute()");

        // 2) Activate protection -> ALL mutating operations & execute() are strictly blocked
        uint256 coverage = 30_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(aaveAdapter), pos1, coverage, 7);
        dai.approve(address(hub), feeAmount);
        hub.activateInstantProtection(address(aaveAdapter), pos1, address(pool), coverage, 7);

        vm.expectRevert(AaveAdapter.PositionEncumbered.selector);
        aaveAdapter.borrowUser(pos1, 1_000e18);

        vm.expectRevert(AaveAdapter.PositionEncumbered.selector);
        aaveAdapter.repayUserDebt(pos1, 1_000e18);

        vm.expectRevert(AaveAdapter.PositionEncumbered.selector);
        aaveAdapter.withdrawCollateral(pos1, 1e18);

        vm.expectRevert(AaveAdapter.PositionEncumbered.selector);
        aaveAdapter.execute(
            pos1,
            address(aavePool),
            0,
            abi.encodeWithSignature("borrow(address,uint256,uint256,uint16,address)", address(dai), 1_000e18, 2, 0, vault1)
        );

        // Direct call to AavePositionVault.execute by borrower blocked (OnlyAdapter)
        vm.expectRevert();
        (bool ok,) = vault1.call(
            abi.encodeWithSignature(
                "execute(address,uint256,bytes)",
                address(aavePool),
                0,
                abi.encodeWithSignature("withdraw(address,uint256,address)", address(weth), 1e18, borrower)
            )
        );
        ok;

        // Direct call to Aave Pool onBehalfOf vault blocked (no credit delegation)
        vm.expectRevert();
        aavePool.borrow(address(dai), 1_000e18, 2, 0, vault1);
        vm.stopPrank();

        log("  All Aave v3 active-protection guards & isolated vault checks passed");
    }
}
