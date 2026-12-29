// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Tap3pHub} from "../src/Tap3pHub.sol";
import {UnderwriterPool} from "../src/UnderwriterPool.sol";
import {MakerAdapter} from "../src/adapters/MakerAdapter.sol";
import {MorphoAdapter} from "../src/adapters/MorphoAdapter.sol";
import {MarketParams} from "../src/interfaces/IMorpho.sol";
import {MockERC20} from "../test/mocks/MockERC20.sol";
import {
    MockCdpManager,
    MockDaiJoin,
    MockGemJoin,
    MockJug,
    MockSpotter,
    MockVat
} from "../test/mocks/MockMakerDSS.sol";
import {MockMorpho, MockMorphoOracle} from "../test/mocks/MockMorpho.sol";
import {MockSwapRouter} from "../test/mocks/MockSwapRouter.sol";

interface VmScript {
    function startBroadcast(uint256 privateKey) external;
    function stopBroadcast() external;
    function writeFile(string calldata path, string calldata data) external;
    function toString(address value) external pure returns (string memory);
    function toString(uint256 value) external pure returns (string memory);
    function toString(bytes32 value) external pure returns (string memory);
}

/// @title DeployLocal
/// @notice Deploys and seeds a complete tap3p + Mock Maker DSS + Mock Morpho Blue test environment on local Anvil.
contract DeployLocal {
    VmScript internal constant vm = VmScript(address(uint160(uint256(keccak256("hevm cheat code")))));

    // Standard Anvil deterministic private keys
    uint256 internal constant DEPLOYER_PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
    uint256 internal constant BORROWER_PK = 0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d;
    uint256 internal constant LP_PK = 0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a;

    address internal constant DEPLOYER = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;
    address internal constant BORROWER = 0x70997970C51812dc3A010C7d01b50e0d17dc79C8;
    address internal constant LP = 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC;
    address internal constant UW1 = 0x90F79bf6EB2c4f870365E785982E1f101E93b906;
    address internal constant UW2 = 0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65;

    bytes32 internal constant ETH_A = bytes32("ETH-A");

    struct Deployed {
        address weth;
        address dai;
        address vat;
        address cdpManager;
        address daiJoin;
        address ethJoin;
        address spotter;
        address jug;
        address swapRouter;
        address morpho;
        address morphoOracle;
        address tap3pHub;
        address makerAdapter;
        address morphoAdapter;
        address corePool;
        address alphaPool;
        uint256 starterCdpId;
        bytes32 morphoMarketId;
    }

    function run() external {
        Deployed memory d;
        MarketParams memory morphoMarket;

        // 1. Deploy core, Maker DSS mocks, & Morpho Blue mocks as Deployer (#0)
        vm.startBroadcast(DEPLOYER_PK);

        MockERC20 weth = new MockERC20("Wrapped Ether", "WETH");
        MockERC20 dai = new MockERC20("Dai Stablecoin", "DAI");
        d.weth = address(weth);
        d.dai = address(dai);

        MockVat vat = new MockVat();
        MockCdpManager cdpManager = new MockCdpManager(address(vat));
        MockDaiJoin daiJoin = new MockDaiJoin(address(vat), address(dai));
        MockGemJoin ethJoin = new MockGemJoin(address(vat), ETH_A, address(weth));
        MockSpotter spotter = new MockSpotter();
        MockJug jug = new MockJug(address(vat));
        MockSwapRouter swapRouter = new MockSwapRouter();
        MockMorpho morpho = new MockMorpho();
        MockMorphoOracle morphoOracle = new MockMorphoOracle(3200e36);

        d.vat = address(vat);
        d.cdpManager = address(cdpManager);
        d.daiJoin = address(daiJoin);
        d.ethJoin = address(ethJoin);
        d.spotter = address(spotter);
        d.jug = address(jug);
        d.swapRouter = address(swapRouter);
        d.morpho = address(morpho);
        d.morphoOracle = address(morphoOracle);

        // 125% liquidation ratio (80% LLTV), WETH = $3,200 -> spot = $2,560 RAY
        spotter.setIlk(ETH_A, 1.25e27);
        vat.initIlk(ETH_A, 1e27, 2560e27);
        swapRouter.setPrice(address(weth), 3200e18);

        // Create Morpho Blue WETH / DAI market (86% LLTV)
        morphoMarket = MarketParams({
            loanToken: address(dai),
            collateralToken: address(weth),
            oracle: address(morphoOracle),
            irm: address(0),
            lltv: 0.86e18
        });
        morpho.createMarket(morphoMarket);
        d.morphoMarketId = morpho.id(morphoMarket);

        Tap3pHub hub = new Tap3pHub(DEPLOYER, address(swapRouter));
        MakerAdapter makerAdapter = new MakerAdapter(
            address(hub), DEPLOYER, address(vat), address(cdpManager), address(daiJoin), address(spotter), address(jug)
        );
        makerAdapter.setGemJoin(ETH_A, address(ethJoin));
        MorphoAdapter morphoAdapter = new MorphoAdapter(address(hub), DEPLOYER, address(morpho));

        d.tap3pHub = address(hub);
        d.makerAdapter = address(makerAdapter);
        d.morphoAdapter = address(morphoAdapter);

        UnderwriterPool corePool = new UnderwriterPool(
            address(hub),
            address(dai),
            DEPLOYER,
            UnderwriterPool.PoolParams({
                baseDailyFeeWad: 0.0005e18, // 0.05%/day
                timeFactorWad: 0.03e18, // +3.0%/day exponential
                riskSpreadMultiplierWad: 0.0004e18,
                maxCoveragePerLoan: 150_000e18,
                maxUtilizationWad: 0.85e18,
                minDurationDays: 1,
                maxDurationDays: 45,
                maxInitialLtvWad: 0.78e18,
                minProtectedHfWad: 1.4e18
            })
        );
        corePool.setAllowedAdapter(address(makerAdapter), true);
        corePool.setAllowedAdapter(address(morphoAdapter), true);
        corePool.setAllowedCollateral(address(weth), true);

        UnderwriterPool alphaPool = new UnderwriterPool(
            address(hub),
            address(dai),
            DEPLOYER,
            UnderwriterPool.PoolParams({
                baseDailyFeeWad: 0.0008e18, // 0.08%/day
                timeFactorWad: 0.045e18, // +4.5%/day exponential
                riskSpreadMultiplierWad: 0.0006e18,
                maxCoveragePerLoan: 200_000e18,
                maxUtilizationWad: 0.92e18,
                minDurationDays: 1,
                maxDurationDays: 90,
                maxInitialLtvWad: 0.84e18,
                minProtectedHfWad: 1.25e18
            })
        );
        alphaPool.setAllowedAdapter(address(makerAdapter), true);
        alphaPool.setAllowedAdapter(address(morphoAdapter), true);
        alphaPool.setAllowedCollateral(address(weth), true);

        d.corePool = address(corePool);
        d.alphaPool = address(alphaPool);

        hub.setAdapter(address(makerAdapter), true);
        hub.setAdapter(address(morphoAdapter), true);
        hub.setPool(address(corePool), true);
        hub.setPool(address(alphaPool), true);

        // Mint test tokens to Anvil accounts
        weth.mint(BORROWER, 100e18);
        dai.mint(BORROWER, 10_000e18);
        dai.mint(LP, 800_000e18);
        dai.mint(UW1, 100_000e18);
        dai.mint(UW2, 100_000e18);

        vm.stopBroadcast();

        // 2. LP (#2) seeds liquidity into Core Pool ($250k), Alpha Pool ($150k), & Morpho Market ($300k)
        vm.startBroadcast(LP_PK);
        dai.approve(address(corePool), 250_000e18);
        corePool.deposit(250_000e18);
        dai.approve(address(alphaPool), 150_000e18);
        alphaPool.deposit(150_000e18);
        dai.approve(address(morpho), 300_000e18);
        morpho.supply(morphoMarket, 300_000e18, 0, LP, "");
        vm.stopBroadcast();

        // 3. Borrower (#1) opens starter Maker CDP #1: 30 WETH collateral, $65,000 DAI debt
        vm.startBroadcast(BORROWER_PK);
        (d.starterCdpId,) = makerAdapter.openCdp(ETH_A);
        weth.approve(address(makerAdapter), 30e18);
        makerAdapter.depositCollateral(d.starterCdpId, 30e18);
        makerAdapter.borrowUserDai(d.starterCdpId, 65_000e18);
        vm.stopBroadcast();

        // 4. Write deployment manifest to deployments/local.json
        _writeManifest(d);
    }

    function _writeManifest(Deployed memory d) internal {
        string memory part1 = string.concat(
            "{\n",
            '  "chainId": 31337,\n',
            '  "rpcUrl": "http://127.0.0.1:8545",\n',
            '  "contracts": {\n',
            '    "weth": "', vm.toString(d.weth), '",\n',
            '    "dai": "', vm.toString(d.dai), '",\n',
            '    "vat": "', vm.toString(d.vat), '",\n',
            '    "cdpManager": "', vm.toString(d.cdpManager), '",\n',
            '    "daiJoin": "', vm.toString(d.daiJoin), '",\n',
            '    "ethJoin": "', vm.toString(d.ethJoin), '",\n',
            '    "spotter": "', vm.toString(d.spotter), '",\n',
            '    "jug": "', vm.toString(d.jug), '",\n'
        );
        string memory part2 = string.concat(
            '    "swapRouter": "', vm.toString(d.swapRouter), '",\n',
            '    "morpho": "', vm.toString(d.morpho), '",\n',
            '    "morphoOracle": "', vm.toString(d.morphoOracle), '",\n',
            '    "tap3pHub": "', vm.toString(d.tap3pHub), '",\n',
            '    "makerAdapter": "', vm.toString(d.makerAdapter), '",\n',
            '    "morphoAdapter": "', vm.toString(d.morphoAdapter), '",\n',
            '    "corePool": "', vm.toString(d.corePool), '",\n',
            '    "alphaPool": "', vm.toString(d.alphaPool), '"\n',
            "  },\n"
        );
        string memory part3 = string.concat(
            '  "starterCdpId": ', vm.toString(d.starterCdpId), ",\n",
            '  "morphoMarketId": "', vm.toString(d.morphoMarketId), '",\n',
            '  "accounts": {\n',
            '    "deployer": "', vm.toString(DEPLOYER), '",\n',
            '    "borrower": "', vm.toString(BORROWER), '",\n',
            '    "lp": "', vm.toString(LP), '",\n',
            '    "underwriter1": "', vm.toString(UW1), '",\n',
            '    "underwriter2": "', vm.toString(UW2), '"\n',
            "  }\n",
            "}\n"
        );
        vm.writeFile("deployments/local.json", string.concat(part1, part2, part3));
    }
}
