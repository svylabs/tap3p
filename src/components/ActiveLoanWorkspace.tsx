import React from 'react';
import {
  ShieldCheck,
  Lock,
  FastForward,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  XOctagon,
  Plus,
} from 'lucide-react';
import {
  CollateralSymbol,
  LoanPosition,
  ProtectionRecord,
  UnderwriterPoolConfig,
} from '../types/tap3p';
import { INITIAL_PRICES, PROTOCOLS } from '../data/defaults';
import {
  computeLoanMetrics,
  formatHf,
  formatPct,
  formatUsd,
} from '../engine/simulation';

interface ActiveLoanWorkspaceProps {
  loan: LoanPosition;
  protections: ProtectionRecord[];
  prices: Record<CollateralSymbol, number>;
  currentDay: number;
  pools: UnderwriterPoolConfig[];
  onSetPrice: (symbol: CollateralSymbol, price: number) => void;
  onResetPrice: (symbol: CollateralSymbol) => void;
  onFundFokIntent: (
    protectionId: string,
    underwriterName: string,
    amount: number
  ) => void;
  onKillFokIntent: (protectionId: string) => void;
  onSettleAtExpiry: (loanId: string, protectionId: string) => void;
  onEarlyRepay: (loanId: string, protectionId: string) => void;
  onAddProtection: () => void;
}

