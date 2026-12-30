// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Tap3pHub} from "../src/Tap3pHub.sol";
import {UnderwriterPool} from "../src/UnderwriterPool.sol";
import {MakerAdapter} from "../src/adapters/MakerAdapter.sol";
import {MorphoAdapter} from "../src/adapters/MorphoAdapter.sol";
import {AaveAdapter} from "../src/adapters/AaveAdapter.sol";
import {UniswapV3SwapAdapter} from "../src/adapters/UniswapV3SwapAdapter.sol";

interface VmForkScript {
    function startBroadcast(uint256 privateKey) external;
    function stopBroadcast() external;
    function writeFile(string calldata path, string calldata data) external;
    function toString(address value) external pure returns (string memory);
    function toString(uint256 value) external pure returns (string memory);
}

/// @title DeployMainnetFork
/// @notice Deploys Tap3pHub, MakerAdapter, UniswapV3SwapAdapter, CorePool, and AlphaPool
///         wired directly to real Ethereum Mainnet Maker/Sky DSS contracts on an Anvil mainnet fork.
contract DeployMainnetFork {
    VmForkScript internal constant vm = VmForkScript(address(uint160(uint256(keccak256("hevm cheat code")))));

    // Standard Anvil deployer (#0)
    uint256 internal constant DEPLOYER_PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
    address internal constant DEPLOYER = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;

    // Canonical Ethereum Mainnet Maker/Sky DSS, Morpho Blue & Uniswap v3 Addresses
    address internal constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    address internal constant WSTETH = 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0;
    address internal constant DAI = 0x6B175474E89094C44Da98b954EedeAC495271d0F;
    address internal constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    address internal constant VAT = 0x35D1b3F3D7966A1DFe207aa4514C12a259A0492B;
    address internal constant CDP_MANAGER = 0x5ef30b9986345249bc32d8928B7ee64DE9435E39;
    address internal constant DAI_JOIN = 0x9759A6Ac90977b93B58547b4A71c78317f391A28;
    address internal constant ETH_A_JOIN = 0x2F0b23f53734252Bda2277357e97e1517d6B042A;
    address internal constant SPOTTER = 0x65C79fcB50Ca1594B025960e539eD7A9a6D434A3;
    address internal constant JUG = 0x19c0976f590D67707E62397C87829d896Dc0f1F1;
    address internal constant MORPHO_BLUE = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    address internal constant AAVE_V3_POOL = 0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2;
    address internal constant AAVE_V3_ORACLE = 0x54586bE62E3c3580375aE3723C145253060Ca0C2;
    address internal constant AAVE_V3_DATA_PROVIDER = 0x41393e5e337606dc3821075Af65AeE84D7688CBD;
    address internal constant UNISWAP_V3_ROUTER = 0xE592427A0AEce92De3Edee1F18E0157C05861564;

    bytes32 internal constant ETH_A = bytes32("ETH-A");

    function run() external {
        vm.startBroadcast(DEPLOYER_PK);

        UniswapV3SwapAdapter swapAdapter = new UniswapV3SwapAdapter(UNISWAP_V3_ROUTER, 500);
        Tap3pHub hub = new Tap3pHub(DEPLOYER, address(swapAdapter));

        MakerAdapter makerAdapter = new MakerAdapter(
            address(hub), DEPLOYER, VAT, CDP_MANAGER, DAI_JOIN, SPOTTER, JUG
        );
        makerAdapter.setGemJoin(ETH_A, ETH_A_JOIN);
        MorphoAdapter morphoAdapter = new MorphoAdapter(address(hub), DEPLOYER, MORPHO_BLUE);
        AaveAdapter aaveAdapter =
            new AaveAdapter(address(hub), DEPLOYER, AAVE_V3_POOL, AAVE_V3_ORACLE, AAVE_V3_DATA_PROVIDER);

        UnderwriterPool corePool = new UnderwriterPool(
            address(hub),
            DAI,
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
        corePool.setAllowedCollateral(WETH, true);

        UnderwriterPool alphaPool = new UnderwriterPool(
            address(hub),
            USDC,
            DEPLOYER,
            UnderwriterPool.PoolParams({
                baseDailyFeeWad: 0.0005e18, // 0.05%/day
                timeFactorWad: 0.03e18, // +3.0%/day exponential
                riskSpreadMultiplierWad: 0.0004e18,
                maxCoveragePerLoan: 200_000e6, // 200,000 USDC (6 decimals)
                maxUtilizationWad: 0.90e18,
                minDurationDays: 1,
                maxDurationDays: 90,
                maxInitialLtvWad: 0.84e18,
                minProtectedHfWad: 1.25e18
            })
        );
        alphaPool.setAllowedAdapter(address(morphoAdapter), true);
        alphaPool.setAllowedAdapter(address(aaveAdapter), true);
        alphaPool.setAllowedCollateral(WSTETH, true);
        alphaPool.setAllowedCollateral(WETH, true);

        hub.setAdapter(address(makerAdapter), true);
        hub.setAdapter(address(morphoAdapter), true);
        hub.setAdapter(address(aaveAdapter), true);
        hub.setPool(address(corePool), true);
        hub.setPool(address(alphaPool), true);

        vm.stopBroadcast();

        string memory json = string.concat(
            "{\n",
            '  "chainId": 31337,\n',
            '  "forkBlock": ', vm.toString(block.number), ",\n",
            '  "rpcUrl": "http://127.0.0.1:8545",\n',
            '  "mainnetContracts": {\n',
            '    "weth": "', vm.toString(WETH), '",\n',
            '    "wsteth": "', vm.toString(WSTETH), '",\n',
            '    "dai": "', vm.toString(DAI), '",\n',
            '    "usdc": "', vm.toString(USDC), '",\n',
            '    "vat": "', vm.toString(VAT), '",\n',
            '    "cdpManager": "', vm.toString(CDP_MANAGER), '",\n',
            '    "daiJoin": "', vm.toString(DAI_JOIN), '",\n',
            '    "ethAJoin": "', vm.toString(ETH_A_JOIN), '",\n',
            '    "spotter": "', vm.toString(SPOTTER), '",\n',
            '    "jug": "', vm.toString(JUG), '",\n',
            '    "morphoBlue": "', vm.toString(MORPHO_BLUE), '",\n',
            '    "aaveV3Pool": "', vm.toString(AAVE_V3_POOL), '",\n',
            '    "uniswapV3Router": "', vm.toString(UNISWAP_V3_ROUTER), '"\n',
            "  },\n",
            '  "tap3pContracts": {\n',
            '    "swapAdapter": "', vm.toString(address(swapAdapter)), '",\n',
            '    "tap3pHub": "', vm.toString(address(hub)), '",\n',
            '    "makerAdapter": "', vm.toString(address(makerAdapter)), '",\n',
            '    "morphoAdapter": "', vm.toString(address(morphoAdapter)), '",\n',
            '    "aaveAdapter": "', vm.toString(address(aaveAdapter)), '",\n',
            '    "daiPool": "', vm.toString(address(corePool)), '",\n',
            '    "usdcPool": "', vm.toString(address(alphaPool)), '"\n',
            "  }\n",
            "}\n"
        );
        vm.writeFile("deployments/mainnet-fork.json", json);
    }
}
