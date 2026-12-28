import { PROTOCOLS } from '../data/defaults';
import {
  CollateralSymbol,
  EligibilityCheck,
  LoanPosition,
  PoolQuoteResult,
  ProtectionRecord,
  SettlementRecord,
  UnderwriterPoolConfig,
} from '../types/tap3p';

export const HF_SAFE_REBORROW = 1.05;
export const FALLBACK_SWAP_SLIPPAGE = 0.015; // 1.5% MEV-protected auction/swap slippage

export interface ComputedLoanMetrics {
  collateralPrice: number;
  collateralValueUsd: number;
  unprotectedDebt: number;
  protectedDebt: number;
  existingActiveCoverage: number;
  remainingUnprotectedDebt: number;
  unprotectedLtv: number;
  protectedLtv: number;
  unprotectedHf: number;
  protectedHf: number;
  unprotectedLiqPrice: number;
  protectedLiqPrice: number;
  wouldBeLiquidatedWithoutTap3p: boolean;
  isLiquidatableEvenProtected: boolean;
  maxSafeReborrowNow: number;
  estimatedShortfallNow: number;
  bufferExpansionPct: number;
}

export function computeLoanMetrics(
  loan: LoanPosition,
  prices: Record<CollateralSymbol, number>,
  activeProtections: ProtectionRecord[],
  additionalCoveragePreview = 0
): ComputedLoanMetrics {
  const protocol = PROTOCOLS[loan.protocolId];
  const collateralPrice = prices[loan.collateralSymbol];
  const collateralValueUsd = loan.collateralAmount * collateralPrice;

  const existingActiveCoverage = activeProtections
    .filter((p) => p.status === 'ACTIVE')
    .reduce((sum, p) => sum + p.filledAmount, 0);

  const remainingUnprotectedDebt = Math.max(
    0,
    loan.initialDebt - existingActiveCoverage
  );
  const totalCoverage = Math.min(
    loan.initialDebt,
    existingActiveCoverage + Math.max(0, additionalCoveragePreview)
  );

  const unprotectedDebt = loan.initialDebt;
  const protectedDebt = Math.max(0, unprotectedDebt - totalCoverage);

  const unprotectedLtv =
    collateralValueUsd > 0 ? unprotectedDebt / collateralValueUsd : 0;
  const protectedLtv =
    collateralValueUsd > 0 ? protectedDebt / collateralValueUsd : 0;

  const unprotectedHf =
    unprotectedDebt > 0
      ? (collateralValueUsd * protocol.lltv) / unprotectedDebt
      : Infinity;
  const protectedHf =
    protectedDebt > 0
      ? (collateralValueUsd * protocol.lltv) / protectedDebt
      : Infinity;

  const unprotectedLiqPrice =
    loan.collateralAmount > 0 && protocol.lltv > 0
      ? unprotectedDebt / (loan.collateralAmount * protocol.lltv)
      : 0;
  const protectedLiqPrice =
    loan.collateralAmount > 0 && protocol.lltv > 0
      ? protectedDebt / (loan.collateralAmount * protocol.lltv)
      : 0;

  const wouldBeLiquidatedWithoutTap3p = unprotectedHf < 1.0;
  const isLiquidatableEvenProtected = protectedDebt > 0 && protectedHf < 1.0;

  // Max safe stablecoins tap3p could re-borrow right now at settlement
  const maxTotalDebtSafe = (collateralValueUsd * protocol.lltv) / HF_SAFE_REBORROW;
  const maxSafeReborrowNow = Math.min(
    totalCoverage,
    Math.max(0, maxTotalDebtSafe - protectedDebt)
  );
  const estimatedShortfallNow = Math.max(0, totalCoverage - maxSafeReborrowNow);

  const bufferExpansionPct =
    unprotectedLiqPrice > 0
      ? ((unprotectedLiqPrice - protectedLiqPrice) / unprotectedLiqPrice) * 100
      : 0;

  return {
    collateralPrice,
    collateralValueUsd,
    unprotectedDebt,
    protectedDebt,
    existingActiveCoverage,
    remainingUnprotectedDebt,
    unprotectedLtv,
    protectedLtv,
    unprotectedHf,
    protectedHf,
    unprotectedLiqPrice,
    protectedLiqPrice,
    wouldBeLiquidatedWithoutTap3p,
    isLiquidatableEvenProtected,
    maxSafeReborrowNow,
    estimatedShortfallNow,
    bufferExpansionPct,
  };
}