export const ActiveLoanWorkspace: React.FC<ActiveLoanWorkspaceProps> = ({
  loan,
  protections,
  prices,
  currentDay,
  pools,
  onSetPrice,
  onResetPrice,
  onFundFokIntent,
  onKillFokIntent,
  onSettleAtExpiry,
  onEarlyRepay,
  onAddProtection,
}) => {
  const protocol = PROTOCOLS[loan.protocolId];
  const activeProtections = protections.filter((p) => p.status === 'ACTIVE');
  const pendingFoks = protections.filter((p) => p.status === 'PENDING_FOK');

  const metrics = computeLoanMetrics(loan, prices, activeProtections);
  const basePrice = INITIAL_PRICES[loan.collateralSymbol];
  const pctChange = ((metrics.collateralPrice - basePrice) / basePrice) * 100;

  const latestSettlement = loan.settlementHistory[0] ?? null;
  const hasCurrentProtection =
    activeProtections.length > 0 || pendingFoks.length > 0;
  const canAddMore =
    !hasCurrentProtection &&
    loan.collateralAmount > 0 &&
    metrics.remainingUnprotectedDebt >= 500;

  return (
    <div className="space-y-5">
      {/* Main Position Card */}
      <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-6 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
          <div>
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <span className="font-medium text-zinc-200">{protocol.name}</span>
              <span>·</span>
              <span className="font-mono">
                {loan.collateralAmount.toFixed(2)} {loan.collateralSymbol}
              </span>
              {loan.encumbered && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300 text-[11px]">
                  <Lock className="w-3 h-3" /> Locked
                </span>
              )}
            </div>
            <h2 className="text-2xl font-semibold text-white font-mono tabular-nums mt-1">
              {formatUsd(metrics.collateralValueUsd)}
              <span className="text-sm font-normal text-zinc-500 ml-2">
                collateral
              </span>
            </h2>
          </div>

          <div className="flex items-center gap-2">
            {activeProtections.length > 0 ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-emerald-500/12 text-emerald-300 border border-emerald-500/25">
                <ShieldCheck className="w-3.5 h-3.5" />
                {activeProtections.length}{' '}
                {activeProtections.length === 1 ? 'Layer' : 'Layers'} ·{' '}
                {formatUsd(metrics.existingActiveCoverage)}
              </span>
            ) : pendingFoks.length > 0 ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-amber-500/12 text-amber-300 border border-amber-500/25">
                Pending Fill-or-Kill
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-zinc-800 text-zinc-300">
                Unprotected
              </span>
            )}

            {canAddMore && (
              <button
                onClick={onAddProtection}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Protection
              </button>
            )}
          </div>
        </div>

        {/* Liquidation Saved Banner */}
        {activeProtections.length > 0 &&
          metrics.wouldBeLiquidatedWithoutTap3p &&
          !metrics.isLiquidatableEvenProtected && (
            <div className="mb-6 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-3 text-sm text-emerald-200">
              <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
              <div>
                <strong>Liquidation prevented.</strong> {loan.collateralSymbol}{' '}
                fell below {formatUsd(metrics.unprotectedLiqPrice)}, but tap3p
                keeps your Health Factor at{' '}
                <span className="font-mono font-semibold">
                  {formatHf(metrics.protectedHf)}
                </span>
                .
              </div>
            </div>
          )}

        {/* 3 Clean Headline Metrics */}
        <div className="grid grid-cols-3 gap-4 py-4 px-5 rounded-xl bg-zinc-900/60 border border-zinc-800/70 mb-6">
          <div>
            <div className="text-xs text-zinc-500">Active Debt</div>
            <div className="text-lg font-mono font-semibold text-white tabular-nums mt-0.5">
              {formatUsd(metrics.protectedDebt)}
            </div>
            {activeProtections.length > 0 && (
              <div className="text-[11px] font-mono text-zinc-500">
                {formatUsd(metrics.existingActiveCoverage)} covered
              </div>
            )}
          </div>

          <div>
            <div className="text-xs text-zinc-500">Health Factor</div>
            <div
              className={`text-lg font-mono font-semibold tabular-nums mt-0.5 ${
                metrics.protectedHf < 1.0
                  ? 'text-rose-400'
                  : metrics.protectedHf < 1.3
                    ? 'text-amber-300'
                    : 'text-emerald-400'
              }`}
            >
              {formatHf(metrics.protectedHf)}
            </div>
            {activeProtections.length > 0 && (
              <div className="text-[11px] font-mono text-zinc-500">
                without tap3p: {formatHf(metrics.unprotectedHf)}
              </div>
            )}
          </div>

          <div>
            <div className="text-xs text-zinc-500">Liquidation Price</div>
            <div className="text-lg font-mono font-semibold text-white tabular-nums mt-0.5">
              {formatUsd(metrics.protectedLiqPrice)}
            </div>
            {activeProtections.length > 0 && (
              <div className="text-[11px] font-mono text-emerald-400">
                down from {formatUsd(metrics.unprotectedLiqPrice)}
              </div>
            )}
          </div>
        </div>

        {/* Pending Fill-or-Kill Intents */}
        {pendingFoks.length > 0 && (
          <div className="space-y-3 mb-6">
            {pendingFoks.map((pendingFok) => (
              <div
                key={pendingFok.id}
                className="p-4 rounded-xl bg-zinc-900/70 border border-amber-500/30 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-medium text-white">
                      Pending Fill-or-Kill ·{' '}
                      {formatUsd(pendingFok.targetCoverage)} ({pendingFok.durationDays}d)
                    </div>
                    <div className="text-xs text-zinc-400 mt-0.5">
                      Needs 100% fill within {pendingFok.fundingDeadlineHours}h
                      or refunds automatically.
                    </div>
                  </div>
                  <div className="text-right font-mono text-sm text-amber-300 font-semibold">
                    {(
                      (pendingFok.filledAmount / pendingFok.targetCoverage) *
                      100
                    ).toFixed(0)}
                    %
                  </div>
                </div>

                <div className="h-1.5 bg-zinc-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-indigo-500 transition-all"
                    style={{
                      width: `${(pendingFok.filledAmount / pendingFok.targetCoverage) * 100}%`,
                    }}
                  />
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => {
                      const rem =
                        pendingFok.targetCoverage - pendingFok.filledAmount;
                      onFundFokIntent(
                        pendingFok.id,
                        `Underwriter #${pendingFok.fills.length + 1}`,
                        Math.min(
                          rem,
                          Math.round(pendingFok.targetCoverage * 0.5)
                        )
                      );
                    }}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-white transition cursor-pointer"
                  >
                    Simulate +50% Fill
                  </button>
                  <button
                    onClick={() => {
                      const rem =
                        pendingFok.targetCoverage - pendingFok.filledAmount;
                      onFundFokIntent(pendingFok.id, 'Syndicate Lead', rem);
                    }}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer"
                  >
                    Fill & Activate
                  </button>
                  <button
                    onClick={() => onKillFokIntent(pendingFok.id)}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium text-rose-400 hover:bg-rose-500/10 transition cursor-pointer ml-auto"
                  >
                    <XOctagon className="w-3.5 h-3.5 inline mr-1" />
                    Expire
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Active Protection Layers List */}
        {activeProtections.length > 0 && (
          <div className="space-y-3 mb-6">
            <div className="text-xs font-medium text-zinc-400">
              Active Protection Layers ({activeProtections.length})
            </div>
            {activeProtections.map((prot, index) => {
              const poolName = prot.poolId
                ? pools.find((p) => p.id === prot.poolId)?.name
                : null;
              const daysLeft =
                prot.expiresAtDay !== null
                  ? Math.max(0, prot.expiresAtDay - currentDay)
                  : 0;
              const canReborrowThisLayer =
                metrics.maxSafeReborrowNow >= prot.filledAmount - 1;

              return (
                <div
                  key={prot.id}
                  className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800/90 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-sm font-semibold text-white font-mono">
                        <span>Layer #{index + 1}</span>
                        <span className="text-emerald-400">
                          {formatUsd(prot.filledAmount)}
                        </span>
                        <span className="text-xs font-sans font-normal text-zinc-400">
                          · {daysLeft}d left (Day {prot.expiresAtDay})
                        </span>
                      </div>
                      <div className="text-xs text-zinc-400 mt-0.5">
                        {prot.model === 'instant'
                          ? poolName ?? 'Underwriter Pool'
                          : `Fill-or-Kill (${prot.fills.length} LP${prot.fills.length > 1 ? 's' : ''})`}{' '}
                        · Fee {formatPct(prot.feeRate, 2)} (
                        {formatUsd(prot.totalFee)})
                      </div>
                    </div>

                    {canReborrowThisLayer ? (
                      <span className="text-[11px] text-emerald-400 inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Will re-borrow
                      </span>
                    ) : (
                      <span className="text-[11px] text-amber-300 inline-flex items-center gap-1">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Fallback sale
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => onSettleAtExpiry(loan.id, prot.id)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer"
                    >
                      <FastForward className="w-3.5 h-3.5" />
                      Settle at Expiry
                    </button>
                    <button
                      onClick={() => onEarlyRepay(loan.id, prot.id)}
                      className="py-2 px-3 rounded-lg text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 transition cursor-pointer"
                    >
                      Early Repay
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Contextual Price Simulator */}
        <div className="p-5 rounded-xl bg-zinc-900/50 border border-zinc-800/80">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="text-xs font-medium text-zinc-400">
              Test Market Volatility ({loan.collateralSymbol} Price)
            </div>
            <div className="flex items-center gap-2 font-mono text-sm">
              <span className="text-white font-semibold tabular-nums">
                {formatUsd(metrics.collateralPrice)}
              </span>
              <span
                className={`text-xs tabular-nums ${
                  pctChange < -0.5
                    ? 'text-rose-400'
                    : pctChange > 0.5
                      ? 'text-emerald-400'
                      : 'text-zinc-500'
                }`}
              >
                {pctChange >= 0 ? '+' : ''}
                {pctChange.toFixed(0)}%
              </span>
            </div>
          </div>

          <input
            type="range"
            min={Math.round(basePrice * 0.35)}
            max={Math.round(basePrice * 1.4)}
            step={loan.collateralSymbol === 'WBTC' ? 500 : 25}
            value={Math.round(metrics.collateralPrice)}
            onChange={(e) =>
              onSetPrice(loan.collateralSymbol, Number(e.target.value))
            }
            className="w-full h-1.5 cursor-pointer mb-3"
          />

          <div className="flex flex-wrap items-center gap-2">
            {[
              { label: '-20% Dip', mult: 0.8 },
              { label: '-35% Crash', mult: 0.65 },
              { label: '-50% Severe', mult: 0.5 },
              { label: '+15% Rally', mult: 1.15 },
            ].map((preset) => (
              <button
                key={preset.label}
                onClick={() =>
                  onSetPrice(
                    loan.collateralSymbol,
                    Math.round(basePrice * preset.mult)
                  )
                }
                className="px-2.5 py-1 rounded-lg text-xs font-medium bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 transition cursor-pointer"
              >
                {preset.label}
              </button>
            ))}
            <button
              onClick={() => onResetPrice(loan.collateralSymbol)}
              className="ml-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-zinc-400 hover:text-white transition cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" /> Reset
            </button>
          </div>
        </div>
      </div>

      {/* Latest Settlement Result Card */}
      {latestSettlement && (
        <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-white">
              Last Settlement Result
            </h3>
            <span
              className={`text-xs font-medium px-2.5 py-1 rounded-full ${
                latestSettlement.outcome === 'REBORROW' ||
                latestSettlement.outcome === 'EARLY_REPAY'
                  ? 'bg-emerald-500/12 text-emerald-300'
                  : latestSettlement.outcome === 'FALLBACK_FULL'
                    ? 'bg-amber-500/12 text-amber-300'
                    : 'bg-rose-500/12 text-rose-300'
              }`}
            >
              {latestSettlement.outcome === 'REBORROW'
                ? 'Full Re-Borrow · No Collateral Sold'
                : latestSettlement.outcome === 'EARLY_REPAY'
                  ? 'Early Self-Repayment'
                  : latestSettlement.outcome === 'FALLBACK_FULL'
                    ? 'Fallback Collateral Sale · 100% Repaid'
                    : 'Partial Recovery · Bad Debt'}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm font-mono">
            <div>
              <div className="text-xs font-sans text-zinc-500">Re-borrowed</div>
              <div className="text-white font-semibold mt-0.5">
                {formatUsd(latestSettlement.reborrowedAmount)}
              </div>
            </div>
            <div>
              <div className="text-xs font-sans text-zinc-500">
                Collateral Sold
              </div>
              <div className="text-white font-semibold mt-0.5">
                {latestSettlement.collateralSold.toFixed(3)}{' '}
                {loan.collateralSymbol}
              </div>
            </div>
            <div>
              <div className="text-xs font-sans text-zinc-500">
                Underwriters Paid
              </div>
              <div className="text-emerald-400 font-semibold mt-0.5">
                {formatUsd(latestSettlement.recoveredTotal)}
              </div>
            </div>
            <div>
              <div className="text-xs font-sans text-zinc-500">
                Interest Saved
              </div>
              <div className="text-zinc-200 font-semibold mt-0.5">
                {formatUsd(latestSettlement.interestSavedUsd)}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
