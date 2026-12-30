// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {TestBase} from "../TestBase.sol";
import {Tap3pHub} from "../../src/Tap3pHub.sol";
import {UnderwriterPool} from "../../src/UnderwriterPool.sol";
import {MakerAdapter} from "../../src/adapters/MakerAdapter.sol";
import {MorphoAdapter} from "../../src/adapters/MorphoAdapter.sol";
import {AaveAdapter} from "../../src/adapters/AaveAdapter.sol";
import {UniswapV3SwapAdapter} from "../../src/adapters/UniswapV3SwapAdapter.sol";
import {IERC20} from "../../src/interfaces/IERC20.sol";
import {ILendingAdapter} from "../../src/interfaces/ILendingAdapter.sol";
import {ICdpManager, IDaiJoin, IGemJoin, IVat} from "../../src/interfaces/IMakerDSS.sol";
import {IMorpho, MarketParams} from "../../src/interfaces/IMorpho.sol";
import {IAaveV3Pool} from "../../src/interfaces/IAaveV3.sol";

interface IWETH is IERC20 {
    function deposit() external payable;
}

interface IDaiMint is IERC20 {
    function mint(address usr, uint256 wad) external;
}

interface IVatFile {
    function file(bytes32 ilk, bytes32 what, uint256 data) external;
    function frob(bytes32 i, address u, address v, address w, int256 dink, int256 dart) external;
}