export function evaluatePoolEligibility(
  pool: UnderwriterPoolConfig,
  loan: LoanPosition,
  coverage: number,
  durationDays: number,
  prices: Record<CollateralSymbol, number>,
  activeProtections: ProtectionRecord[] = []
): PoolQuoteResult {
  const protocol = PROTOCOLS[loan.protocolId];
  const metrics = computeLoanMetrics(
    loan,
    prices,
    activeProtections,
    coverage
  );

  // Evaluate current onchain LTV (reflects remaining unprotected debt)
  const currentLtv =
    metrics.collateralValueUsd > 0
      ? metrics.remainingUnprotectedDebt / metrics.collateralValueUsd
      : 0;

  const maxDeployable = pool.totalLiquidity * pool.maxUtilization;
  const availableLiquidity = Math.max(0, maxDeployable - pool.deployedLiquidity);

  const checks: EligibilityCheck[] = [
    {
      label: 'Protocol Supported',
      passed: pool.allowedProtocols.includes(loan.protocolId),
      detail: `${protocol.name} (${pool.allowedProtocols.map((p) => PROTOCOLS[p].shortName).join(', ')})`,
    },
    {
      label: 'Collateral Supported',
      passed: pool.allowedCollaterals.includes(loan.collateralSymbol),
      detail: `${loan.collateralSymbol} (Allowed: ${pool.allowedCollaterals.join(', ')})`,
    },
    {
      label: 'Coverage Limit',
      passed:
        coverage > 0 &&
        coverage <= pool.maxCoveragePerLoan &&
        coverage <= metrics.remainingUnprotectedDebt,
      detail: `${formatUsd(coverage)} / max ${formatUsd(Math.min(pool.maxCoveragePerLoan, metrics.remainingUnprotectedDebt))}`,
    },
    {
      label: 'Pool Liquidity & Utilization',
      passed: coverage <= availableLiquidity,
      detail: `${formatUsd(availableLiquidity)} available (cap ${(pool.maxUtilization * 100).toFixed(0)}%)`,
    },
    {
      label: 'Duration Bounds',
      passed:
        durationDays >= pool.minDurationDays &&
        durationDays <= pool.maxDurationDays,
      detail: `${durationDays}d (allowed ${pool.minDurationDays}d – ${pool.maxDurationDays}d)`,
    },
    {
      label: 'Current LTV Cap',
      passed: currentLtv <= pool.maxInitialLtv,
      detail: `${(currentLtv * 100).toFixed(1)}% / max ${(pool.maxInitialLtv * 100).toFixed(0)}%`,
    },
    {
      label: 'Post-Protection Health Factor',
      passed: metrics.protectedHf >= pool.minProtectedHf,
      detail: `${formatHf(metrics.protectedHf)} / min ${pool.minProtectedHf.toFixed(2)}x`,
    },
  ];

  // Exponential daily fee pricing:
  // Day t marginal rate = dailyBase * (1 + timeFactor)^(t - 1)
  // Total fee over d days = sum_{t=1..d} dailyBase * (1 + timeFactor)^(t - 1)
  const safeDays = Math.max(1, Math.round(durationDays));
  const ltvExcess = Math.max(0, currentLtv - 0.5);
  const dailyBaseWithRisk =
    pool.baseDailyFeeRate + ltvExcess * pool.riskSpreadMultiplier;

  const baseFeeRate = dailyBaseWithRisk * safeDays;
  const feeRate =
    pool.timeFactor > 0
      ? dailyBaseWithRisk *
        ((Math.pow(1 + pool.timeFactor, safeDays) - 1) / pool.timeFactor)
      : baseFeeRate;
  const exponentialTimeFeeRate = Math.max(0, feeRate - baseFeeRate);
  const effectiveDailyRate = feeRate / safeDays;
  const impliedApr = effectiveDailyRate * 365;
  const feeUsd = coverage * feeRate;

  return {
    eligible: checks.every((c) => c.passed),
    checks,
    feeRate,
    baseFeeRate,
    exponentialTimeFeeRate,
    effectiveDailyRate,
    impliedApr,
    feeUsd,
    availableLiquidity,
  };
}

export function computePoolCurveFeeRate(
  baseDailyFeeRate: number,
  timeFactor: number,
  days: number
): number {
  const safeDays = Math.max(1, Math.round(days));
  if (timeFactor <= 0) return baseDailyFeeRate * safeDays;
  return (
    baseDailyFeeRate *
    ((Math.pow(1 + timeFactor, safeDays) - 1) / timeFactor)
  );
}

