import { createConfig, http } from 'wagmi';
import { mainnet } from 'wagmi/chains';
import { defineChain, type Address, type Hex } from 'viem';
import { connectorsForWallets } from '@rainbow-me/rainbowkit';
import {
  injectedWallet,
  metaMaskWallet,
  coinbaseWallet,
  rabbyWallet,
} from '@rainbow-me/rainbowkit/wallets';

export const anvilMainnetFork = defineChain({
  id: 31337,
  name: 'Anvil Mainnet Fork',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: {
    default: { http: ['http://127.0.0.1:8545'] },
  },
  testnet: true,
});

const connectors = connectorsForWallets(
  [
    {
      groupName: 'Recommended',
      wallets: [injectedWallet, metaMaskWallet, rabbyWallet, coinbaseWallet],
    },
  ],
  {
    appName: 'tap3p · Liquidation Protection',
    projectId: 'tap3p-local-dev',
  }
);

export const wagmiConfig = createConfig({
  chains: [anvilMainnetFork, mainnet],
  connectors,
  transports: {
    [anvilMainnetFork.id]: http('http://127.0.0.1:8545'),
    [mainnet.id]: http(),
  },
});

// Canonical Ethereum Mainnet Protocol Addresses (identical on Anvil Mainnet Fork)
export const MAINNET_ADDRESSES = {
  WETH: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2' as Address,
  WSTETH: '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0' as Address,
  DAI: '0x6B175474E89094C44Da98b954EedeAC495271d0F' as Address,
  USDC: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as Address,
  // Maker / Sky DSS
  VAT: '0x35D1b3F3D7966A1DFe207aa4514C12a259A0492B' as Address,
  CDP_MANAGER: '0x5ef30b9986345249bc32d8928B7ee64DE9435E39' as Address,
  DAI_JOIN: '0x9759A6Ac90977b93B58547b4A71c78317f391A28' as Address,
  ETH_A_JOIN: '0x2F0b23f53734252Bda2277357e97e1517d6B042A' as Address,
  SPOTTER: '0x65C79fcB50Ca1594B025960e539eD7A9a6D434A3' as Address,
  JUG: '0x19c0976f590D67707E62397C87829d896Dc0f1F1' as Address,
  // Morpho Blue
  MORPHO_BLUE: '0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb' as Address,
  // Aave v3
  AAVE_V3_POOL: '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2' as Address,
  AAVE_V3_ORACLE: '0x54586bE62E3c3580375aE3723C145253060Ca0C2' as Address,
  AAVE_V3_DATA_PROVIDER: '0x41393e5e337606dc3821075Af65AeE84D7688CBD' as Address,
  // Uniswap v3
  UNISWAP_V3_ROUTER: '0xE592427A0AEce92De3Edee1F18E0157C05861564' as Address,
} as const;

export const ETH_A_ILK: Hex =
  '0x4554482d41000000000000000000000000000000000000000000000000000000';

// Real Mainnet Morpho Blue wstETH / USDC (86% LLTV) market ID
export const MORPHO_WSTETH_USDC_MARKET_ID: Hex =
  '0xb323495f7e4148be5643a4ea4a8221eef163e4bccfdedc2a6f4696baacbc86cc';

export interface Tap3pDeploymentAddresses {
  tap3pHub: string;
  makerAdapter: string;
  morphoAdapter: string;
  aaveAdapter: string;
  daiPool: string;
  usdcPool: string;
}

export const EMPTY_DEPLOYMENT: Tap3pDeploymentAddresses = {
  tap3pHub: '',
  makerAdapter: '',
  morphoAdapter: '',
  aaveAdapter: '',
  daiPool: '',
  usdcPool: '',
};

const STORAGE_KEY = 'tap3p.deployment.addresses.v1';

export function loadSavedDeployment(): Tap3pDeploymentAddresses {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY_DEPLOYMENT;
    return { ...EMPTY_DEPLOYMENT, ...JSON.parse(raw) };
  } catch {
    return EMPTY_DEPLOYMENT;
  }
}

export function saveDeployment(cfg: Tap3pDeploymentAddresses): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage errors
  }
}