/// @title MainnetForkTest
/// @notice End-to-end integration tests running on an Ethereum Mainnet fork (block 26,737,264)
///         against real Maker/Sky DSS, real Morpho Blue (wstETH/USDC), and real Uniswap v3.
contract MainnetForkTest is TestBase {
    uint256 constant WAD = 1e18;
    uint256 constant RAY = 1e27;
    uint256 constant USDC_UNIT = 1e6;

    // Canonical Ethereum Mainnet Addresses
    address constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    address constant DAI = 0x6B175474E89094C44Da98b954EedeAC495271d0F;
    address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    address constant WSTETH = 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0;

    // Maker / Sky DSS
    address constant VAT = 0x35D1b3F3D7966A1DFe207aa4514C12a259A0492B;
    address constant CDP_MANAGER = 0x5ef30b9986345249bc32d8928B7ee64DE9435E39;
    address constant DAI_JOIN = 0x9759A6Ac90977b93B58547b4A71c78317f391A28;
    address constant ETH_A_JOIN = 0x2F0b23f53734252Bda2277357e97e1517d6B042A;
    address constant SPOTTER = 0x65C79fcB50Ca1594B025960e539eD7A9a6D434A3;
    address constant JUG = 0x19c0976f590D67707E62397C87829d896Dc0f1F1;
    address constant PAUSE_PROXY = 0xBE8E3e3618f7474F8cB1d074A26afFef007E98FB;
    bytes32 constant ETH_A = bytes32("ETH-A");

    // Morpho Blue & real wstETH/USDC (86% LLTV) market
    address constant MORPHO_BLUE = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    bytes32 constant MORPHO_WSTETH_USDC_ID =
        0xb323495f7e4148be5643a4ea4a8221eef163e4bccfdedc2a6f4696baacbc86cc;

    // Aave v3 Mainnet
    address constant AAVE_V3_POOL = 0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2;
    address constant AAVE_V3_ORACLE = 0x54586bE62E3c3580375aE3723C145253060Ca0C2;
    address constant AAVE_V3_DATA_PROVIDER = 0x41393e5e337606dc3821075Af65AeE84D7688CBD;

    // Uniswap v3 SwapRouter
    address constant UNISWAP_V3_ROUTER = 0xE592427A0AEce92De3Edee1F18E0157C05861564;

    // Mainnet Liquidity Whales (verified at block 26,737,264)
    address constant USDC_WHALE = 0x37305B1cD40574E4C5Ce33f8e8306Be057fD7341; // Sky LitePSM
    address constant WSTETH_WHALE = 0x0B925eD163218f6662a35e0f0371Ac234f9E9371; // Aave aEthwstETH

    address owner = address(0xA11CE);
    address borrower = address(0xB0B1);
    address priorDelegate = address(0xD31E);
    address lp = address(0x1001);
    address keeper = address(0x3001);

    Tap3pHub hub;
    MakerAdapter makerAdapter;
    MorphoAdapter morphoAdapter;
    AaveAdapter aaveAdapter;
    UniswapV3SwapAdapter swapAdapter;
    UnderwriterPool daiPool;
    UnderwriterPool usdcPool;

    function setUp() public {
        vm.startPrank(owner);
        swapAdapter = new UniswapV3SwapAdapter(UNISWAP_V3_ROUTER, 500);
        hub = new Tap3pHub(owner, address(swapAdapter));

        makerAdapter = new MakerAdapter(address(hub), owner, VAT, CDP_MANAGER, DAI_JOIN, SPOTTER, JUG);
        makerAdapter.setGemJoin(ETH_A, ETH_A_JOIN);

        morphoAdapter = new MorphoAdapter(address(hub), owner, MORPHO_BLUE);
        aaveAdapter = new AaveAdapter(address(hub), owner, AAVE_V3_POOL, AAVE_V3_ORACLE, AAVE_V3_DATA_PROVIDER);

        // 18-decimal DAI UnderwriterPool (for Maker ETH-A)
        daiPool = new UnderwriterPool(
            address(hub),
            DAI,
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
        daiPool.setAllowedAdapter(address(makerAdapter), true);
        daiPool.setAllowedCollateral(WETH, true);

        // 6-decimal USDC UnderwriterPool (for Morpho Blue wstETH/USDC)
        usdcPool = new UnderwriterPool(
            address(hub),
            USDC,
            owner,
            UnderwriterPool.PoolParams({
                baseDailyFeeWad: 0.0005e18,
                timeFactorWad: 0.03e18,
                riskSpreadMultiplierWad: 0.0004e18,
                maxCoveragePerLoan: 150_000 * USDC_UNIT,
                maxUtilizationWad: 0.85e18,
                minDurationDays: 1,
                maxDurationDays: 45,
                maxInitialLtvWad: 0.78e18,
                minProtectedHfWad: 1.4e18
            })
        );
        usdcPool.setAllowedAdapter(address(morphoAdapter), true);
        usdcPool.setAllowedAdapter(address(aaveAdapter), true);
        usdcPool.setAllowedCollateral(WSTETH, true);
        usdcPool.setAllowedCollateral(WETH, true);

        hub.setAdapter(address(makerAdapter), true);
        hub.setAdapter(address(morphoAdapter), true);
        hub.setAdapter(address(aaveAdapter), true);
        hub.setPool(address(daiPool), true);
        hub.setPool(address(usdcPool), true);
        vm.stopPrank();

        // Fund LP with 250,000 DAI (via canonical DaiJoin ward) & 250,000 USDC (via Sky LitePSM whale)
        vm.prank(DAI_JOIN);
        IDaiMint(DAI).mint(lp, 250_000e18);
        vm.prank(DAI_JOIN);
        IDaiMint(DAI).mint(borrower, 5_000e18);

        vm.prank(USDC_WHALE);
        IERC20(USDC).transfer(lp, 250_000 * USDC_UNIT);
        vm.prank(USDC_WHALE);
        IERC20(USDC).transfer(borrower, 5_000 * USDC_UNIT);

        // Fund borrower with 120 WETH (via native deposit) & 80 wstETH (via Aave whale)
        vm.deal(borrower, 120 ether);
        vm.prank(borrower);
        IWETH(WETH).deposit{value: 120 ether}();

        vm.prank(WSTETH_WHALE);
        IERC20(WSTETH).transfer(borrower, 80e18);

        // At block 26,737,264 Maker/Sky froze ETH-A debt ceiling (line = 0); raise on fork for testing
        vm.prank(PAUSE_PROXY);
        IVatFile(VAT).file(ETH_A, "line", 500_000_000 * 1e45);

        // LP deposits into both pools
        vm.startPrank(lp);
        IERC20(DAI).approve(address(daiPool), 250_000e18);
        daiPool.deposit(250_000e18);
        IERC20(USDC).approve(address(usdcPool), 250_000 * USDC_UNIT);
        usdcPool.deposit(250_000 * USDC_UNIT);
        vm.stopPrank();
    }

    /// @notice Real Mainnet Maker DSS (ETH-A): open CDP -> Instant Protection -> owner lockout -> Stage 1 re-borrow.
    function test_MainnetFork_Maker_InstantProtection_Stage1Reborrow() public {
        log("[MainnetFork Maker Stage1] Opening real Mainnet ETH-A CDP: 80 WETH / 65,000 DAI");
        vm.startPrank(borrower);
        (uint256 cdpId, bytes32 positionId) = makerAdapter.openCdp(ETH_A);
        IERC20(WETH).approve(address(makerAdapter), 80e18);
        makerAdapter.depositCollateral(cdpId, 80e18);
        makerAdapter.borrowUserDai(cdpId, 65_000e18);
        vm.stopPrank();

        ILendingAdapter.PositionState memory stInit = makerAdapter.getPositionState(positionId);
        logWad("Real Mainnet ETH-A collateral value", stInit.collateralValueWad, "USD");
        logWad("Initial debt", stInit.debtWad, "DAI");

        uint256 coverage = 30_000e18;
        (bool eligible,, uint256 feeAmount,) = daiPool.quote(address(makerAdapter), positionId, coverage, 14);
        logWad("Quoted 14d fee", feeAmount, "DAI");
        assertTrue(eligible, "Maker ETH-A quote should be eligible");

        vm.startPrank(borrower);
        IERC20(DAI).approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(makerAdapter), positionId, address(daiPool), coverage, 14
        );

        // Verify original owner is blocked on MakerAdapter (borrow, repay, withdraw, reclaim, execute), DssCdpManager, and Vat
        address urn = ICdpManager(CDP_MANAGER).urns(cdpId);
        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.borrowUserDai(cdpId, 1_000e18);
        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.repayUserDebt(cdpId, 1_000e18);
        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.withdrawCollateral(cdpId, 1e18);
        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.reclaimCdp(cdpId);
        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.execute(positionId, JUG, 0, abi.encodeWithSignature("drip(bytes32)", ETH_A));
        vm.expectRevert();
        ICdpManager(CDP_MANAGER).frob(cdpId, 0, int256(1_000e18));
        vm.expectRevert();
        IVatFile(VAT).frob(ETH_A, urn, borrower, borrower, 0, int256(1_000e18));
        vm.stopPrank();

        ILendingAdapter.PositionState memory stMid = makerAdapter.getPositionState(positionId);
        logWad("Protected debt on real Maker Vat", stMid.debtWad, "DAI");
        assertApproxEqRel(stMid.debtWad, 35_000e18, 0.001e18, "Debt reduced to ~$35k");

        // Warp 14 days (real Mainnet stability fee accrues) & settle via Stage 1 re-borrow
        vm.warp(block.timestamp + 14 days);
        uint256 poolBalBefore = IERC20(DAI).balanceOf(address(daiPool));
        vm.prank(keeper);
        hub.settle(protId, 0);

        ILendingAdapter.PositionState memory stAfter = makerAdapter.getPositionState(positionId);
        logWad("Post-settlement collateral", stAfter.collateralAmount, "WETH");
        logWad("Post-settlement debt (incl. 14d stability fee)", stAfter.debtWad, "DAI");
        logWad("Pool principal recovered", IERC20(DAI).balanceOf(address(daiPool)) - poolBalBefore, "DAI");

        assertEq(stAfter.collateralAmount, 80e18, "Zero WETH sold");
        assertTrue(!stAfter.isEncumbered, "Encumbrance released");
        assertEq(IERC20(DAI).balanceOf(address(daiPool)) - poolBalBefore, coverage, "100% principal recovered");
        assertEq(daiPool.realizedLoss(), 0, "Zero bad debt");
    }

    /// @notice Real Mainnet Maker DSS: open CDP directly on DssCdpManager -> importCdp -> lockout -> reclaim.
    function test_MainnetFork_Maker_ImportExistingCdp_AndOwnerLockout() public {
        log("[MainnetFork Maker Import] Opening CDP directly on real DssCdpManager, transferring via importCdp");
        vm.startPrank(borrower);
        uint256 cdpId = ICdpManager(CDP_MANAGER).open(ETH_A, borrower);
        address urn = ICdpManager(CDP_MANAGER).urns(cdpId);

        IERC20(WETH).approve(ETH_A_JOIN, 80e18);
        IGemJoin(ETH_A_JOIN).join(urn, 80e18);
        (, uint256 rate,,,) = IVat(VAT).ilks(ETH_A);
        uint256 dart = (65_000e18 * RAY + rate - 1) / rate;
        ICdpManager(CDP_MANAGER).frob(cdpId, int256(80e18), int256(dart));
        ICdpManager(CDP_MANAGER).move(cdpId, borrower, 65_000e18 * RAY);
        IVat(VAT).hope(DAI_JOIN);
        IDaiJoin(DAI_JOIN).exit(borrower, 65_000e18);

        // Authorize prior delegate before transferring custody
        ICdpManager(CDP_MANAGER).cdpAllow(cdpId, priorDelegate, 1);

        // Transfer custody to MakerAdapter
        ICdpManager(CDP_MANAGER).cdpAllow(cdpId, address(makerAdapter), 1);
        bytes32 positionId = makerAdapter.importCdp(cdpId);
        vm.stopPrank();

        assertEq(
            ICdpManager(CDP_MANAGER).owns(cdpId),
            makerAdapter.cdpVault(cdpId),
            "Isolated MakerPositionVault owns real CDP"
        );

        // Activate protection
        uint256 coverage = 30_000e18;
        (, , uint256 feeAmount,) = daiPool.quote(address(makerAdapter), positionId, coverage, 7);
        vm.startPrank(borrower);
        IERC20(DAI).approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(makerAdapter), positionId, address(daiPool), coverage, 7
        );
        vm.expectRevert(MakerAdapter.PositionEncumbered.selector);
        makerAdapter.borrowUserDai(cdpId, 1_000e18);
        vm.stopPrank();

        // Prior delegate is locked out on real Mainnet DssCdpManager
        vm.prank(priorDelegate);
        vm.expectRevert();
        ICdpManager(CDP_MANAGER).frob(cdpId, 0, int256(1_000e18));

        // Settle & reclaim CDP back to borrower
        vm.warp(block.timestamp + 7 days);
        vm.prank(keeper);
        hub.settle(protId, 0);

        vm.prank(borrower);
        makerAdapter.reclaimCdp(cdpId);
        log("  Real Mainnet CDP reclaimed back to borrower", ICdpManager(CDP_MANAGER).owns(cdpId));
        assertEq(ICdpManager(CDP_MANAGER).owns(cdpId), borrower, "Borrower reclaimed real Mainnet CDP");
    }

    /// @notice Real Mainnet Maker DSS + real Mainnet Uniswap v3: Stage 2 fallback collateral swap.
    function test_MainnetFork_Maker_Stage2Fallback_RealUniswapV3Swap() public {
        log("[MainnetFork Maker Stage2 UniV3] Opening 80 WETH / 65,000 DAI CDP, crashing ETH-A spot, settling via real Uniswap v3");
        vm.startPrank(borrower);
        (uint256 cdpId, bytes32 positionId) = makerAdapter.openCdp(ETH_A);
        IERC20(WETH).approve(address(makerAdapter), 80e18);
        makerAdapter.depositCollateral(cdpId, 80e18);
        makerAdapter.borrowUserDai(cdpId, 65_000e18);
        vm.stopPrank();

        uint256 coverage = 30_000e18;
        (, , uint256 feeAmount,) = daiPool.quote(address(makerAdapter), positionId, coverage, 10);
        vm.startPrank(borrower);
        IERC20(DAI).approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(makerAdapter), positionId, address(daiPool), coverage, 10
        );
        vm.stopPrank();

        // Simulate ETH-A oracle drop to ~$1,015 -> spot = 700 RAY
        // At 700 spot, 80 WETH max safe debt @ 1.05 = $53,333 (< $65,000), forcing Stage 2 Uniswap v3 swap!
        vm.prank(SPOTTER);
        IVatFile(VAT).file(ETH_A, "spot", 700e27);

        vm.warp(block.timestamp + 10 days);
        uint256 poolBalBefore = IERC20(DAI).balanceOf(address(daiPool));
        vm.prank(keeper);
        hub.settle(protId, 0);

        (, , , , , , Tap3pHub.ProtectionStatus status, , , , , , , , , uint256 recovered) = hub.protections(protId);
        ILendingAdapter.PositionState memory stAfter = makerAdapter.getPositionState(positionId);
        logWad("Recovered via real Uniswap v3 WETH->DAI swap", recovered, "DAI");
        logWad("WETH sold on Uniswap v3", 80e18 - stAfter.collateralAmount, "WETH");
        logWad("Residual WETH kept by borrower", stAfter.collateralAmount, "WETH");

        assertEq(uint256(status), uint256(Tap3pHub.ProtectionStatus.SETTLED_FALLBACK), "Settled via Stage 2 fallback");
        assertEq(recovered, coverage, "Pool made 100% whole via real Uniswap v3 swap");
        assertEq(IERC20(DAI).balanceOf(address(daiPool)) - poolBalBefore, coverage, "Pool received full coverage");
        assertTrue(stAfter.collateralAmount < 80e18 && stAfter.collateralAmount > 0, "Borrower kept residual WETH");
    }

    /// @notice Real Mainnet Morpho Blue (wstETH / USDC 86% LLTV): open custodial position -> protect -> lockout -> settle.
    function test_MainnetFork_Morpho_WstEthUsdc_InstantProtection_Stage1Reborrow() public {
        log("[MainnetFork Morpho Stage1] Using real Mainnet Morpho Blue wstETH/USDC market (86% LLTV)");
        MarketParams memory mp = IMorpho(MORPHO_BLUE).idToMarketParams(MORPHO_WSTETH_USDC_ID);
        assertEq(mp.loanToken, USDC, "Loan token is Mainnet USDC");
        assertEq(mp.collateralToken, WSTETH, "Collateral token is Mainnet wstETH");

        vm.startPrank(borrower);
        (bytes32 positionId, address vault) = morphoAdapter.openPosition(mp);
        IERC20(WSTETH).approve(address(morphoAdapter), 60e18);
        morphoAdapter.supplyCollateral(positionId, 60e18);
        morphoAdapter.borrowUser(positionId, 65_000 * USDC_UNIT);
        vm.stopPrank();

        ILendingAdapter.PositionState memory stInit = morphoAdapter.getPositionState(positionId);
        log("  Real Mainnet wstETH collateral value (USDC 6-dec)", stInit.collateralValueWad);
        log("  Initial debt (USDC 6-dec)", stInit.debtWad);

        uint256 coverage = 30_000 * USDC_UNIT;
        (bool eligible,, uint256 feeAmount,) = usdcPool.quote(address(morphoAdapter), positionId, coverage, 14);
        log("  Quoted 14d USDC fee (6-dec)", feeAmount);
        assertTrue(eligible, "Morpho wstETH/USDC quote should be eligible");

        vm.startPrank(borrower);
        IERC20(USDC).approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(morphoAdapter), positionId, address(usdcPool), coverage, 14
        );

        // Verify original owner is blocked on MorphoAdapter (borrow, repay, withdraw, execute) AND directly on real Mainnet Morpho Blue
        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.borrowUser(positionId, 1_000 * USDC_UNIT);
        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.repayUserDebt(positionId, 1_000 * USDC_UNIT);
        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.withdrawCollateral(positionId, 1e18);
        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.execute(
            positionId,
            MORPHO_BLUE,
            0,
            abi.encodeWithSignature("accrueInterest((address,address,address,address,uint256))", mp)
        );
        vm.expectRevert();
        IMorpho(MORPHO_BLUE).borrow(mp, 1_000 * USDC_UNIT, 0, vault, borrower);
        vm.expectRevert();
        IMorpho(MORPHO_BLUE).withdrawCollateral(mp, 1e18, vault, borrower);
        vm.stopPrank();

        ILendingAdapter.PositionState memory stMid = morphoAdapter.getPositionState(positionId);
        log("  Protected debt on real Morpho Blue (USDC 6-dec)", stMid.debtWad);
        assertApproxEqRel(stMid.debtWad, 35_000 * USDC_UNIT, 0.001e18, "Debt reduced to ~35k USDC");

        // Warp 14 days (real Morpho AdaptiveCurveIRM interest accrues) & settle Stage 1
        vm.warp(block.timestamp + 14 days);
        uint256 poolBalBefore = IERC20(USDC).balanceOf(address(usdcPool));
        vm.prank(keeper);
        hub.settle(protId, 0);

        ILendingAdapter.PositionState memory stAfter = morphoAdapter.getPositionState(positionId);
        logWad("Post-settlement collateral", stAfter.collateralAmount, "wstETH");
        log("  Post-settlement debt (USDC 6-dec, incl. 14d IRM interest)", stAfter.debtWad);
        log("  Pool USDC recovered (6-dec)", IERC20(USDC).balanceOf(address(usdcPool)) - poolBalBefore);

        assertEq(stAfter.collateralAmount, 60e18, "Zero wstETH sold");
        assertTrue(!stAfter.isEncumbered, "Encumbrance released");
        assertEq(IERC20(USDC).balanceOf(address(usdcPool)) - poolBalBefore, coverage, "100% USDC principal recovered");
        assertEq(usdcPool.realizedLoss(), 0, "Zero bad debt");
    }

    /// @notice Real Mainnet Morpho Blue: migrate an existing EOA wstETH/USDC position via real zero-fee flashLoan.
    function test_MainnetFork_Morpho_MigrateExistingPositionViaFlashLoan() public {
        log("[MainnetFork Morpho Migrate] Opening EOA wstETH/USDC position on real Morpho Blue, migrating via real flashLoan");
        MarketParams memory mp = IMorpho(MORPHO_BLUE).idToMarketParams(MORPHO_WSTETH_USDC_ID);

        vm.startPrank(borrower);
        IERC20(WSTETH).approve(MORPHO_BLUE, 60e18);
        IMorpho(MORPHO_BLUE).supplyCollateral(mp, 60e18, borrower, "");
        IMorpho(MORPHO_BLUE).borrow(mp, 65_000 * USDC_UNIT, 0, borrower, borrower);

        // Authorize MorphoAdapter & atomically migrate via real Mainnet Morpho Blue zero-fee flashLoan
        IMorpho(MORPHO_BLUE).setAuthorization(address(morphoAdapter), true);
        (bytes32 positionId, address vault) = morphoAdapter.migratePosition(mp);
        vm.stopPrank();

        // EOA position cleared, vault holds entire position
        (, uint128 eoaShares, uint128 eoaColl) = IMorpho(MORPHO_BLUE).position(MORPHO_WSTETH_USDC_ID, borrower);
        assertEq(uint256(eoaShares), 0, "EOA borrowShares cleared");
        assertEq(uint256(eoaColl), 0, "EOA collateral cleared");

        ILendingAdapter.PositionState memory stMigrated = morphoAdapter.getPositionState(positionId);
        logWad("Migrated vault collateral", stMigrated.collateralAmount, "wstETH");
        log("  Migrated vault debt (USDC 6-dec)", stMigrated.debtWad);
        assertEq(stMigrated.collateralAmount, 60e18, "Vault holds 60 wstETH");
        assertApproxEqRel(stMigrated.debtWad, 65_000 * USDC_UNIT, 0.001e18, "Vault holds ~65k USDC debt");

        // Activate protection & verify original owner is locked out
        uint256 coverage = 30_000 * USDC_UNIT;
        (, , uint256 feeAmount,) = usdcPool.quote(address(morphoAdapter), positionId, coverage, 14);
        vm.startPrank(borrower);
        IERC20(USDC).approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(morphoAdapter), positionId, address(usdcPool), coverage, 14
        );

        vm.expectRevert(MorphoAdapter.PositionEncumbered.selector);
        morphoAdapter.borrowUser(positionId, 1_000 * USDC_UNIT);
        vm.expectRevert();
        IMorpho(MORPHO_BLUE).borrow(mp, 1_000 * USDC_UNIT, 0, vault, borrower);
        vm.stopPrank();

        // Settle at expiry
        vm.warp(block.timestamp + 14 days);
        vm.prank(keeper);
        hub.settle(protId, 0);

        ILendingAdapter.PositionState memory stEnd = morphoAdapter.getPositionState(positionId);
        log("  Settled migrated position debt (USDC 6-dec)", stEnd.debtWad);
        assertTrue(!stEnd.isEncumbered, "Unlocked after settlement");
        assertEq(usdcPool.realizedLoss(), 0, "Zero bad debt");
    }

    /// @notice Real Mainnet Aave v3 (WETH / USDC): open NEW isolated loan -> protect -> guard checks -> Stage 1 re-borrow.
    function test_MainnetFork_AaveV3_WethUsdc_NewLoan_InstantProtection_Stage1Reborrow() public {
        log("[MainnetFork Aave v3 Stage1] Opening NEW isolated Aave v3 loan: 80 WETH / 65,000 USDC");
        vm.startPrank(borrower);
        (bytes32 positionId, address vault) = aaveAdapter.openPosition(WETH, USDC);
        IERC20(WETH).approve(address(aaveAdapter), 80e18);
        aaveAdapter.supplyCollateral(positionId, 80e18);
        aaveAdapter.borrowUser(positionId, 65_000 * USDC_UNIT);
        vm.stopPrank();

        ILendingAdapter.PositionState memory stInit = aaveAdapter.getPositionState(positionId);
        log("  Real Mainnet Aave v3 WETH collateral value (USDC 6-dec)", stInit.collateralValueWad);
        log("  Initial debt (USDC 6-dec)", stInit.debtWad);

        uint256 coverage = 30_000 * USDC_UNIT;
        (bool eligible,, uint256 feeAmount,) = usdcPool.quote(address(aaveAdapter), positionId, coverage, 14);
        log("  Quoted 14d USDC fee (6-dec)", feeAmount);
        assertTrue(eligible, "Aave v3 WETH/USDC quote should be eligible");

        vm.startPrank(borrower);
        IERC20(USDC).approve(address(hub), feeAmount);
        uint256 protId = hub.activateInstantProtection(
            address(aaveAdapter), positionId, address(usdcPool), coverage, 14
        );

        // Verify ALL active-protection guards on AaveAdapter & real Mainnet Aave v3 Pool
        vm.expectRevert(AaveAdapter.PositionEncumbered.selector);
        aaveAdapter.borrowUser(positionId, 1_000 * USDC_UNIT);
        vm.expectRevert(AaveAdapter.PositionEncumbered.selector);
        aaveAdapter.repayUserDebt(positionId, 1_000 * USDC_UNIT);
        vm.expectRevert(AaveAdapter.PositionEncumbered.selector);
        aaveAdapter.withdrawCollateral(positionId, 1e18);
        vm.expectRevert(AaveAdapter.PositionEncumbered.selector);
        aaveAdapter.execute(
            positionId,
            AAVE_V3_POOL,
            0,
            abi.encodeWithSignature("borrow(address,uint256,uint256,uint16,address)", USDC, 1_000 * USDC_UNIT, 2, 0, vault)
        );
        vm.expectRevert();
        IAaveV3Pool(AAVE_V3_POOL).borrow(USDC, 1_000 * USDC_UNIT, 2, 0, vault);
        vm.stopPrank();

        ILendingAdapter.PositionState memory stMid = aaveAdapter.getPositionState(positionId);
        log("  Protected debt on real Aave v3 (USDC 6-dec)", stMid.debtWad);
        assertApproxEqRel(stMid.debtWad, 35_000 * USDC_UNIT, 0.001e18, "Debt reduced to ~35k USDC");

        // Warp 14 days (real Aave v3 variable interest accrues) & settle Stage 1 re-borrow
        vm.warp(block.timestamp + 14 days);
        uint256 poolBalBefore = IERC20(USDC).balanceOf(address(usdcPool));
        vm.prank(keeper);
        hub.settle(protId, 0);

        ILendingAdapter.PositionState memory stAfter = aaveAdapter.getPositionState(positionId);
        logWad("Post-settlement collateral (incl. aWETH yield)", stAfter.collateralAmount, "WETH");
        log("  Post-settlement debt (USDC 6-dec, incl. 14d Aave interest)", stAfter.debtWad);
        log("  Pool USDC recovered (6-dec)", IERC20(USDC).balanceOf(address(usdcPool)) - poolBalBefore);

        assertTrue(stAfter.collateralAmount >= 80e18, "Zero WETH sold (aWETH accrued supply yield)");
        assertTrue(!stAfter.isEncumbered, "Encumbrance released");
        assertEq(IERC20(USDC).balanceOf(address(usdcPool)) - poolBalBefore, coverage, "100% USDC principal recovered");
        assertEq(usdcPool.realizedLoss(), 0, "Zero bad debt");
    }
}
