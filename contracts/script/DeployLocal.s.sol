// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Tap3pHub} from "../src/Tap3pHub.sol";
import {UnderwriterPool} from "../src/UnderwriterPool.sol";
import {MakerAdapter} from "../src/adapters/MakerAdapter.sol";
import {MockERC20} from "../test/mocks/MockERC20.sol";
import {
    MockCdpManager,
    MockDaiJoin,
    MockGemJoin,
    MockJug,
    MockSpotter,
    MockVat
} from "../test/mocks/MockMakerDSS.sol";
import {MockSwapRouter} from "../test/mocks/MockSwapRouter.sol";

interface VmScript {
    function startBroadcast(uint256 privateKey) external;
    function stopBroadcast() external;
    function writeFile(string calldata path, string calldata data) external;
    function toString(address value) external pure returns (string memory);
    function toString(uint256 value) external pure returns (string memory);
}

/// @title DeployLocal
/// @notice Deploys and seeds a complete tap3p + Mock Maker DSS test environment on local Anvil (chainId 31337).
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

    function run() external {
        // 1. Deploy core & Maker DSS mocks as Deployer (#0)
        vm.startBroadcast(DEPLOYER_PK);

        MockERC20 weth = new MockERC20("Wrapped Ether", "WETH");
        MockERC20 dai = new MockERC20("Dai Stablecoin", "DAI");

        MockVat vat = new MockVat();
        MockCdpManager cdpManager = new MockCdpManager(address(vat));
        MockDaiJoin daiJoin = new MockDaiJoin(address(vat), address(dai));
        MockGemJoin ethJoin = new MockGemJoin(address(vat), ETH_A, address(weth));
        MockSpotter spotter = new MockSpotter();
        MockJug jug = new MockJug(address(vat));
        MockSwapRouter swapRouter = new MockSwapRouter();

        // 125% liquidation ratio (80% LLTV), WETH = $3,200 -> spot = $2,560 RAY
        spotter.setIlk(ETH_A, 1.25e27);
        vat.initIlk(ETH_A, 1e27, 2560e27);
        swapRouter.setPrice(address(weth), 3200e18);

        Tap3pHub hub = new Tap3pHub(DEPLOYER, address(swapRouter));
        MakerAdapter makerAdapter = new MakerAdapter(
            address(hub), DEPLOYER, address(vat), address(cdpManager), address(daiJoin), address(spotter), address(jug)
        );
        makerAdapter.setGemJoin(ETH_A, address(ethJoin));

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
        alphaPool.setAllowedCollateral(address(weth), true);

        hub.setAdapter(address(makerAdapter), true);
        hub.setPool(address(corePool), true);
        hub.setPool(address(alphaPool), true);

        // Mint test tokens to Anvil accounts
        weth.mint(BORROWER, 50e18);
        dai.mint(BORROWER, 10_000e18);
        dai.mint(LP, 500_000e18);
        dai.mint(UW1, 100_000e18);
        dai.mint(UW2, 100_000e18);

        vm.stopBroadcast();

        // 2. LP (#2) seeds liquidity into Core Pool ($250k) & Alpha Pool ($150k)
        vm.startBroadcast(LP_PK);
        dai.approve(address(corePool), 250_000e18);
        corePool.deposit(250_000e18);
        dai.approve(address(alphaPool), 150_000e18);
        alphaPool.deposit(150_000e18);
        vm.stopBroadcast();

        // 3. Borrower (#1) opens starter Maker CDP #1: 30 WETH collateral, $65,000 DAI debt
        vm.startBroadcast(BORROWER_PK);
        (uint256 cdpId,) = makerAdapter.openCdp(ETH_A);
        weth.approve(address(makerAdapter), 30e18);
        makerAdapter.depositCollateral(cdpId, 30e18);
        makerAdapter.borrowUserDai(cdpId, 65_000e18);
        vm.stopBroadcast();

        // 4. Write deployment manifest to deployments/local.json
        string memory json = string.concat(
            "{\n",
            '  "chainId": 31337,\n',
            '  "rpcUrl": "http://127.0.0.1:8545",\n',
            '  "contracts": {\n',
            '    "weth": "', vm.toString(address(weth)), '",\n',
            '    "dai": "', vm.toString(address(dai)), '",\n',
            '    "vat": "', vm.toString(address(vat)), '",\n',
            '    "cdpManager": "', vm.toString(address(cdpManager)), '",\n',
            '    "daiJoin": "', vm.toString(address(daiJoin)), '",\n',
            '    "ethJoin": "', vm.toString(address(ethJoin)), '",\n',
            '    "spotter": "', vm.toString(address(spotter)), '",\n',
            '    "jug": "', vm.toString(address(jug)), '",\n',
            '    "swapRouter": "', vm.toString(address(swapRouter)), '",\n',
            '    "tap3pHub": "', vm.toString(address(hub)), '",\n',
            '    "makerAdapter": "', vm.toString(address(makerAdapter)), '",\n',
            '    "corePool": "', vm.toString(address(corePool)), '",\n',
            '    "alphaPool": "', vm.toString(address(alphaPool)), '"\n',
            "  },\n",
            '  "starterCdpId": ', vm.toString(cdpId), ",\n",
            '  "accounts": {\n',
            '    "deployer": "', vm.toString(DEPLOYER), '",\n',
            '    "borrower": "', vm.toString(BORROWER), '",\n',
            '    "lp": "', vm.toString(LP), '",\n',
            '    "underwriter1": "', vm.toString(UW1), '",\n',
            '    "underwriter2": "', vm.toString(UW2), '"\n',
            "  }\n",
            "}\n"
        );
        vm.writeFile("deployments/local.json", json);
    }
}
