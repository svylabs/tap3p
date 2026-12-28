import {
  CollateralAsset,
  CollateralSymbol,
  ProtocolConfig,
  ProtocolId,
  UnderwriterPoolConfig,
} from '../types/tap3p';

export const PROTOCOLS: Record<ProtocolId, ProtocolConfig> = {
  morpho: {
    id: 'morpho',
    name: 'Morpho Blue',
    shortName: 'Morpho',
    stablecoin: 'USDC',
    lltv: 0.86,
    maxBorrowLtv: 0.82,
    borrowApr: 0.068,
    liquidationPenalty: 0.045,
    adapterType: 'setAuthorization Manager',
    accentColor: '#3B82F6',
  },
  maker: {
    id: 'maker',
    name: 'Maker / Sky DSS',
    shortName: 'Maker',
    stablecoin: 'USDS',
    lltv: 0.82,
    maxBorrowLtv: 0.76,
    borrowApr: 0.062,
    liquidationPenalty: 0.13,
    adapterType: 'Urn / Vat.hope Proxy',
    accentColor: '#10B981',
  },
  euler: {
    id: 'euler',
    name: 'Euler v2 (EVK)',
    shortName: 'Euler v2',
    stablecoin: 'USDC',
    lltv: 0.85,
    maxBorrowLtv: 0.8,
    borrowApr: 0.072,
    liquidationPenalty: 0.06,
    adapterType: 'EVC Sub-Account Operator',
    accentColor: '#06B6D4',
  },
  aave: {
    id: 'aave',
    name: 'Aave v3',
    shortName: 'Aave v3',
    stablecoin: 'USDC',
    lltv: 0.83,
    maxBorrowLtv: 0.78,
    borrowApr: 0.059,
    liquidationPenalty: 0.05,
    adapterType: 'tap3p Position Proxy',
    accentColor: '#A855F7',
  },
};

export const COLLATERALS: Record<CollateralSymbol, CollateralAsset> = {
  WETH: {
    symbol: 'WETH',
    name: 'Wrapped Ether',
    initialPrice: 3200,
    volatilityLabel: 'Medium-High Vol',
  },
  wstETH: {
    symbol: 'wstETH',
    name: 'Wrapped stETH',
    initialPrice: 3750,
    volatilityLabel: 'Medium Vol',
  },
  WBTC: {
    symbol: 'WBTC',
    name: 'Wrapped Bitcoin',
    initialPrice: 92000,
    volatilityLabel: 'Medium Vol',
  },
};

export const INITIAL_PRICES: Record<CollateralSymbol, number> = {
  WETH: COLLATERALS.WETH.initialPrice,
  wstETH: COLLATERALS.wstETH.initialPrice,
  WBTC: COLLATERALS.WBTC.initialPrice,
};

export const INITIAL_POOLS: UnderwriterPoolConfig[] = [
  {
    id: 'pool-core',
    name: 'tap3p Core USDC Pool',
    description:
      'Conservative institutional underwriting pool targeting blue-chip collateral with strict post-protection Health Factor floors.',
    stablecoin: 'USDC',
    totalLiquidity: 500_000,
    deployedLiquidity: 115_000,
    earnedFees: 8_420,
    realizedLoss: 0,
    baseDailyFeeRate: 0.0005, // 0.05% base fee per day
    timeFactor: 0.03, // 3.0% daily exponential compounding factor
    riskSpreadMultiplier: 0.0004,
    maxCoveragePerLoan: 150_000,
    maxUtilization: 0.85,
    minDurationDays: 1,
    maxDurationDays: 45,
    maxInitialLtv: 0.78,
    minProtectedHf: 1.5,
    allowedProtocols: ['morpho', 'maker', 'euler', 'aave'],
    allowedCollaterals: ['WETH', 'wstETH', 'WBTC'],
  },
  {
    id: 'pool-alpha',
    name: 'Alpha High-Yield Buffer Pool',
    description:
      'Higher-risk tolerance pool accepting elevated initial LTVs and longer protection windows in exchange for wider risk spreads.',
    stablecoin: 'USDC',
    totalLiquidity: 250_000,
    deployedLiquidity: 40_000,
    earnedFees: 5_180,
    realizedLoss: 0,
    baseDailyFeeRate: 0.0008, // 0.08% base fee per day
    timeFactor: 0.045, // 4.5% daily exponential compounding factor
    riskSpreadMultiplier: 0.0006,
    maxCoveragePerLoan: 200_000,
    maxUtilization: 0.92,
    minDurationDays: 1,
    maxDurationDays: 90,
    maxInitialLtv: 0.84,
    minProtectedHf: 1.25,
    allowedProtocols: ['morpho', 'euler', 'aave'],
    allowedCollaterals: ['WETH', 'wstETH', 'WBTC'],
  },
];
