import React, { useState } from 'react';
import {
  Zap,
  Target,
  CheckCircle2,
  XCircle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Sliders,
  Minus,
  Plus,
} from 'lucide-react';
import {
  CollateralSymbol,
  FundingModel,
  LoanPosition,
  ProtectionRecord,
  UnderwriterPoolConfig,
} from '../types/tap3p';
import { PROTOCOLS } from '../data/defaults';
import {
  computeLoanMetrics,
  evaluatePoolEligibility,
  formatHf,
  formatPct,
  formatUsd,
} from '../engine/simulation';

interface AddProtectionPanelProps {
  loan: LoanPosition;
  existingProtections: ProtectionRecord[];
  prices: Record<CollateralSymbol, number>;
  pools: UnderwriterPoolConfig[];
  onCreateFokIntent: (params: {
    loanId: string;
    coverage: number;
    durationDays: number;
    feeRate: number;
    fundingDeadlineHours: number;
  }) => void;
  onActivateInstant: (params: {
    loanId: string;
    poolId: string;
    coverage: number;
    durationDays: number;
    feeRate: number;
  }) => void;
  onJumpToPools: () => void;
}

export const AddProtectionPanel: React.FC<AddProtectionPanelProps> = ({
  loan,
  existingProtections,
  prices,
  pools,
  onCreateFokIntent,
  onActivateInstant,
  onJumpToPools,
}) => {
  const protocol = PROTOCOLS[loan.protocolId];
  const [model, setModel] = useState<FundingModel>('instant');
  const [coveragePct, setCoveragePct] = useState<number>(50);
  const [durationDays, setDurationDays] = useState<number>(14);
  const [fokFeePct, setFokFeePct] = useState<number>(1.2);
  const [fundingDeadlineHours, setFundingDeadlineHours] = useState<number>(6);
  const [selectedPoolId, setSelectedPoolId] = useState<string>(
    pools[0]?.id ?? 'pool-core'
  );
  const [showChecks, setShowChecks] = useState<boolean>(false);

  const activeProtections = existingProtections.filter(
    (p) => p.status === 'ACTIVE'
  );
  const currentMetrics = computeLoanMetrics(loan, prices, activeProtections, 0);
  const remainingDebt = currentMetrics.remainingUnprotectedDebt;

  const coverage = Math.min(
    remainingDebt,
    Math.max(500, Math.round((remainingDebt * coveragePct) / 100))
  );
  const metrics = computeLoanMetrics(
    loan,
    prices,
    activeProtections,
    coverage
  );
  const selectedPool = pools.find((p) => p.id === selectedPoolId) ?? pools[0];
  const poolQuote = selectedPool
    ? evaluatePoolEligibility(
        selectedPool,
        loan,
        coverage,
        durationDays,
        prices,
        activeProtections
      )
    : null;

  const failedChecks = poolQuote?.checks.filter((c) => !c.passed) ?? [];
  const fokFeeRate = fokFeePct / 100;
  const fokFeeUsd = coverage * fokFeeRate;
  const activeFeeUsd =
    model === 'instant' && poolQuote ? poolQuote.feeUsd : fokFeeUsd;
  const interestSavedUsd = coverage * protocol.borrowApr * (durationDays / 365);

  return (
    <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-6 sm:p-8">
      {/* Header + Loan Context */}
      <div className="flex flex-wrap items-start justify-between gap-3 mb-7">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight">
            {activeProtections.length > 0
              ? 'Add Another Protection Layer'
              : 'Add Liquidation Protection'}
          </h2>
          <p className="text-sm text-zinc-400 mt-1">
            {activeProtections.length > 0
              ? `Stack additional coverage on top of your ${formatUsd(currentMetrics.existingActiveCoverage)} active protection.`
              : `Temporarily reduce your ${protocol.shortName} debt to lower your liquidation price.`}
          </p>
        </div>
        <div className="text-right text-xs font-mono text-zinc-400 bg-zinc-900/70 border border-zinc-800 rounded-xl px-3 py-2">
          <div className="text-zinc-200 font-semibold">
            {loan.collateralAmount.toFixed(1)} {loan.collateralSymbol} ·{' '}
            {formatUsd(remainingDebt)} unprotected
          </div>
          <div className="mt-0.5">
            Current Liq: {formatUsd(currentMetrics.protectedLiqPrice)}
          </div>
        </div>
      </div>

      {/* Funding Model Segmented Switch */}
      <div className="grid grid-cols-2 gap-2 p-1 bg-zinc-900/80 border border-zinc-800 rounded-xl mb-7">
        <button
          onClick={() => setModel('instant')}
          className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-sm font-medium transition cursor-pointer ${
            model === 'instant'
              ? 'bg-zinc-800 text-white shadow-sm'
              : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Zap className="w-4 h-4 text-indigo-400" />
          Instant (Pool)
        </button>
        <button
          onClick={() => setModel('fok')}
          className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-sm font-medium transition cursor-pointer ${
            model === 'fok'
              ? 'bg-zinc-800 text-white shadow-sm'
              : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Target className="w-4 h-4 text-indigo-400" />
          Fill-or-Kill (Intent)
        </button>
      </div>

      {/* Coverage Slider */}
      <div className="mb-6">
        <div className="flex items-baseline justify-between mb-2">
          <label className="text-xs font-medium text-zinc-400">
            Stablecoin Coverage ({protocol.stablecoin})
          </label>
          <div className="flex items-baseline gap-2 font-mono">
            <span className="text-lg font-semibold text-white tabular-nums">
              {formatUsd(coverage)}
            </span>
            <span className="text-xs text-zinc-400">
              ({coveragePct}% of remaining debt)
            </span>
          </div>
        </div>
        <input
          type="range"
          min={15}
          max={90}
          step={5}
          value={coveragePct}
          onChange={(e) => setCoveragePct(Number(e.target.value))}
          className="w-full h-1.5 cursor-pointer"
        />
      </div>

      {/* Duration — Incremented in Days */}
      <div className="mb-6">
        <div className="flex items-center justify-between mb-2">
          <label className="text-xs font-medium text-zinc-400">
            Protection Duration (Days)
          </label>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setDurationDays((d) => Math.max(1, d - 1))}
              className="w-7 h-7 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 text-zinc-300 flex items-center justify-center transition cursor-pointer"
              aria-label="Decrease duration by 1 day"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono text-sm font-semibold text-white min-w-[68px] text-center tabular-nums">
              {durationDays} {durationDays === 1 ? 'day' : 'days'}
            </span>
            <button
              onClick={() => setDurationDays((d) => Math.min(90, d + 1))}
              className="w-7 h-7 rounded-lg bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 text-zinc-300 flex items-center justify-center transition cursor-pointer"
              aria-label="Increase duration by 1 day"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <input
          type="range"
          min={1}
          max={90}
          step={1}
          value={durationDays}
          onChange={(e) => setDurationDays(Number(e.target.value))}
          className="w-full h-1.5 cursor-pointer"
        />
        <div className="flex justify-between text-[11px] font-mono text-zinc-500 mt-1">
          <span>1d</span>
          <span>30d</span>
          <span>60d</span>
          <span>90d</span>
        </div>
      </div>

      {/* Model Specific Block */}
      {model === 'instant' ? (
        <div className="mb-6 space-y-3">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-zinc-400">
              Underwriter Pool
            </label>
            <button
              onClick={onJumpToPools}
              className="inline-flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300 cursor-pointer"
            >
              <Sliders className="w-3.5 h-3.5" />
              Configure pools
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {pools.map((p) => {
              const active = p.id === selectedPool?.id;
              const avail = Math.max(
                0,
                p.totalLiquidity * p.maxUtilization - p.deployedLiquidity
              );
              return (
                <button
                  key={p.id}
                  onClick={() => setSelectedPoolId(p.id)}
                  className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                    active
                      ? 'bg-zinc-800/90 border-indigo-500 text-white'
                      : 'bg-zinc-900/40 border-zinc-800 text-zinc-400 hover:border-zinc-700'
                  }`}
                >
                  <div className="text-sm font-medium">{p.name}</div>
                  <div className="text-xs font-mono text-zinc-400 mt-1">
                    {formatPct(p.baseDailyFeeRate, 2)}/d · +
                    {formatPct(p.timeFactor, 1)}/d exp · {formatUsd(avail, true)}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Clean Single-Line Eligibility Status + Exponential Fee Breakdown */}
          {poolQuote && (
            <div
              className={`rounded-xl border px-4 py-3 text-xs ${
                poolQuote.eligible
                  ? 'bg-emerald-500/8 border-emerald-500/25 text-emerald-300'
                  : 'bg-rose-500/8 border-rose-500/25 text-rose-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-medium">
                  {poolQuote.eligible ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>
                        Eligible · {formatPct(poolQuote.feeRate, 2)} total (
                        {formatUsd(poolQuote.feeUsd)}) · avg{' '}
                        {formatPct(poolQuote.effectiveDailyRate, 3)}/day
                      </span>
                    </>
                  ) : (
                    <>
                      <XCircle className="w-4 h-4 shrink-0" />
                      <span>
                        Blocked by {failedChecks.length} pool rule
                        {failedChecks.length > 1 ? 's' : ''}:{' '}
                        {failedChecks[0]?.label} ({failedChecks[0]?.detail})
                      </span>
                    </>
                  )}
                </div>
                <button
                  onClick={() => setShowChecks((v) => !v)}
                  className="inline-flex items-center gap-1 text-zinc-400 hover:text-white shrink-0 cursor-pointer"
                >
                  Details
                  {showChecks ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>

              {showChecks && (
                <div className="mt-3 pt-3 border-t border-zinc-800/80 space-y-2 text-zinc-300">
                  <div className="flex items-center justify-between font-mono text-[11px] pb-2 border-b border-zinc-800/60">
                    <span className="text-zinc-400">
                      Base ({durationDays}d) + Exponential Time Premium
                    </span>
                    <span>
                      {formatPct(poolQuote.baseFeeRate, 2)} +{' '}
                      <span className="text-indigo-300">
                        {formatPct(poolQuote.exponentialTimeFeeRate, 2)}
                      </span>
                    </span>
                  </div>
                  {poolQuote.checks.map((c) => (
                    <div
                      key={c.label}
                      className="flex items-center justify-between font-mono text-[11px]"
                    >
                      <span className="flex items-center gap-1.5">
                        {c.passed ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-rose-400" />
                        )}
                        {c.label}
                      </span>
                      <span className="text-zinc-400">{c.detail}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="mb-6 p-4 rounded-xl bg-zinc-900/60 border border-zinc-800 space-y-4">
          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <span className="text-zinc-400">Your Offered Fee (%)</span>
              <span className="font-mono text-white font-medium">
                {fokFeePct.toFixed(2)}% ({formatUsd(fokFeeUsd)})
              </span>
            </div>
            <input
              type="range"
              min={0.2}
              max={5}
              step={0.1}
              value={fokFeePct}
              onChange={(e) => setFokFeePct(Number(e.target.value))}
              className="w-full h-1.5 cursor-pointer"
            />
          </div>

          <div className="flex items-center justify-between">
            <span className="text-xs text-zinc-400">
              Fill-or-Kill Deadline (100% fill or refund)
            </span>
            <div className="flex gap-1.5">
              {[1, 6, 24].map((h) => (
                <button
                  key={h}
                  onClick={() => setFundingDeadlineHours(h)}
                  className={`px-3 py-1 rounded-lg text-xs font-mono border cursor-pointer ${
                    fundingDeadlineHours === h
                      ? 'bg-zinc-800 border-indigo-500 text-white'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                  }`}
                >
                  {h}h
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Clean Outcome Summary */}
      <div className="flex flex-wrap items-center justify-between gap-4 py-4 px-4 rounded-xl bg-zinc-900/60 border border-zinc-800/70 mb-6 text-sm">
        <div>
          <div className="text-xs text-zinc-500">Liquidation Price</div>
          <div className="flex items-center gap-1.5 font-mono font-semibold mt-0.5 tabular-nums">
            <span className="text-zinc-500 line-through">
              {formatUsd(metrics.unprotectedLiqPrice)}
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-zinc-500" />
            <span className="text-emerald-400">
              {formatUsd(metrics.protectedLiqPrice)}
            </span>
          </div>
        </div>

        <div>
          <div className="text-xs text-zinc-500">Health Factor</div>
          <div className="flex items-center gap-1.5 font-mono font-semibold mt-0.5 tabular-nums">
            <span className="text-zinc-400">
              {formatHf(metrics.unprotectedHf)}
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-zinc-500" />
            <span className="text-emerald-400">
              {formatHf(metrics.protectedHf)}
            </span>
          </div>
        </div>

        <div className="text-right">
          <div className="text-xs text-zinc-500">Net Cost (after APR offset)</div>
          <div className="font-mono font-semibold text-white mt-0.5 tabular-nums">
            {formatUsd(Math.max(0, activeFeeUsd - interestSavedUsd))}
          </div>
        </div>
      </div>

      {/* Primary Action */}
      {model === 'instant' ? (
        <button
          disabled={!poolQuote?.eligible}
          onClick={() => {
            if (!selectedPool || !poolQuote?.eligible) return;
            onActivateInstant({
              loanId: loan.id,
              poolId: selectedPool.id,
              coverage,
              durationDays,
              feeRate: poolQuote.feeRate,
            });
          }}
          className={`w-full py-3 px-5 rounded-xl text-sm font-semibold transition ${
            poolQuote?.eligible
              ? 'bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer'
              : 'bg-zinc-800 text-zinc-500 cursor-not-allowed'
          }`}
        >
          {poolQuote?.eligible
            ? `Activate Instant Protection · ${formatUsd(coverage)}`
            : 'Ineligible for Selected Pool'}
        </button>
      ) : (
        <button
          onClick={() =>
            onCreateFokIntent({
              loanId: loan.id,
              coverage,
              durationDays,
              feeRate: fokFeeRate,
              fundingDeadlineHours,
            })
          }
          className="w-full py-3 px-5 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer"
        >
          Publish Fill-or-Kill Intent · {formatUsd(coverage)}
        </button>
      )}
    </div>
  );
};
