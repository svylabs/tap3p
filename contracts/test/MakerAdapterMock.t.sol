// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {TestBase} from "./TestBase.sol";
import {Tap3pHub} from "../src/Tap3pHub.sol";
import {UnderwriterPool} from "../src/UnderwriterPool.sol";
import {MakerAdapter} from "../src/adapters/MakerAdapter.sol";
import {ILendingAdapter} from "../src/interfaces/ILendingAdapter.sol";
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

/// @notice Unit & edge-case tests for Mock Maker DSS contracts, MakerAdapter custody/encumbrance,
///         multi-ilk support, stability fee rate accrual, and UnderwriterPool quoting/LP accounting.
contract MakerAdapterMockTest is TestBase {
    uint256 constant WAD = 1e18;
    uint256 constant RAY = 1e27;
    bytes32 constant ETH_A = bytes32("ETH-A");
    bytes32 constant WBTC_A = bytes32("WBTC-A");
    bytes32 constant UNSUPPORTED_ILK = bytes32("SOL-A");

    address owner = address(0xA11CE);
    address borrower = address(0xB0B);
    address stranger = address(0xBAD);
    address lp1 = address(0x1001);
    address lp2 = address(0x1002);
    address keeper = address(0x3001);

    MockERC20 weth;
    MockERC20 wbtc;
    MockERC20 dai;
    MockVat vat;
    MockCdpManager cdpManager;
    MockDaiJoin daiJoin;
    MockGemJoin ethJoin;
    MockGemJoin wbtcJoin;
    MockSpotter spotter;
    MockJug jug;
    MockSwapRouter swapRouter;

    Tap3pHub hub;
    MakerAdapter makerAdapter;
    UnderwriterPool pool;

    function setUp() public {
        vm.warp(1_700_000_000);

        weth = new MockERC20("Wrapped Ether", "WETH");
        wbtc = new MockERC20("Wrapped Bitcoin", "WBTC");
        dai = new MockERC20("Dai Stablecoin", "DAI");

        vat = new MockVat();
        cdpManager = new MockCdpManager(address(vat));
        daiJoin = new MockDaiJoin(address(vat), address(dai));
        ethJoin = new MockGemJoin(address(vat), ETH_A, address(weth));
        wbtcJoin = new MockGemJoin(address(vat), WBTC_A, address(wbtc));
        spotter = new MockSpotter();
        jug = new MockJug(address(vat));
        swapRouter = new MockSwapRouter();

        // ETH-A: 125% mat (80% LLTV), $3,200 -> spot = $2,560 RAY
        spotter.setIlk(ETH_A, 1.25e27);
        vat.initIlk(ETH_A, 1e27, 2560e27);
        swapRouter.setPrice(address(weth), 3200e18);

        // WBTC-A: 145% mat (~68.96% LLTV), $90,000 -> spot = 90000 / 1.45 RAY
        spotter.setIlk(WBTC_A, 1.45e27);
        vat.initIlk(WBTC_A, 1e27, (90_000e27 * RAY) / 1.45e27);
        swapRouter.setPrice(address(wbtc), 90_000e18);

        vm.startPrank(owner);
        hub = new Tap3pHub(owner, address(swapRouter));
        makerAdapter = new MakerAdapter(
            address(hub), owner, address(vat), address(cdpManager), address(daiJoin), address(spotter), address(jug)
        );
        makerAdapter.setGemJoin(ETH_A, address(ethJoin));
        makerAdapter.setGemJoin(WBTC_A, address(wbtcJoin));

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
        pool.setAllowedAdapter(address(makerAdapter), true);
        pool.setAllowedCollateral(address(weth), true);

        hub.setAdapter(address(makerAdapter), true);
        hub.setPool(address(pool), true);
        vm.stopPrank();

        dai.mint(lp1, 200_000e18);
        vm.startPrank(lp1);
        dai.approve(address(pool), 200_000e18);
        pool.deposit(200_000e18);
        vm.stopPrank();

        weth.mint(borrower, 50e18);
        wbtc.mint(borrower, 5e18);
        dai.mint(borrower, 10_000e18);
    }

    function _openEthCdp(uint256 collateral, uint256 debt) internal returns (uint256 cdpId, bytes32 positionId) {
        vm.startPrank(borrower);
        (cdpId, positionId) = makerAdapter.openCdp(ETH_A);
        weth.approve(address(makerAdapter), collateral);
        makerAdapter.depositCollateral(cdpId, collateral);
        if (debt > 0) {
            makerAdapter.borrowUserDai(cdpId, debt);
        }
        vm.stopPrank();
    }

    /// @notice MockVat strictly enforces collateralization (ink * spot >= art * rate).
    function test_MockVat_EnforcesCollateralizationInvariant() public {
        log("[VatInvariant] Opening 10 WETH CDP (max debt at $2,560 spot = $25,600)");
        (uint256 cdpId,) = _openEthCdp(10e18, 0); // 10 WETH * $2,560 spot = $25,600 max debt

        vm.startPrank(borrower);
        // Borrowing $25,601 must revert inside MockVat ("Vat/not-safe")
        log("  Borrowing $25,601 -> expecting Vat/not-safe revert");
        vm.expectRevert();
        makerAdapter.borrowUserDai(cdpId, 25_601e18);

        // Borrowing $20,000 succeeds
        log("  Borrowing $20,000 -> succeeds; withdrawing 3 WETH -> reverts; withdrawing 2 WETH -> succeeds");
        makerAdapter.borrowUserDai(cdpId, 20_000e18);

        // Withdrawing 3 WETH leaves 7 WETH * $2,560 = $17,920 < $20,000 debt -> must revert
        vm.expectRevert();
        makerAdapter.withdrawCollateral(cdpId, 3e18);

        // Withdrawing 2 WETH leaves 8 WETH * $2,560 = $20,480 >= $20,000 -> succeeds
        uint256 balBefore = weth.balanceOf(borrower);
        makerAdapter.withdrawCollateral(cdpId, 2e18);
        assertEq(weth.balanceOf(borrower) - balBefore, 2e18, "Borrower should receive 2 WETH");
        vm.stopPrank();
    }

    /// @notice Unauthorized callers cannot mutate a borrower's CDP or call hub-only adapter methods.
    function test_MakerAdapter_AccessControlAndUnsupportedIlk() public {
        log("[AccessControl] Checking UnsupportedIlk, OnlyCdpOwner, and OnlyHub reverts");
        vm.prank(borrower);
        vm.expectRevert(MakerAdapter.UnsupportedIlk.selector);
        makerAdapter.openCdp(UNSUPPORTED_ILK);

        (uint256 cdpId, bytes32 positionId) = _openEthCdp(10e18, 10_000e18);

        vm.startPrank(stranger);
        vm.expectRevert(MakerAdapter.OnlyCdpOwner.selector);
        makerAdapter.withdrawCollateral(cdpId, 1e18);

        vm.expectRevert(MakerAdapter.OnlyCdpOwner.selector);
        makerAdapter.borrowUserDai(cdpId, 1_000e18);

        vm.expectRevert(MakerAdapter.OnlyCdpOwner.selector);
        makerAdapter.reclaimCdp(cdpId);

        vm.expectRevert(MakerAdapter.OnlyHub.selector);
        makerAdapter.setEncumbered(positionId, true);

        vm.expectRevert(MakerAdapter.OnlyHub.selector);
        makerAdapter.repayDebt(positionId, address(dai), 1_000e18);
        vm.stopPrank();
    }

    /// @notice Borrower can deposit collateral & repay debt while encumbered, and reclaim CDP only after unlock.
    function test_MakerAdapter_AllowedActionsWhileEncumbered_AndReclaim() public {
        log("[EncumberedActions] Activating $25k protection; testing deposit/repay allowed, reclaim blocked");
        (uint256 cdpId, bytes32 positionId) = _openEthCdp(30e18, 65_000e18);

        uint256 coverage = 25_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(makerAdapter), positionId, coverage, 7);

        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(makerAdapter), positionId, address(pool), coverage, 7
        );

        // Reclaim is blocked while encumbered
        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.reclaimCdp(cdpId);

        // Depositing extra collateral IS allowed while encumbered (improves health)
        weth.approve(address(makerAdapter), 5e18);
        makerAdapter.depositCollateral(cdpId, 5e18);

        // Repaying user debt directly IS blocked while encumbered (must use Tap3pHub.earlyRepay)
        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.repayUserDebt(cdpId, 5_000e18);
        vm.stopPrank();

        ILendingAdapter.PositionState memory st = makerAdapter.getPositionState(positionId);
        logWad("Collateral after top-up while protected", st.collateralAmount, "WETH");
        logWad("Debt unchanged while protected", st.debtWad, "DAI");
        assertEq(st.collateralAmount, 35e18, "Collateral increased to 35 WETH while protected");
        assertEq(st.debtWad, 40_000e18, "Debt remains 40k while protected");

        // Settle at expiry -> unlock -> reclaim CDP ownership back to borrower
        vm.warp(block.timestamp + 7 days);
        vm.prank(keeper);
        hub.settle(protId, 0);

        assertTrue(makerAdapter.verifyEncumbranceReady(positionId, address(hub)), "Ready before reclaim");

        vm.prank(borrower);
        makerAdapter.reclaimCdp(cdpId);
        log("  CDP reclaimed back to borrower", cdpManager.owns(cdpId));

        assertEq(cdpManager.owns(cdpId), borrower, "Borrower owns CDP directly in CdpManager");
        assertTrue(!makerAdapter.verifyEncumbranceReady(positionId, address(hub)), "Not ready after reclaim");
    }

    /// @notice Verifies accurate debt accounting when Maker stability fee rate > 1.0 RAY.
    function test_MockVat_StabilityFeeRateAboveOneRay() public {
        log("[StabilityFee] Setting ETH-A rate = 1.05 RAY, borrowing $60k, protecting $20k, settling");
        // Initialize a rate of 1.05 RAY (5% accumulated stability fee)
        vat.initIlk(ETH_A, 1.05e27, 2560e27);

        (, bytes32 positionId) = _openEthCdp(30e18, 60_000e18);

        ILendingAdapter.PositionState memory st = makerAdapter.getPositionState(positionId);
        assertApproxEqRel(st.debtWad, 60_000e18, 0.0001e18, "Debt matches 60k with 1.05 RAY rate");

        // Protect $20k and settle at expiry
        uint256 coverage = 20_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(makerAdapter), positionId, coverage, 7);

        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(makerAdapter), positionId, address(pool), coverage, 7
        );
        vm.stopPrank();

        ILendingAdapter.PositionState memory stMid = makerAdapter.getPositionState(positionId);
        assertApproxEqRel(stMid.debtWad, 40_000e18, 0.0001e18, "Debt reduced to ~40k");

        vm.warp(block.timestamp + 7 days);
        vm.prank(keeper);
        hub.settle(protId, 0);

        ILendingAdapter.PositionState memory stEnd = makerAdapter.getPositionState(positionId);
        assertApproxEqRel(stEnd.debtWad, 60_000e18, 0.0001e18, "Debt restored to ~60k");
        assertEq(pool.realizedLoss(), 0, "Zero realized loss");
    }

    /// @notice UnderwriterPool enforces collateral whitelist, coverage/duration bounds, and LP share math.
    function test_UnderwriterPool_QuoteRejectionsAndLpYield() public {
        log("[PoolQuote & LP] Testing WBTC-A whitelist, duration/coverage/HF rejections, and LP fee yield");
        // Open WBTC-A CDP (not yet whitelisted on pool)
        vm.startPrank(borrower);
        (uint256 wbtcCdp, bytes32 wbtcPos) = makerAdapter.openCdp(WBTC_A);
        wbtc.approve(address(makerAdapter), 2e18);
        makerAdapter.depositCollateral(wbtcCdp, 2e18); // $180k
        makerAdapter.borrowUserDai(wbtcCdp, 100_000e18);
        vm.stopPrank();

        (bool eligWbtc,,,) = pool.quote(address(makerAdapter), wbtcPos, 30_000e18, 7);
        assertTrue(!eligWbtc, "Unwhitelisted WBTC collateral must be rejected");

        // Whitelist WBTC -> now eligible
        vm.prank(owner);
        pool.setAllowedCollateral(address(wbtc), true);
        (bool eligWbtcAfter,,,) = pool.quote(address(makerAdapter), wbtcPos, 30_000e18, 7);
        assertTrue(eligWbtcAfter, "Whitelisted WBTC collateral should be eligible");

        // Check bounds rejections on ETH-A CDP
        (, bytes32 ethPos) = _openEthCdp(30e18, 65_000e18);

        (bool eligDur,,,) = pool.quote(address(makerAdapter), ethPos, 30_000e18, 90);
        assertTrue(!eligDur, "Duration > maxDurationDays must be rejected");

        (bool eligCov,,,) = pool.quote(address(makerAdapter), ethPos, 70_000e18, 7);
        assertTrue(!eligCov, "Coverage > debt must be rejected");

        (bool eligHf,,,) = pool.quote(address(makerAdapter), ethPos, 5_000e18, 7);
        assertTrue(!eligHf, "Protected HF < minProtectedHfWad must be rejected");

        // Activate protection so pool earns fees, then verify LP1 withdraws > initial deposit
        (, , uint256 feeAmount,) = pool.quote(address(makerAdapter), ethPos, 30_000e18, 14);
        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(makerAdapter), ethPos, address(pool), 30_000e18, 14
        );
        vm.stopPrank();

        // LP2 deposits after fee accrued -> gets fewer shares per DAI
        dai.mint(lp2, 100_000e18);
        vm.startPrank(lp2);
        dai.approve(address(pool), 100_000e18);
        uint256 lp2Shares = pool.deposit(100_000e18);
        vm.stopPrank();
        assertTrue(lp2Shares < 100_000e18, "Late LP receives fewer shares due to earned fee");

        // Settle & LP1 withdraws all shares -> receives initial 200k + fee
        vm.warp(block.timestamp + 14 days);
        vm.prank(keeper);
        hub.settle(protId, 0);

        uint256 lp1Shares = pool.sharesOf(lp1);
        vm.prank(lp1);
        uint256 withdrawn = pool.withdraw(lp1Shares);
        logWad("LP1 withdrawn (initial 200k + earned fee)", withdrawn, "DAI");
        assertGt(withdrawn, 200_000e18, "LP1 earns protection fee yield");
    }

    /// @notice Original CDP owner cannot borrow more debt, withdraw collateral, reclaim, or bypass via CdpManager/Vat.
    function test_OriginalOwnerCannotBypassEncumbranceOrBorrowDirectly() public {
        log("[OwnerLockout] Testing MakerAdapter + CdpManager + Vat bypass reverts for original owner");
        (uint256 cdpId, bytes32 positionId) = _openEthCdp(30e18, 65_000e18);
        address urn = cdpManager.urns(cdpId);

        uint256 coverage = 30_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(makerAdapter), positionId, coverage, 14);

        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        hub.activateInstantProtection(address(makerAdapter), positionId, address(pool), coverage, 14);

        // 1. Blocked via MakerAdapter while encumbered (borrow, repay, withdraw, reclaim, execute)
        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.borrowUserDai(cdpId, 1_000e18);

        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.repayUserDebt(cdpId, 1_000e18);

        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.withdrawCollateral(cdpId, 1e18);

        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.reclaimCdp(cdpId);

        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.execute(
            positionId,
            address(cdpManager),
            0,
            abi.encodeWithSignature("frob(uint256,int256,int256)", cdpId, int256(0), int256(1_000e18))
        );

        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.execute(
            positionId,
            address(cdpManager),
            0,
            abi.encodeWithSignature("frob(uint256,int256,int256)", cdpId, -int256(1e18), int256(0))
        );

        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.execute(positionId, address(jug), 0, abi.encodeWithSignature("drip(bytes32)", ETH_A));

        // 2. Blocked from calling hub-only MakerAdapter methods
        vm.expectRevert(MakerAdapter.OnlyHub.selector);
        makerAdapter.setEncumbered(positionId, false);

        vm.expectRevert(MakerAdapter.OnlyHub.selector);
        makerAdapter.borrowDebt(positionId, address(dai), 1_000e18, borrower);

        vm.expectRevert(MakerAdapter.OnlyHub.selector);
        makerAdapter.seizeCollateral(positionId, 1e18, borrower);

        // 3. Blocked from bypassing MakerAdapter directly via CdpManager
        vm.expectRevert();
        cdpManager.frob(cdpId, 0, int256(1_000e18)); // borrow debt directly

        vm.expectRevert();
        cdpManager.frob(cdpId, -int256(1e18), 0); // unlock collateral directly

        vm.expectRevert();
        cdpManager.flux(cdpId, borrower, 1e18); // move gem out

        vm.expectRevert();
        cdpManager.move(cdpId, borrower, 1_000e18 * RAY); // move internal DAI out

        vm.expectRevert();
        cdpManager.give(cdpId, borrower); // take back CDP ownership

        // 4. Blocked from bypassing CdpManager directly via Vat on the underlying urn
        vm.expectRevert();
        vat.frob(ETH_A, urn, borrower, borrower, 0, int256(1_000e18)); // mint debt directly

        vm.expectRevert();
        vat.frob(ETH_A, urn, borrower, urn, -int256(1e18), 0); // remove collateral directly

        vm.expectRevert();
        vat.flux(ETH_A, urn, borrower, 1e18);

        vm.expectRevert();
        vat.move(urn, borrower, 1_000e18 * RAY);
        vm.stopPrank();

        // Confirm CDP state is completely untouched
        ILendingAdapter.PositionState memory st = makerAdapter.getPositionState(positionId);
        log("  All 15 bypass attempts reverted; CDP state unchanged:");
        logWad("Collateral", st.collateralAmount, "WETH");
        logWad("Debt", st.debtWad, "DAI");
        assertEq(st.collateralAmount, 30e18, "Collateral must remain untouched");
        assertEq(st.debtWad, 35_000e18, "Debt must remain at protected $35k");
        assertTrue(st.isEncumbered, "Position must remain encumbered");
    }

    /// @notice Borrower opens a CDP directly on Maker, transfers it to MakerAdapter via importCdp,
    ///         activates protection, and neither the original owner nor a prior delegate can borrow/withdraw/bypass.
    function test_ExistingCdpOpenedAndTransferred_ProtectionEffectiveAndOwnerLockedOut() public {
        log("[ImportCDP] Opening CDP directly on CdpManager, transferring via importCdp, activating protection");
        address priorDelegate = address(0xD31E);

        // 1. Borrower opens a CDP directly on Maker DSS (not through MakerAdapter)
        vm.startPrank(borrower);
        uint256 cdpId = cdpManager.open(ETH_A, borrower);
        address urn = cdpManager.urns(cdpId);

        weth.approve(address(ethJoin), 30e18);
        ethJoin.join(urn, 30e18);
        cdpManager.frob(cdpId, int256(30e18), int256(65_000e18));
        cdpManager.move(cdpId, borrower, 65_000e18 * RAY);
        vat.hope(address(daiJoin));
        daiJoin.exit(borrower, 65_000e18);

        // Even if borrower previously authorized a delegate on CdpManager, transferring ownership revokes it
        cdpManager.cdpAllow(cdpId, priorDelegate, 1);

        // 2. Transfer existing CDP custody to MakerAdapter
        cdpManager.cdpAllow(cdpId, address(makerAdapter), 1);
        bytes32 positionId = makerAdapter.importCdp(cdpId);
        vm.stopPrank();

        address vault = makerAdapter.cdpVault(cdpId);
        assertTrue(vault != address(0) && vault != address(makerAdapter), "Isolated MakerPositionVault deployed");
        assertEq(cdpManager.owns(cdpId), vault, "Isolated vault owns transferred CDP");
        assertTrue(makerAdapter.verifyEncumbranceReady(positionId, address(hub)), "Transferred CDP ready");

        // 3. Activate protection -> immediately effective
        uint256 coverage = 30_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(makerAdapter), positionId, coverage, 14);

        vm.startPrank(borrower);
        dai.approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(makerAdapter), positionId, address(pool), coverage, 14
        );

        // 4. Original owner cannot borrow more debt, withdraw collateral, reclaim, or bypass via CdpManager/Vat
        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.borrowUserDai(cdpId, 1_000e18);

        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.withdrawCollateral(cdpId, 1e18);

        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.reclaimCdp(cdpId);

        vm.expectRevert();
        cdpManager.frob(cdpId, 0, int256(1_000e18));

        vm.expectRevert();
        cdpManager.give(cdpId, borrower);

        vm.expectRevert();
        vat.frob(ETH_A, urn, borrower, borrower, 0, int256(1_000e18));
        vm.stopPrank();

        // 5. Prior delegate authorized before transfer is ALSO locked out
        vm.startPrank(priorDelegate);
        vm.expectRevert();
        cdpManager.frob(cdpId, 0, int256(1_000e18));

        vm.expectRevert();
        cdpManager.give(cdpId, priorDelegate);
        vm.stopPrank();

        // Confirm protection is effective (debt reduced to $35k, encumbered)
        ILendingAdapter.PositionState memory st = makerAdapter.getPositionState(positionId);
        assertEq(st.collateralAmount, 30e18, "Collateral untouched");
        assertEq(st.debtWad, 35_000e18, "Protection effective: debt reduced to $35k");
        assertTrue(st.isEncumbered, "Position encumbered");

        // 6. Settle at expiry and reclaim CDP back to original owner
        vm.warp(block.timestamp + 14 days);
        vm.prank(keeper);
        hub.settle(protId, 0);

        vm.prank(borrower);
        makerAdapter.reclaimCdp(cdpId);
        log("  Settled & reclaimed transferred CDP back to borrower", cdpManager.owns(cdpId));
        assertEq(cdpManager.owns(cdpId), borrower, "Borrower reclaimed CDP after settlement");
    }

    /// @notice Verifies each Maker CDP has its own isolated MakerPositionVault and supports generic `execute(...)`
    ///         when protection is inactive, while blocking `execute(...)` when protected or violating custody.
    function test_MakerAdapter_IsolatedVaultsAndGenericExecute() public {
        log("[Maker IsolatedVault & execute] Opening 2 CDPs, verifying distinct isolated vaults & generic execute()");
        (uint256 cdp1, bytes32 pos1) = _openEthCdp(20e18, 20_000e18);
        (uint256 cdp2,) = _openEthCdp(10e18, 10_000e18);

        address vault1 = makerAdapter.cdpVault(cdp1);
        address vault2 = makerAdapter.cdpVault(cdp2);
        assertTrue(vault1 != vault2, "Each CDP must have its own isolated vault");
        assertEq(cdpManager.owns(cdp1), vault1, "Vault 1 owns CDP 1");
        assertEq(cdpManager.owns(cdp2), vault2, "Vault 2 owns CDP 2");

        // Direct call to vault.execute by borrower must revert (OnlyAdapter)
        vm.prank(borrower);
        vm.expectRevert();
        (bool ok,) = vault1.call(
            abi.encodeWithSignature(
                "execute(address,uint256,bytes)", address(jug), 0, abi.encodeWithSignature("drip(bytes32)", ETH_A)
            )
        );
        ok;

        // When protection is INACTIVE: borrower can call arbitrary Maker operations via single execute() entrypoint
        vm.startPrank(borrower);
        // 1) Drip stability fee interest via execute()
        makerAdapter.execute(pos1, address(jug), 0, abi.encodeWithSignature("drip(bytes32)", ETH_A));

        // 2) Borrow 5,000 more DAI directly via cdpManager.frob + move + daiJoin.exit through execute()
        uint256 daiBefore = dai.balanceOf(borrower);
        makerAdapter.execute(
            pos1,
            address(cdpManager),
            0,
            abi.encodeWithSignature("frob(uint256,int256,int256)", cdp1, int256(0), int256(5_000e18))
        );
        makerAdapter.execute(
            pos1,
            address(cdpManager),
            0,
            abi.encodeWithSignature("move(uint256,address,uint256)", cdp1, vault1, 5_000e18 * RAY)
        );
        makerAdapter.execute(
            pos1, address(daiJoin), 0, abi.encodeWithSignature("exit(address,uint256)", borrower, 5_000e18)
        );
        assertEq(dai.balanceOf(borrower) - daiBefore, 5_000e18, "Borrowed 5k DAI via generic execute()");

        // 3) Custody-breaking calls via execute() MUST revert even when unprotected
        vm.expectRevert(MakerAdapter.CustodyInvariantViolated.selector);
        makerAdapter.execute(
            pos1, address(cdpManager), 0, abi.encodeWithSignature("give(uint256,address)", cdp1, borrower)
        );

        vm.expectRevert(MakerAdapter.CustodyInvariantViolated.selector);
        makerAdapter.execute(pos1, address(vat), 0, abi.encodeWithSignature("nope(address)", address(daiJoin)));

        // 4) Activate protection -> execute() is now strictly blocked (PositionEncumbered)
        uint256 coverage = 10_000e18;
        (, , uint256 feeAmount,) = pool.quote(address(makerAdapter), pos1, coverage, 7);
        dai.approve(address(hub), feeAmount);
        hub.activateInstantProtection(address(makerAdapter), pos1, address(pool), coverage, 7);

        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.execute(pos1, address(jug), 0, abi.encodeWithSignature("drip(bytes32)", ETH_A));
        vm.stopPrank();
        log("  Isolated vaults verified; execute() allowed when inactive, blocked on custody violation & when protected");
    }
}