export function simulateSettlement(
  loan: LoanPosition,
  protection: ProtectionRecord,
  prices: Record<CollateralSymbol, number>,
  currentDay: number,
  otherActiveCoverage = 0
): {
  record: SettlementRecord;
  updatedCollateralAmount: number;
  updatedInitialDebt: number;
} {
  const protocol = PROTOCOLS[loan.protocolId];
  const price = prices[loan.collateralSymbol];
  const coverage = protection.filledAmount;
  const remainingUnderlyingDebt = Math.max(
    0,
    loan.initialDebt - coverage - otherActiveCoverage
  );
  const collateralValueUsd = loan.collateralAmount * price;

  const activeDays = Math.max(
    1,
    currentDay - (protection.activatedAtDay ?? protection.createdAtDay)
  );
  const interestSavedUsd =
    coverage * protocol.borrowApr * (activeDays / 365);

  // Stage 1: Primary Unwind — re-borrow stablecoins up to safe HF
  const maxSafeTotalDebt = (collateralValueUsd * protocol.lltv) / HF_SAFE_REBORROW;
  const reborrowedAmount = Math.min(
    coverage,
    Math.max(0, maxSafeTotalDebt - remainingUnderlyingDebt)
  );
  const shortfall = Math.max(0, coverage - reborrowedAmount);

  // Happy Path: Full re-borrow, zero collateral sold
  if (shortfall < 0.01) {
    return {
      record: {
        id: `settle-${Date.now()}`,
        protectionId: protection.id,
        settledAtDay: currentDay,
        outcome: 'REBORROW',
        coverageAmount: coverage,
        reborrowedAmount: coverage,
        shortfallAmount: 0,
        collateralSold: 0,
        collateralSoldUsd: 0,
        recoveredTotal: coverage,
        badDebt: 0,
        collateralPriceAtSettlement: price,
        interestSavedUsd,
        feePaidUsd: protection.totalFee,
      },
      updatedCollateralAmount: loan.collateralAmount,
      updatedInitialDebt: loan.initialDebt,
    };
  }

  // Stage 2: Fallback Collateral Sale to cover shortfall
  const netPricePerUnit = price * (1 - FALLBACK_SWAP_SLIPPAGE);
  const neededUnitsForShortfall =
    netPricePerUnit > 0 ? shortfall / netPricePerUnit : loan.collateralAmount;

  const postSaleDebt = remainingUnderlyingDebt + reborrowedAmount;
  const minCollateralForPostSaleDebt =
    price > 0 && protocol.lltv > 0
      ? (postSaleDebt * HF_SAFE_REBORROW) / (price * protocol.lltv)
      : 0;

  let collateralSold = 0;
  let finalReborrow = reborrowedAmount;
  let finalUnderlyingDebt = postSaleDebt;
  let recoveredFromCollateral = 0;

  if (loan.collateralAmount - neededUnitsForShortfall >= minCollateralForPostSaleDebt) {
    collateralSold = neededUnitsForShortfall;
    recoveredFromCollateral = shortfall;
  } else {
    finalReborrow = 0;
    const totalObligation = remainingUnderlyingDebt + coverage;
    const totalProceedsAvailable = loan.collateralAmount * netPricePerUnit;

    if (totalProceedsAvailable >= totalObligation) {
      collateralSold = totalObligation / netPricePerUnit;
      recoveredFromCollateral = coverage;
      finalUnderlyingDebt = 0;
    } else {
      collateralSold = loan.collateralAmount;
      const residualAfterUnderlying = Math.max(
        0,
        totalProceedsAvailable - remainingUnderlyingDebt
      );
      recoveredFromCollateral = Math.min(coverage, residualAfterUnderlying);
      finalUnderlyingDebt = 0;
    }
  }

  const recoveredTotal = Math.min(
    coverage,
    finalReborrow + recoveredFromCollateral
  );
  const badDebt = Math.max(0, coverage - recoveredTotal);

  return {
    record: {
      id: `settle-${Date.now()}`,
      protectionId: protection.id,
      settledAtDay: currentDay,
      outcome: badDebt > 0.5 ? 'FALLBACK_BAD_DEBT' : 'FALLBACK_FULL',
      coverageAmount: coverage,
      reborrowedAmount: finalReborrow,
      shortfallAmount: coverage - finalReborrow,
      collateralSold,
      collateralSoldUsd: collateralSold * price,
      recoveredTotal,
      badDebt,
      collateralPriceAtSettlement: price,
      interestSavedUsd,
      feePaidUsd: protection.totalFee,
    },
    updatedCollateralAmount: Math.max(0, loan.collateralAmount - collateralSold),
    updatedInitialDebt: finalUnderlyingDebt + otherActiveCoverage,
  };
}

export function formatUsd(value: number, compact = false): string {
  if (!Number.isFinite(value)) return '∞';
  if (compact && Math.abs(value) >= 1_000_000) {
    return `$${(value / 1_000_000).toFixed(2)}M`;
  }
  if (compact && Math.abs(value) >= 10_000) {
    return `$${(value / 1_000).toFixed(1)}k`;
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: value < 100 ? 2 : 0,
  }).format(value);
}

export function formatPct(value: number, digits = 1): string {
  return `${(value * 100).toFixed(digits)}%`;
}

export function formatHf(hf: number): string {
  if (!Number.isFinite(hf) || hf > 99) return '∞';
  return `${hf.toFixed(2)}x`;
}
