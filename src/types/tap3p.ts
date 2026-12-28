export type ProtocolId = 'morpho' | 'maker' | 'euler' | 'aave';
export type CollateralSymbol = 'WETH' | 'wstETH' | 'WBTC';
export type FundingModel = 'fok' | 'instant';

export interface ProtocolConfig {
  id: ProtocolId;
  name: string;
  shortName: string;
  stablecoin: string;
  lltv: number; // Liquidation LTV, e.g. 0.86
  maxBorrowLtv: number; // Max initial borrow LTV, e.g. 0.80
  borrowApr: number; // Annual borrow rate, e.g. 0.065
  liquidationPenalty: number; // e.g. 0.05
  adapterType: string;
  accentColor: string;
}

export interface CollateralAsset {
  symbol: CollateralSymbol;
  name: string;
  initialPrice: number;
  volatilityLabel: string;
}

export interface LoanPosition {
  id: string;
  protocolId: ProtocolId;
  collateralSymbol: CollateralSymbol;
  collateralAmount: number;
  initialDebt: number;
  currentDebt: number; // Debt currently on underlying protocol (reduced by protection when active)
  createdAtDay: number;
  encumbered: boolean;
  status: 'OPEN' | 'PROTECTED' | 'LIQUIDATED_UNPROTECTED' | 'CLOSED';
  protectionIds: string[];
  settlementHistory: SettlementRecord[];
}

export interface UnderwriterFill {
  id: string;
  underwriterName: string;
  amount: number;
  filledAtDay: number;
  feeShare: number;
}

export interface ProtectionRecord {
  id: string;
  loanId: string;
  model: FundingModel;
  stablecoin: string;
  targetCoverage: number;
  filledAmount: number;
  durationDays: number;
  feeRate: number; // Period fee rate (e.g. 0.015 = 1.5% for the duration)
  totalFee: number; // targetCoverage * feeRate
  createdAtDay: number;
  fundingDeadlineHours: number; // For FOK intents
  activatedAtDay: number | null;
  expiresAtDay: number | null;
  status:
    | 'PENDING_FOK'
    | 'ACTIVE'
    | 'KILLED_REFUNDED'
    | 'SETTLED_REBORROW'
    | 'SETTLED_FALLBACK'
    | 'SETTLED_EARLY';
  poolId?: string;
  fills: UnderwriterFill[];
}

export interface SettlementRecord {
  id: string;
  protectionId: string;
  settledAtDay: number;
  outcome: 'REBORROW' | 'FALLBACK_FULL' | 'FALLBACK_BAD_DEBT' | 'EARLY_REPAY';
  coverageAmount: number;
  reborrowedAmount: number;
  shortfallAmount: number;
  collateralSold: number;
  collateralSoldUsd: number;
  recoveredTotal: number;
  badDebt: number;
  collateralPriceAtSettlement: number;
  interestSavedUsd: number;
  feePaidUsd: number;
}

export interface UnderwriterPoolConfig {
  id: string;
  name: string;
  description: string;
  stablecoin: string;
  totalLiquidity: number;
  deployedLiquidity: number;
  earnedFees: number;
  realizedLoss: number;
  // Configurable risk & pricing parameters
  baseDailyFeeRate: number; // e.g., 0.0005 (0.05% per day)
  timeFactor: number; // e.g., 0.03 (3% exponential compounding per additional day)
  riskSpreadMultiplier: number; // extra daily spread for high LTV
  maxCoveragePerLoan: number;
  maxUtilization: number; // e.g., 0.85 (85%)
  minDurationDays: number;
  maxDurationDays: number;
  maxInitialLtv: number; // e.g., 0.78
  minProtectedHf: number; // e.g., 1.45
  allowedProtocols: ProtocolId[];
  allowedCollaterals: CollateralSymbol[];
}

export interface EligibilityCheck {
  label: string;
  passed: boolean;
  detail: string;
}

export interface PoolQuoteResult {
  eligible: boolean;
  checks: EligibilityCheck[];
  feeRate: number; // total period fee rate
  baseFeeRate: number; // linear baseDailyFeeRate * days
  exponentialTimeFeeRate: number; // extra fee from exponential time factor
  effectiveDailyRate: number; // feeRate / days
  impliedApr: number;
  feeUsd: number;
  availableLiquidity: number;
}

export interface ActivityEvent {
  id: string;
  day: number;
  type:
    | 'LOAN_OPENED'
    | 'FOK_CREATED'
    | 'FOK_FILL'
    | 'FOK_ACTIVATED'
    | 'FOK_KILLED'
    | 'INSTANT_ACTIVATED'
    | 'SETTLEMENT'
    | 'EARLY_REPAY'
    | 'POOL_UPDATED'
    | 'MARKET_SHOCK';
  title: string;
  detail: string;
  tone: 'neutral' | 'success' | 'warning' | 'danger' | 'indigo';
}
