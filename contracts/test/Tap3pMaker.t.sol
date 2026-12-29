// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {TestBase} from "./TestBase.sol";
import {Tap3pHub} from "../src/Tap3pHub.sol";
import {UnderwriterPool} from "../src/UnderwriterPool.sol";
import {MakerAdapter} from "../src/adapters/MakerAdapter.sol";
import {ILendingAdapter} from "../src/interfaces/ILendingAdapter.sol";
import {WadMath} from "../src/libraries/WadMath.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {
    MockCdpManager,
    MockDaiJoin,
    MockGemJoin,
    MockJug,
    MockSpotter,
    MockVat
} from "./mocks/MockMakerDSS.sol";
import {MockSwapRouter} from "./mocks/MockSwapRouter.sol";

contract Tap3pMakerTest is TestBase {
    uint256 constant WAD = 1e18;
    uint256 constant RAY = 1e27;
    bytes32 constant ETH_A = bytes32("ETH-A");

    address owner = address(0xA11CE);
    address borrower = address(0xB0B);
    address lp = address(0x1001);
    address uw1 = address(0x2001);
    address uw2 = address(0x2002);
    address keeper = address(0x3001);

    MockERC20 weth;
    MockERC20 dai;
    MockVat vat;
    MockCdpManager cdpManager;
    MockDaiJoin daiJoin;
    MockGemJoin ethJoin;
    MockSpotter spotter;
    MockJug jug;
    MockSwapRouter swapRouter;

    Tap3pHub hub;
    MakerAdapter makerAdapter;
    UnderwriterPool pool;

    function setUp() public {
        vm.warp(1_700_000_000);

        weth = new MockERC20("Wrapped Ether", "WETH");
        dai = new MockERC20("Dai Stablecoin", "DAI");

        // Setup Maker DSS (mat = 1.25 -> LLTV = 80%, ETH price = $3,200 -> spot = 3200 / 1.25 = 2560 RAY)
        vat = new MockVat();
        cdpManager = new MockCdpManager(address(vat));
        daiJoin = new MockDaiJoin(address(vat), address(dai));
        ethJoin = new MockGemJoin(address(vat), ETH_A, address(weth));
        spotter = new MockSpotter();
        jug = new MockJug(address(vat));
        swapRouter = new MockSwapRouter();

        spotter.setIlk(ETH_A, 1.25e27); // 125% liquidation ratio => 80% LLTV
        vat.initIlk(ETH_A, 1e27, 2560e27); // $3,200 / 1.25 = $2,560 spot
        swapRouter.setPrice(address(weth), 3200e18);

        // Deploy tap3p Core + MakerAdapter + UnderwriterPool
        vm.startPrank(owner);
        hub = new Tap3pHub(owner, address(swapRouter));
        makerAdapter = new MakerAdapter(
            address(hub), owner, address(vat), address(cdpManager), address(daiJoin), address(spotter), address(jug)
        );
        makerAdapter.setGemJoin(ETH_A, address(ethJoin));

        UnderwriterPool.PoolParams memory params = UnderwriterPool.PoolParams({
            baseDailyFeeWad: 0.0005e18, // 0.05% per day
            timeFactorWad: 0.03e18, // +3% daily exponential compounding
            riskSpreadMultiplierWad: 0.0004e18,
            maxCoveragePerLoan: 150_000e18,
            maxUtilizationWad: 0.85e18,
            minDurationDays: 1,
            maxDurationDays: 45,
            maxInitialLtvWad: 0.78e18,
            minProtectedHfWad: 1.4e18
        });

        pool = new UnderwriterPool(address(hub), address(dai), owner, params);
        pool.setAllowedAdapter(address(makerAdapter), true);
        pool.setAllowedCollateral(address(weth), true);

        hub.setAdapter(address(makerAdapter), true);
        hub.setPool(address(pool), true);
        vm.stopPrank();

        // Seed LP liquidity into UnderwriterPool ($200,000 DAI)
        dai.mint(lp, 200_000e18);
        vm.startPrank(lp);
        dai.approve(address(pool), 200_000e18);
        pool.deposit(200_000e18);
        vm.stopPrank();

        // Seed Borrower with 30 WETH & extra DAI for fees
        weth.mint(borrower, 30e18);
        dai.mint(borrower, 5_000e18);

        // Seed FOK underwriters
        dai.mint(uw1, 50_000e18);
        dai.mint(uw2, 50_000e18);
    }

    function _openBorrowerCdp() internal returns (uint256 cdpId, bytes32 positionId) {
        vm.startPrank(borrower);
        (cdpId, positionId) = makerAdapter.openCdp(ETH_A);
        weth.approve(address(makerAdapter), 30e18);
        makerAdapter.depositCollateral(cdpId, 30e18); // 30 WETH = $96,000
        makerAdapter.borrowUserDai(cdpId, 65_000e18); // $65,000 DAI (~67.7% LTV)
        vm.stopPrank();
    }

    function _setEthPrice(uint256 ethPriceWad) internal {
        // spot = ethPrice / 1.25 = ethPrice * 4 / 5, scaled from WAD to RAY (* 1e9)
        uint256 spotRay = ((ethPriceWad * 4) / 5) * 1e9;
        vat.setSpot(ETH_A, spotRay);
        swapRouter.setPrice(address(weth), ethPriceWad);
    }

    /// @notice Verifies exponential daily fee curve: longer durations have strictly higher average daily fee.
    function test_ExponentialDailyFeeCurve() public view {
        uint256 rate1d = WadMath.computeExponentialDailyFeeRate(0.0005e18, 0.03e18, 1);
        uint256 rate14d = WadMath.computeExponentialDailyFeeRate(0.0005e18, 0.03e18, 14);
        uint256 rate30d = WadMath.computeExponentialDailyFeeRate(0.0005e18, 0.03e18, 30);

        log("[FeeCurve] Comparing 1d / 14d / 30d exponential fee rates (bps * 100):");
        log("  1d total rate (wad)", rate1d);
        log("  14d total rate (wad)", rate14d);
        log("  30d total rate (wad)", rate30d);

        assertEq(rate1d, 0.0005e18, "1d should equal base daily fee");
        assertGt(rate14d / 14, rate1d, "14d avg daily rate must exceed 1d rate");
        assertGt(rate30d / 30, rate14d / 14, "30d avg daily rate must exceed 14d avg rate");
    }

    /// @notice Full Instant Protection flow -> Encumbrance Lock -> Stage 1 Full Re-Borrow at Expiry (0 collateral sold).
    function test_InstantProtection_Stage1ReborrowHappyPath() public {
        log("[Stage1 HappyPath] Opening Maker CDP: 30 WETH ($96k) / 65,000 DAI debt");
        (uint256 cdpId, bytes32 positionId) = _openBorrowerCdp();

        uint256 coverage = 30_000e18;
        uint32 durationDays = 14;

        (bool eligible,, uint256 feeAmount,) = pool.quote(address(makerAdapter), positionId, coverage, durationDays);
        logWad("Quoted 14d fee for $30k coverage", feeAmount, "DAI");
        assertTrue(eligible, "Pool quote should be eligible");
        assertGt(feeAmount, 0, "Fee must be non-zero");

        // Borrower activates Instant Protection
        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(makerAdapter), positionId, address(pool), coverage, durationDays
        );
        vm.stopPrank();

        // Debt should drop from $65,000 -> $35,000 and position must be encumbered
        ILendingAdapter.PositionState memory st = makerAdapter.getPositionState(positionId);
        logWad("Protected debt", st.debtWad, "DAI");
        log("  Position encumbered", st.isEncumbered);
        assertEq(st.debtWad, 35_000e18, "Debt should be reduced by coverage");
        assertTrue(st.isEncumbered, "Position must be encumbered");
        assertEq(pool.deployedLiquidity(), coverage, "Pool deployed liquidity tracked");

        // Verify encumbrance blocks borrower from withdrawing collateral or borrowing more
        log("[Stage1 HappyPath] Verifying borrower blocked from withdraw/borrow while encumbered");
        vm.startPrank(borrower);
        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.withdrawCollateral(cdpId, 1e18);
        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.borrowUserDai(cdpId, 1_000e18);
        vm.stopPrank();

        // Simulate -25% crash during protection window (WETH $3,200 -> $2,400)
        // Unprotected ($65k debt) would have HF < 1.0 ($72k * 0.8 = $57.6k < $65k),
        // but protected ($35k debt) remains healthy ($57.6k / $35k = 1.64x)!
        log("[Stage1 HappyPath] ETH crashes $3,200 -> $2,400, then recovers to $3,000 at day 14");
        _setEthPrice(2400e18);

        // Price recovers to $3,000 before expiry
        _setEthPrice(3000e18);
        vm.warp(block.timestamp + 14 days);

        // Keeper settles at expiry -> Stage 1 Full Re-Borrow
        uint256 poolBalanceBefore = dai.balanceOf(address(pool));
        vm.prank(keeper);
        hub.settle(protId, 0);

        ILendingAdapter.PositionState memory stAfter = makerAdapter.getPositionState(positionId);
        logWad("Post-settlement collateral", stAfter.collateralAmount, "WETH");
        logWad("Post-settlement debt", stAfter.debtWad, "DAI");
        logWad("Pool principal recovered", dai.balanceOf(address(pool)) - poolBalanceBefore, "DAI");
        assertEq(stAfter.collateralAmount, 30e18, "Zero collateral should be sold on happy path");
        assertApproxEqRel(stAfter.debtWad, 65_000e18, 0.0001e18, "Debt restored to $65k");
        assertTrue(!stAfter.isEncumbered, "Encumbrance must be released");
        assertEq(dai.balanceOf(address(pool)) - poolBalanceBefore, coverage, "Pool received 100% principal");
        assertEq(pool.deployedLiquidity(), 0, "Pool deployed liquidity cleared");
        assertEq(pool.realizedLoss(), 0, "Zero realized loss");
    }

    /// @notice Stage 2 Fallback Collateral Sale when collateral crashes and full re-borrow is impossible at expiry.
    function test_InstantProtection_Stage2FallbackCollateralSale() public {
        log("[Stage2 Fallback] Opening CDP & activating $30k Instant Protection (10d)");
        (, bytes32 positionId) = _openBorrowerCdp();

        uint256 coverage = 30_000e18;
        uint32 durationDays = 10;

        (, , uint256 feeAmount,) = pool.quote(address(makerAdapter), positionId, coverage, durationDays);

        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(makerAdapter), positionId, address(pool), coverage, durationDays
        );
        vm.stopPrank();

        // Crash WETH by -28% ($3,200 -> $2,300) and keep it crashed through expiry:
        log("[Stage2 Fallback] ETH crashes -28% to $2,300 and stays crashed through day 10");
        _setEthPrice(2300e18);
        vm.warp(block.timestamp + 10 days);

        uint256 poolBalBefore = dai.balanceOf(address(pool));
        vm.prank(keeper);
        hub.settle(protId, 0);

        (, , , , , , Tap3pHub.ProtectionStatus status, , , , , , , , , uint256 recovered) = hub.protections(protId);
        ILendingAdapter.PositionState memory stAfter = makerAdapter.getPositionState(positionId);
        logWad("Pool principal recovered", recovered, "DAI");
        logWad("Residual borrower collateral", stAfter.collateralAmount, "WETH");
        logWad("Collateral sold", 30e18 - stAfter.collateralAmount, "WETH");
        assertEq(uint256(status), uint256(Tap3pHub.ProtectionStatus.SETTLED_FALLBACK), "Must settle via fallback");
        assertEq(recovered, coverage, "Underwriter pool must be made 100% whole via fallback sale");
        assertEq(dai.balanceOf(address(pool)) - poolBalBefore, coverage, "Pool received full coverage");
        assertTrue(stAfter.collateralAmount < 30e18, "Some collateral must have been sold");
        assertGt(stAfter.collateralAmount, 0, "Borrower retains residual collateral");
        assertTrue(!stAfter.isEncumbered, "Encumbrance released");
    }

    /// @notice Severe crash (-45%): collateral is underwater vs total debt, verifying isolated bad-debt accounting.
    function test_InstantProtection_Stage2TailBadDebt() public {
        log("[Stage2 BadDebt] Opening CDP & activating $30k protection, then crashing ETH -45% to $1,800");
        (, bytes32 positionId) = _openBorrowerCdp();

        uint256 coverage = 30_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(makerAdapter), positionId, coverage, 10);

        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(makerAdapter), positionId, address(pool), coverage, 10
        );
        vm.stopPrank();

        // Crash WETH to $1,800 (30 WETH = $54,000 < $65,000 total debt)
        _setEthPrice(1800e18);
        vm.warp(block.timestamp + 10 days);

        vm.prank(keeper);
        hub.settle(protId, 0);

        (, , , , , , Tap3pHub.ProtectionStatus status, , , , , , , , , uint256 recovered) = hub.protections(protId);
        logWad("Partial recovery", recovered, "DAI");
        logWad("Pool realized bad debt", pool.realizedLoss(), "DAI");
        assertEq(uint256(status), uint256(Tap3pHub.ProtectionStatus.SETTLED_FALLBACK), "Settled via fallback");
        assertTrue(recovered < coverage, "Partial recovery under severe insolvency");
        assertGt(recovered, 0, "Non-zero recovery");
        assertEq(pool.realizedLoss(), coverage - recovered, "Exact bad debt recorded on pool");
        assertEq(pool.deployedLiquidity(), 0, "Deployed liquidity cleared");
    }

    /// @notice Fill-or-Kill Intent syndicated by 2 underwriters (40% / 60%), activated at 100%, and settled pro-rata.
    function test_FillOrKillIntent_SyndicatedAndProRataPayout() public {
        log("[FOK Syndicated] Borrower creates $30k FOK intent ($600 fee, 7d)");
        (, bytes32 positionId) = _openBorrowerCdp();

        uint256 coverage = 30_000e18;
        uint256 fee = 600e18; // 2%
        uint64 deadline = uint64(block.timestamp + 6 hours);

        vm.startPrank(borrower);
        dai.approve(address(hub), fee);
        uint256 protId = hub.createFokIntent(address(makerAdapter), positionId, coverage, 7, fee, deadline);
        vm.stopPrank();

        // UW1 funds 40% ($12,000) -> still PENDING_FOK
        log("[FOK Syndicated] UW1 funds $12k (40%) -> PENDING_FOK; UW2 funds $18k (60%) -> ACTIVE");
        vm.startPrank(uw1);
        dai.approve(address(hub), 12_000e18);
        hub.fundFokIntent(protId, 12_000e18);
        vm.stopPrank();

        (, , , , , , Tap3pHub.ProtectionStatus stMid, , , , , , , , ,) = hub.protections(protId);
        assertEq(uint256(stMid), uint256(Tap3pHub.ProtectionStatus.PENDING_FOK), "Still pending at 40%");

        // UW2 funds remaining 60% ($18,000) -> immediately activates!
        vm.startPrank(uw2);
        dai.approve(address(hub), 18_000e18);
        hub.fundFokIntent(protId, 18_000e18);
        vm.stopPrank();

        (, , , , , , Tap3pHub.ProtectionStatus stActive, , , , , , , , ,) = hub.protections(protId);
        assertEq(uint256(stActive), uint256(Tap3pHub.ProtectionStatus.ACTIVE), "Active at 100% fill");

        // Warp to expiry & settle
        vm.warp(block.timestamp + 7 days);
        vm.prank(keeper);
        hub.settle(protId, 0);

        // Both underwriters claim exact pro-rata principal + fee
        uint256 uw1Before = dai.balanceOf(uw1);
        vm.prank(uw1);
        uint256 payout1 = hub.claimUnderwriterPayout(protId);
        logWad("UW1 payout (principal + 40% fee)", payout1, "DAI");
        assertEq(payout1, 12_240e18, "UW1 should receive $12,000 + $240 fee");
        assertEq(dai.balanceOf(uw1) - uw1Before, 12_240e18, "UW1 balance check");

        uint256 uw2Before = dai.balanceOf(uw2);
        vm.prank(uw2);
        uint256 payout2 = hub.claimUnderwriterPayout(protId);
        logWad("UW2 payout (principal + 60% fee)", payout2, "DAI");
        assertEq(payout2, 18_360e18, "UW2 should receive $18,000 + $360 fee");
        assertEq(dai.balanceOf(uw2) - uw2Before, 18_360e18, "UW2 balance check");
    }

    /// @notice Fill-or-Kill Intent expires unfilled -> killed & 100% refunded to both borrower and partial underwriters.
    function test_FillOrKillIntent_KilledAndRefunded() public {
        log("[FOK Kill] Creating $30k FOK intent, UW1 funds only $10k, deadline expires");
        (, bytes32 positionId) = _openBorrowerCdp();

        uint256 coverage = 30_000e18;
        uint256 fee = 600e18;
        uint64 deadline = uint64(block.timestamp + 6 hours);

        uint256 borrowerDaiBefore = dai.balanceOf(borrower);
        vm.startPrank(borrower);
        dai.approve(address(hub), fee);
        uint256 protId = hub.createFokIntent(address(makerAdapter), positionId, coverage, 7, fee, deadline);
        vm.stopPrank();

        // UW1 funds only $10,000
        uint256 uw1DaiBefore = dai.balanceOf(uw1);
        vm.startPrank(uw1);
        dai.approve(address(hub), 10_000e18);
        hub.fundFokIntent(protId, 10_000e18);
        vm.stopPrank();

        // Deadline passes without 100% fill
        vm.warp(deadline + 1);
        vm.prank(keeper);
        hub.killExpiredFokIntent(protId);
        log("[FOK Kill] Intent killed -> borrower fee & UW1 $10k deposit refunded 100%");

        assertEq(dai.balanceOf(borrower), borrowerDaiBefore, "Borrower fee must be 100% refunded");

        vm.prank(uw1);
        hub.claimFokRefund(protId);
        assertEq(dai.balanceOf(uw1), uw1DaiBefore, "UW1 deposit must be 100% refunded");
    }

    /// @notice Early self-repayment unlocks the Maker CDP before expiry.
    function test_EarlyRepay_UnlocksPosition() public {
        log("[EarlyRepay] Activating $25k protection (14d), then self-repaying on day 3");
        (, bytes32 positionId) = _openBorrowerCdp();

        uint256 coverage = 25_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(makerAdapter), positionId, coverage, 14);

        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount + coverage);
        uint256 protId = hub.activateInstantProtection(
            address(makerAdapter), positionId, address(pool), coverage, 14
        );
        vm.warp(block.timestamp + 3 days);
        hub.earlyRepay(protId);
        vm.stopPrank();

        ILendingAdapter.PositionState memory st = makerAdapter.getPositionState(positionId);
        log("  Unlocked after early repay", !st.isEncumbered);
        assertTrue(!st.isEncumbered, "Position unlocked after early repay");
        assertEq(pool.deployedLiquidity(), 0, "Pool liquidity returned");
    }

    /// @notice Borrower can enable protection multiple times sequentially, while concurrent protections are blocked.
    function test_SequentialProtections_AndBlocksConcurrent() public {
        log("[Sequential] Activating Prot #1 ($25k, 7d), asserting concurrent protection reverts");
        (, bytes32 positionId) = _openBorrowerCdp();

        // Protection #1 (Day 0): $25,000 Instant Pool for 7 days
        (, , uint256 fee1,) = pool.quote(address(makerAdapter), positionId, 25_000e18, 7);
        vm.startPrank(borrower);
        dai.approve(address(hub), fee1 + 500e18);
        uint256 prot1 = hub.activateInstantProtection(
            address(makerAdapter), positionId, address(pool), 25_000e18, 7
        );

        // Attempting a concurrent Instant or FOK protection MUST revert
        vm.expectRevert(Tap3pHub.PositionAlreadyProtected.selector);
        hub.activateInstantProtection(address(makerAdapter), positionId, address(pool), 10_000e18, 7);

        vm.expectRevert(Tap3pHub.PositionAlreadyProtected.selector);
        hub.createFokIntent(
            address(makerAdapter), positionId, 10_000e18, 7, 100e18, uint64(block.timestamp + 6 hours)
        );
        vm.stopPrank();

        // Day 7: Settle Protection #1 -> position unlocks and can be protected again
        log("[Sequential] Settling Prot #1 on day 7, then opening FOK Prot #2 ($30k, 14d) on day 10");
        uint256 day7 = 1_700_000_000 + 7 days;
        vm.warp(day7);
        vm.prank(keeper);
        hub.settle(prot1, 0);
        assertEq(hub.activeProtectionForPosition(address(makerAdapter), positionId), 0, "Cleared after settle");
        assertTrue(!makerAdapter.getPositionState(positionId).isEncumbered, "Unlocked after settle");

        // Protection #2 (Day 10): Re-enable protection via Fill-or-Kill intent on the same CDP
        uint256 day10 = 1_700_000_000 + 10 days;
        vm.warp(day10);
        uint256 fee2 = 300e18;
        vm.startPrank(borrower);
        dai.approve(address(hub), fee2);
        uint256 prot2 = hub.createFokIntent(
            address(makerAdapter), positionId, 30_000e18, 14, fee2, uint64(day10 + 6 hours)
        );
        vm.stopPrank();

        vm.startPrank(uw1);
        dai.approve(address(hub), 30_000e18);
        hub.fundFokIntent(prot2, 30_000e18);
        vm.stopPrank();

        log("  Total sequential protections tracked", hub.getPositionProtections(address(makerAdapter), positionId).length);
        assertEq(hub.activeProtectionForPosition(address(makerAdapter), positionId), prot2, "Prot #2 active");
        assertEq(hub.getPositionProtections(address(makerAdapter), positionId).length, 2, "2 sequential protections tracked");
        assertTrue(makerAdapter.getPositionState(positionId).isEncumbered, "Re-encumbered for Prot #2");
    }
}
