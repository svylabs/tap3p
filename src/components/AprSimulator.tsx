import React, { useMemo, useState } from 'react';
import {
  Zap,
  Target,
  Minus,
  Plus,
  ShieldCheck,
  TrendingUp,
  RotateCcw,
} from 'lucide-react';
import {
  FundingModel,
  ProtocolId,
  UnderwriterPoolConfig,
} from '../types/tap3p';
import { PROTOCOLS } from '../data/defaults';
import {
  FeeYieldSimulationInput,
  formatPct,
  formatUsd,
  simulateFeeAndYield,
  solveForTargetUnderwriterApr,
} from '../engine/simulation';

interface AprSimulatorProps {
  pools: UnderwriterPoolConfig[];
}

const MIN_DURATION_DAYS = 1;
const DEFAULT_DURATION_DAYS = 2;
const MAX_DURATION_DAYS = 14;
const DURATION_BENCHMARKS = [1, 2, 3, 5, 7, 10, 14];

function formatSignedUsd(value: number): string {
  if (Math.abs(value) < 0.005) return '$0';
  const sign = value < 0 ? '-' : '';
  return `${sign}${formatUsd(Math.abs(value))}`;
}

function formatSignedPct(value: number, digits = 2): string {
  const sign = value > 0 ? '+' : '';
  return `${sign}${(value * 100).toFixed(digits)}%`;
}

export const AprSimulator: React.FC<AprSimulatorProps> = ({ pools }) => {
  const defaultPool = pools[0];

  const [model, setModel] = useState<FundingModel>('instant');
  const [protocolId, setProtocolId] = useState<ProtocolId>('morpho');
  const [borrowApr, setBorrowApr] = useState<number>(PROTOCOLS.morpho.borrowApr);
  const [coverageUsd, setCoverageUsd] = useState<number>(30_000);
  const [durationDays, setDurationDays] = useState<number>(
    DEFAULT_DURATION_DAYS
  );
  const [initialLtv, setInitialLtv] = useState<number>(0.65);

  // Instant pool pricing parameters
  const [selectedPoolId, setSelectedPoolId] = useState<string>(
    defaultPool?.id ?? 'custom'
  );
  const [baseDailyFeeRate, setBaseDailyFeeRate] = useState<number>(
    defaultPool?.baseDailyFeeRate ?? 0.0005
  );
  const [timeFactor, setTimeFactor] = useState<number>(
    defaultPool?.timeFactor ?? 0.03
  );
  const [riskSpreadMultiplier, setRiskSpreadMultiplier] = useState<number>(
    defaultPool?.riskSpreadMultiplier ?? 0.0004
  );

  // FOK pricing parameter
  const [fokFeeRate, setFokFeeRate] = useState<number>(0.012);

  // Underwriter portfolio parameters
  const [underwriterCapitalUsd, setUnderwriterCapitalUsd] =
    useState<number>(100_000);
  const [utilizationRate, setUtilizationRate] = useState<number>(0.65);
  const [expectedAnnualBadDebtRate, setExpectedAnnualBadDebtRate] =
    useState<number>(0);
  const [baselineYieldApr, setBaselineYieldApr] = useState<number>(0.045);
  const [idleCapitalEarnsBaseline, setIdleCapitalEarnsBaseline] =
    useState<boolean>(true);
  const [targetUnderwriterApr, setTargetUnderwriterApr] =
    useState<number>(0.15);

  const protocol = PROTOCOLS[protocolId];

  const handleSelectProtocol = (pid: ProtocolId) => {
    setProtocolId(pid);
    setBorrowApr(PROTOCOLS[pid].borrowApr);
  };

  const handleSelectPoolPreset = (pool: UnderwriterPoolConfig) => {
    setSelectedPoolId(pool.id);
    setBaseDailyFeeRate(pool.baseDailyFeeRate);
    setTimeFactor(pool.timeFactor);
    setRiskSpreadMultiplier(pool.riskSpreadMultiplier);
  };

  const handleResetDefaults = () => {
    const p = pools[0];
    setModel('instant');
    setProtocolId('morpho');
    setBorrowApr(PROTOCOLS.morpho.borrowApr);
    setCoverageUsd(30_000);
    setDurationDays(DEFAULT_DURATION_DAYS);
    setInitialLtv(0.65);
    setSelectedPoolId(p?.id ?? 'custom');
    setBaseDailyFeeRate(p?.baseDailyFeeRate ?? 0.0005);
    setTimeFactor(p?.timeFactor ?? 0.03);
    setRiskSpreadMultiplier(p?.riskSpreadMultiplier ?? 0.0004);
    setFokFeeRate(0.012);
    setUnderwriterCapitalUsd(100_000);
    setUtilizationRate(0.65);
    setExpectedAnnualBadDebtRate(0);
    setBaselineYieldApr(0.045);
    setIdleCapitalEarnsBaseline(true);
    setTargetUnderwriterApr(0.15);
  };

  const simInput: FeeYieldSimulationInput = useMemo(
    () => ({
      model,
      coverageUsd,
      durationDays,
      borrowApr,
      liquidationPenalty: protocol.liquidationPenalty,
      initialLtv,
      baseDailyFeeRate,
      timeFactor,
      riskSpreadMultiplier,
      fokFeeRate,
      underwriterCapitalUsd,
      utilizationRate,
      expectedAnnualBadDebtRate,
      baselineYieldApr,
      idleCapitalEarnsBaseline,
    }),
    [
      model,
      coverageUsd,
      durationDays,
      borrowApr,
      protocol.liquidationPenalty,
      initialLtv,
      baseDailyFeeRate,
      timeFactor,
      riskSpreadMultiplier,
      fokFeeRate,
      underwriterCapitalUsd,
      utilizationRate,
      expectedAnnualBadDebtRate,
      baselineYieldApr,
      idleCapitalEarnsBaseline,
    ]
  );

  const result = useMemo(() => simulateFeeAndYield(simInput), [simInput]);
  const targetAnalysis = useMemo(
    () => solveForTargetUnderwriterApr(simInput, result, targetUnderwriterApr),
    [simInput, result, targetUnderwriterApr]
  );

  const handleTargetAprChange = (nextTargetApr: number) => {
    setTargetUnderwriterApr(nextTargetApr);
    const solved = solveForTargetUnderwriterApr(simInput, result, nextTargetApr);
    if (model === 'instant') {
      setSelectedPoolId('custom');
      setBaseDailyFeeRate(solved.requiredBaseDailyFeeRate);
    } else {
      setFokFeeRate(solved.requiredTotalFeeRate);
    }
  };

  const handleApplyTargetApr = () => {
    if (model === 'instant') {
      setSelectedPoolId('custom');
      setBaseDailyFeeRate(targetAnalysis.requiredBaseDailyFeeRate);
    } else {
      setFokFeeRate(targetAnalysis.requiredTotalFeeRate);
    }
  };

  // Duration curve data (2..14d) for left SVG chart
  const durationSeries = useMemo(() => {
    const daysList: number[] = [];
    for (let d = MIN_DURATION_DAYS; d <= MAX_DURATION_DAYS; d += 1) {
      daysList.push(d);
    }
    return daysList.map((d) => {
      const r = simulateFeeAndYield({ ...simInput, durationDays: d });
      const offsetRate =
        simInput.coverageUsd > 0 ? r.interestSavedUsd / simInput.coverageUsd : 0;
      return {
        day: d,
        grossRate: r.totalFeeRate,
        offsetRate,
        netRate: r.netBorrowerCostRate,
      };
    });
  }, [simInput]);

  // Utilization curve data (10%..95%) for right SVG chart
  const utilizationSeries = useMemo(() => {
    const points: { util: number; netApr: number }[] = [];
    for (let u = 10; u <= 95; u += 5) {
      const r = simulateFeeAndYield({
        ...simInput,
        utilizationRate: u / 100,
      });
      points.push({ util: u / 100, netApr: r.netPortfolioApr });
    }
    return points;
  }, [simInput]);

  // Benchmark duration schedule table
  const scheduleRows = useMemo(
    () =>
      DURATION_BENCHMARKS.map((d) =>
        simulateFeeAndYield({ ...simInput, durationDays: d })
      ),
    [simInput]
  );

  // SVG Chart 1 geometry (Borrower Fee vs Duration)
  const chartW = 440;
  const chartH = 190;
  const padL = 44;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const innerW = chartW - padL - padR;
  const innerH = chartH - padT - padB;

  const maxRateY = useMemo(() => {
    const peak = Math.max(
      0.01,
      ...durationSeries.map((pt) =>
        Math.max(pt.grossRate, pt.offsetRate, Math.abs(pt.netRate))
      )
    );
    return peak * 1.12;
  }, [durationSeries]);

  const minRateY = useMemo(() => {
    const low = Math.min(0, ...durationSeries.map((pt) => pt.netRate));
    return low < 0 ? low * 1.15 : 0;
  }, [durationSeries]);

  const mapDayX = (day: number) =>
    padL +
    ((day - MIN_DURATION_DAYS) / (MAX_DURATION_DAYS - MIN_DURATION_DAYS)) *
      innerW;
  const mapRateY = (rate: number) =>
    padT + innerH - ((rate - minRateY) / (maxRateY - minRateY)) * innerH;

  const grossPath = durationSeries
    .map(
      (pt, i) =>
        `${i === 0 ? 'M' : 'L'} ${mapDayX(pt.day).toFixed(1)} ${mapRateY(pt.grossRate).toFixed(1)}`
    )
    .join(' ');
  const offsetPath = durationSeries
    .map(
      (pt, i) =>
        `${i === 0 ? 'M' : 'L'} ${mapDayX(pt.day).toFixed(1)} ${mapRateY(pt.offsetRate).toFixed(1)}`
    )
    .join(' ');
  const netPath = durationSeries
    .map(
      (pt, i) =>
        `${i === 0 ? 'M' : 'L'} ${mapDayX(pt.day).toFixed(1)} ${mapRateY(pt.netRate).toFixed(1)}`
    )
    .join(' ');

  // SVG Chart 2 geometry (Underwriter Net Portfolio APR vs Utilization)
  const maxAprY = useMemo(() => {
    const peak = Math.max(
      0.05,
      baselineYieldApr * 1.3,
      targetUnderwriterApr * 1.15,
      ...utilizationSeries.map((pt) => pt.netApr)
    );
    return peak * 1.12;
  }, [utilizationSeries, baselineYieldApr, targetUnderwriterApr]);

  const minAprY = useMemo(() => {
    const low = Math.min(0, ...utilizationSeries.map((pt) => pt.netApr));
    return low < 0 ? low * 1.15 : 0;
  }, [utilizationSeries]);

  const mapUtilX = (u: number) => padL + ((u - 0.1) / 0.85) * innerW;
  const mapAprY = (apr: number) =>
    padT + innerH - ((apr - minAprY) / (maxAprY - minAprY)) * innerH;

  const uwAprPath = utilizationSeries
    .map(
      (pt, i) =>
        `${i === 0 ? 'M' : 'L'} ${mapUtilX(pt.util).toFixed(1)} ${mapAprY(pt.netApr).toFixed(1)}`
    )
    .join(' ');

  const currentUtilClamped = Math.min(0.95, Math.max(0.1, utilizationRate));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight">
            APR Simulator
          </h2>
          <p className="text-sm text-zinc-400 mt-1">
            Compare borrower protection costs and underwriter yields side by
            side across durations, curves, and pool utilization.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex gap-1 bg-[#12141a] border border-zinc-800 p-1 rounded-xl">
            <button
              onClick={() => setModel('instant')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                model === 'instant'
                  ? 'bg-zinc-800 text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Zap className="w-3.5 h-3.5 text-indigo-400" />
              Instant Pool
            </button>
            <button
              onClick={() => setModel('fok')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                model === 'fok'
                  ? 'bg-zinc-800 text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Target className="w-3.5 h-3.5 text-indigo-400" />
              Fill-or-Kill
            </button>
          </div>

          <button
            onClick={handleResetDefaults}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-white bg-[#12141a] border border-zinc-800 hover:border-zinc-700 transition cursor-pointer"
            title="Reset simulator inputs"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset
          </button>
        </div>
      </div>

      {/* Shared Protection & Pricing Controls */}
      <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-5 sm:p-6 space-y-5">
        {/* Protocol & Pool Preset Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-zinc-800/70">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-zinc-500 mr-1">Protocol:</span>
            {(Object.keys(PROTOCOLS) as ProtocolId[]).map((pid) => {
              const p = PROTOCOLS[pid];
              const active = pid === protocolId;
              return (
                <button
                  key={pid}
                  onClick={() => handleSelectProtocol(pid)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer ${
                    active
                      ? 'bg-zinc-800 text-white border border-zinc-700'
                      : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                  }`}
                >
                  {p.shortName}{' '}
                  <span className="font-mono text-[11px] text-zinc-500">
                    {formatPct(p.borrowApr, 1)}
                  </span>
                </button>
              );
            })}
          </div>

          {model === 'instant' && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-zinc-500 mr-1">Pool curve:</span>
              {pools.map((pool) => {
                const active = selectedPoolId === pool.id;
                return (
                  <button
                    key={pool.id}
                    onClick={() => handleSelectPoolPreset(pool)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer ${
                      active
                        ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40'
                        : 'bg-zinc-900/60 text-zinc-400 hover:text-zinc-200 border border-zinc-800'
                    }`}
                  >
                    {pool.name.replace(' Pool', '')}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Core Sliders */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-7 gap-y-5">
          {/* Coverage */}
          <div>
            <div className="flex items-baseline justify-between text-xs mb-2">
              <span className="text-zinc-400">
                Coverage ({protocol.stablecoin})
              </span>
              <span className="font-mono font-semibold text-white tabular-nums">
                {formatUsd(coverageUsd)}
              </span>
            </div>
            <input
              type="range"
              min={1_000}
              max={500_000}
              step={1_000}
              value={coverageUsd}
              onChange={(e) => setCoverageUsd(Number(e.target.value))}
              className="w-full h-1.5 cursor-pointer"
            />
            <div className="flex justify-between text-[11px] font-mono text-zinc-500 mt-1">
              <span>$1k</span>
              <span>$250k</span>
              <span>$500k</span>
            </div>
          </div>

          {/* Duration */}
          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <span className="text-zinc-400">Duration</span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() =>
                    setDurationDays((d) => Math.max(MIN_DURATION_DAYS, d - 1))
                  }
                  className="w-5 h-5 rounded bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 text-zinc-300 flex items-center justify-center cursor-pointer"
                  aria-label="Decrease duration"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <span className="font-mono font-semibold text-white tabular-nums min-w-[54px] text-center">
                  {durationDays} {durationDays === 1 ? 'day' : 'days'}
                </span>
                <button
                  onClick={() =>
                    setDurationDays((d) => Math.min(MAX_DURATION_DAYS, d + 1))
                  }
                  className="w-5 h-5 rounded bg-zinc-900 border border-zinc-800 hover:bg-zinc-800 text-zinc-300 flex items-center justify-center cursor-pointer"
                  aria-label="Increase duration"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>
            </div>
            <input
              type="range"
              min={MIN_DURATION_DAYS}
              max={MAX_DURATION_DAYS}
              step={1}
              value={durationDays}
              onChange={(e) => setDurationDays(Number(e.target.value))}
              className="w-full h-1.5 cursor-pointer"
            />
            <div className="flex justify-between text-[11px] font-mono text-zinc-500 mt-1">
              <span>1d</span>
              <span>5d</span>
              <span>10d</span>
              <span>14d</span>
            </div>
          </div>

          {/* Underlying Borrow APR */}
          <div>
            <div className="flex items-baseline justify-between text-xs mb-2">
              <span className="text-zinc-400">Underlying Borrow APR</span>
              <span className="font-mono font-semibold text-emerald-400 tabular-nums">
                {formatPct(borrowApr, 1)}
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={20}
              step={0.1}
              value={Number((borrowApr * 100).toFixed(1))}
              onChange={(e) => setBorrowApr(Number(e.target.value) / 100)}
              className="w-full h-1.5 cursor-pointer"
            />
            <div className="flex justify-between text-[11px] font-mono text-zinc-500 mt-1">
              <span>1%</span>
              <span>10%</span>
              <span>20%</span>
            </div>
          </div>

          {/* Pricing Model Specific Sliders */}
          {model === 'instant' ? (
            <>
              <div>
                <div className="flex items-baseline justify-between text-xs mb-2">
                  <span className="text-zinc-400">Base Daily Fee</span>
                  <span className="font-mono font-semibold text-white tabular-nums">
                    {formatPct(baseDailyFeeRate, 2)} / day
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(25, Math.ceil(baseDailyFeeRate * 10000))}
                  step={1}
                  value={Math.round(baseDailyFeeRate * 10000)}
                  onChange={(e) => {
                    setSelectedPoolId('custom');
                    setBaseDailyFeeRate(Number(e.target.value) / 10000);
                  }}
                  className="w-full h-1.5 cursor-pointer"
                />
                <div className="flex justify-between text-[11px] font-mono text-zinc-500 mt-1">
                  <span>0.01%</span>
                  <span>0.12%</span>
                  <span>0.25%</span>
                </div>
              </div>

              <div>
                <div className="flex items-baseline justify-between text-xs mb-2">
                  <span className="text-zinc-400">
                    Exponential Time Factor
                  </span>
                  <span className="font-mono font-semibold text-indigo-300 tabular-nums">
                    +{formatPct(timeFactor, 1)} / day
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={8}
                  step={0.5}
                  value={Number((timeFactor * 100).toFixed(1))}
                  onChange={(e) => {
                    setSelectedPoolId('custom');
                    setTimeFactor(Number(e.target.value) / 100);
                  }}
                  className="w-full h-1.5 cursor-pointer"
                />
                <div className="flex justify-between text-[11px] font-mono text-zinc-500 mt-1">
                  <span>0% (linear)</span>
                  <span>4%</span>
                  <span>8%</span>
                </div>
              </div>

              <div>
                <div className="flex items-baseline justify-between text-xs mb-2">
                  <span className="text-zinc-400">
                    Initial Loan LTV (Risk Spread)
                  </span>
                  <span className="font-mono font-semibold text-white tabular-nums">
                    {formatPct(initialLtv, 0)}
                  </span>
                </div>
                <input
                  type="range"
                  min={40}
                  max={85}
                  step={1}
                  value={Math.round(initialLtv * 100)}
                  onChange={(e) => setInitialLtv(Number(e.target.value) / 100)}
                  className="w-full h-1.5 cursor-pointer"
                />
                <div className="flex justify-between text-[11px] font-mono text-zinc-500 mt-1">
                  <span>40% (no spread)</span>
                  <span>65%</span>
                  <span>85%</span>
                </div>
              </div>
            </>
          ) : (
            <div className="sm:col-span-2 lg:col-span-3">
              <div className="flex items-baseline justify-between text-xs mb-2">
                <span className="text-zinc-400">
                  FOK Upfront Period Fee Rate (for {durationDays}d)
                </span>
                <span className="font-mono font-semibold text-indigo-300 tabular-nums">
                  {formatPct(fokFeeRate, 2)} ({formatUsd(result.grossFeeUsd)}) ·{' '}
                  {formatPct(result.impliedDeployedApr, 1)} APR
                </span>
              </div>
              <input
                type="range"
                min={0.1}
                max={Math.max(6, Math.ceil(fokFeeRate * 100))}
                step={0.05}
                value={Number((fokFeeRate * 100).toFixed(2))}
                onChange={(e) => setFokFeeRate(Number(e.target.value) / 100)}
                className="w-full h-1.5 cursor-pointer"
              />
              <div className="flex justify-between text-[11px] font-mono text-zinc-500 mt-1">
                <span>0.10%</span>
                <span>3.00%</span>
                <span>6.00%</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* SIDE BY SIDE: BORROWER vs UNDERWRITER */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* LEFT: BORROWER */}
        <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-6 flex flex-col justify-between space-y-6">
          <div className="space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center">
                  <ShieldCheck className="w-4 h-4 text-indigo-400" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-white">
                    Borrower
                  </h3>
                  <p className="text-xs text-zinc-500">
                    Protection fee paid &amp; net borrowing cost
                  </p>
                </div>
              </div>
              <span className="px-2.5 py-1 rounded-full text-[11px] font-mono bg-zinc-900 border border-zinc-800 text-zinc-300">
                {formatUsd(coverageUsd, true)} · {durationDays}d
              </span>
            </div>

            {/* Hero APR & Fee Tiles */}
            <div className="grid grid-cols-2 gap-3">
              <div className="p-4 rounded-xl bg-zinc-900/70 border border-zinc-800/80">
                <div className="text-xs text-zinc-400">Gross Fee APR</div>
                <div className="text-2xl font-semibold font-mono text-white mt-1 tabular-nums">
                  {formatPct(result.impliedDeployedApr, 1)}
                </div>
                <div className="text-xs font-mono text-zinc-400 mt-1 tabular-nums">
                  {formatUsd(result.grossFeeUsd)} ({formatPct(result.totalFeeRate, 2)})
                </div>
              </div>

              <div className="p-4 rounded-xl bg-zinc-900/70 border border-indigo-500/30">
                <div className="text-xs text-zinc-400">Net Cost APR</div>
                <div
                  className={`text-2xl font-semibold font-mono mt-1 tabular-nums ${
                    result.netBorrowerEffectiveApr <= 0
                      ? 'text-emerald-400'
                      : result.netBorrowerEffectiveApr <= 0.15
                        ? 'text-indigo-300'
                        : 'text-amber-300'
                  }`}
                >
                  {formatSignedPct(result.netBorrowerEffectiveApr, 1)}
                </div>
                <div className="text-xs font-mono text-zinc-400 mt-1 tabular-nums">
                  {formatSignedUsd(result.netBorrowerCostUsd)} net over{' '}
                  {durationDays}d
                </div>
              </div>
            </div>

            {/* Detailed Fee Breakdown */}
            <div className="rounded-xl bg-zinc-900/40 border border-zinc-800/70 p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between text-zinc-300">
                <span>
                  {model === 'instant'
                    ? `Base fee (${formatPct(baseDailyFeeRate, 2)}/d × ${durationDays}d)`
                    : 'FOK upfront protection fee'}
                </span>
                <span className="font-mono tabular-nums text-white">
                  {formatUsd(result.baseLinearFeeUsd)}
                </span>
              </div>

              {model === 'instant' && (
                <>
                  <div className="flex items-center justify-between text-zinc-400">
                    <span>
                      LTV risk spread (LTV {formatPct(initialLtv, 0)} vs 50%)
                    </span>
                    <span className="font-mono tabular-nums text-zinc-200">
                      +{formatUsd(result.ltvSpreadFeeUsd)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-zinc-400">
                    <span>
                      Exponential time factor (+{formatPct(timeFactor, 1)}/d)
                    </span>
                    <span className="font-mono tabular-nums text-indigo-300">
                      +{formatUsd(result.exponentialTimeFeeUsd)}
                    </span>
                  </div>
                </>
              )}

              <div className="flex items-center justify-between pt-2 border-t border-zinc-800/70 text-zinc-200 font-medium">
                <span>Total upfront fee paid</span>
                <span className="font-mono tabular-nums">
                  {formatUsd(result.grossFeeUsd)} (
                  {formatPct(result.effectiveDailyRate, 3)}/d)
                </span>
              </div>

              <div className="flex items-center justify-between text-emerald-400">
                <span>
                  Underlying {protocol.shortName} interest saved (
                  {formatPct(borrowApr, 1)} APR)
                </span>
                <span className="font-mono tabular-nums">
                  -{formatUsd(result.interestSavedUsd)}
                </span>
              </div>

              <div className="flex items-center justify-between pt-2.5 border-t border-zinc-800 text-sm font-semibold">
                <span className="text-white">Net borrower cost</span>
                <span
                  className={`font-mono tabular-nums ${
                    result.netBorrowerCostUsd <= 0
                      ? 'text-emerald-400'
                      : 'text-white'
                  }`}
                >
                  {formatSignedUsd(result.netBorrowerCostUsd)} (
                  {formatSignedPct(result.netBorrowerCostRate, 2)})
                </span>
              </div>
            </div>
          </div>

          {/* Liquidation Penalty Benchmark Footer */}
          <div className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800/70 text-xs space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">
                {protocol.shortName} liquidation penalty on{' '}
                {formatUsd(coverageUsd, true)} ({formatPct(protocol.liquidationPenalty, 1)})
              </span>
              <span className="font-mono font-medium text-rose-300 tabular-nums">
                {formatUsd(result.estimatedLiqPenaltyAvoidedUsd)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-zinc-500">
                Protection fee vs. liquidation penalty
              </span>
              <span className="font-mono text-zinc-200 tabular-nums">
                {result.feeToLiqPenaltyRatio.toFixed(2)}x penalty cost
              </span>
            </div>
          </div>
        </div>

        {/* RIGHT: UNDERWRITER */}
        <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-6 flex flex-col justify-between space-y-6">
          <div className="space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
                  <TrendingUp className="w-4 h-4 text-emerald-400" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-white">
                    Underwriter
                  </h3>
                  <p className="text-xs text-zinc-500">
                    Fee revenue &amp; annualized LP yield
                  </p>
                </div>
              </div>
              <span className="px-2.5 py-1 rounded-full text-[11px] font-mono bg-zinc-900 border border-zinc-800 text-emerald-300">
                {formatUsd(underwriterCapitalUsd, true)} capital
              </span>
            </div>

            {/* Hero APR & Earnings Tiles */}
            <div className="grid grid-cols-2 gap-3">
              <div className="p-4 rounded-xl bg-zinc-900/70 border border-zinc-800/80">
                <div className="text-xs text-zinc-400">
                  Deal APR{' '}
                  <span className="text-zinc-500">(100% util)</span>
                </div>
                <div className="text-2xl font-semibold font-mono text-white mt-1 tabular-nums">
                  {formatPct(result.singleDealAnnualizedApr, 1)}
                </div>
                <div className="text-xs font-mono text-zinc-400 mt-1 tabular-nums">
                  {formatUsd(result.singleDealFeeUsd)} / deal ·{' '}
                  {result.cyclesPerYear.toFixed(1)}×/yr
                </div>
                <div className="text-[11px] text-zinc-500 mt-1">
                  Gross return on lent capital only
                </div>
              </div>

              <div className="p-4 rounded-xl bg-zinc-900/70 border border-emerald-500/30">
                <div className="text-xs text-zinc-400">Net Portfolio APR</div>
                <div
                  className={`text-2xl font-semibold font-mono mt-1 tabular-nums ${
                    result.netPortfolioApr >= baselineYieldApr
                      ? 'text-emerald-400'
                      : 'text-amber-300'
                  }`}
                >
                  {formatPct(result.netPortfolioApr, 2)}
                </div>
                <div className="text-xs font-mono text-zinc-400 mt-1 tabular-nums">
                  {formatSignedPct(result.spreadOverBaselineApr, 2)} vs{' '}
                  {formatPct(baselineYieldApr, 1)} base
                </div>
                <div className="text-[11px] text-zinc-500 mt-1">
                  Blended across {formatPct(utilizationRate, 0)} lent + idle
                </div>
              </div>
            </div>

            {/* Inline Underwriter Portfolio Sliders */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-3.5 p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/70">
              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-zinc-400">Underwriter Capital</span>
                  <span className="font-mono text-white tabular-nums">
                    {formatUsd(underwriterCapitalUsd, true)}
                  </span>
                </div>
                <input
                  type="range"
                  min={10_000}
                  max={1_000_000}
                  step={10_000}
                  value={underwriterCapitalUsd}
                  onChange={(e) =>
                    setUnderwriterCapitalUsd(Number(e.target.value))
                  }
                  className="w-full h-1.5 cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-zinc-400">Avg Utilization</span>
                  <span className="font-mono text-white tabular-nums">
                    {formatPct(utilizationRate, 0)}
                  </span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={95}
                  step={5}
                  value={Math.round(utilizationRate * 100)}
                  onChange={(e) =>
                    setUtilizationRate(Number(e.target.value) / 100)
                  }
                  className="w-full h-1.5 cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-zinc-400">Expected Bad Debt / yr</span>
                  <span className="font-mono text-rose-300 tabular-nums">
                    {formatPct(expectedAnnualBadDebtRate, 1)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={5}
                  step={0.1}
                  value={Number((expectedAnnualBadDebtRate * 100).toFixed(1))}
                  onChange={(e) =>
                    setExpectedAnnualBadDebtRate(Number(e.target.value) / 100)
                  }
                  className="w-full h-1.5 cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-zinc-400">Baseline Yield (sUSDS)</span>
                  <span className="font-mono text-zinc-200 tabular-nums">
                    {formatPct(baselineYieldApr, 1)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={10}
                  step={0.5}
                  value={Number((baselineYieldApr * 100).toFixed(1))}
                  onChange={(e) =>
                    setBaselineYieldApr(Number(e.target.value) / 100)
                  }
                  className="w-full h-1.5 cursor-pointer"
                />
              </div>

              <label className="sm:col-span-2 flex items-center gap-2 text-xs text-zinc-400 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={idleCapitalEarnsBaseline}
                  onChange={(e) =>
                    setIdleCapitalEarnsBaseline(e.target.checked)
                  }
                  className="rounded accent-indigo-500 cursor-pointer"
                />
                <span>
                  Idle capital ({formatUsd(result.idleCapitalUsd, true)}) earns{' '}
                  {formatPct(baselineYieldApr, 1)} baseline yield
                </span>
              </label>

              {/* Target Underwriter APR */}
              <div className="sm:col-span-2 pt-3 mt-1 border-t border-zinc-800/70 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-zinc-300 font-medium">
                    Target Underwriter APR
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-amber-300 tabular-nums">
                      {formatPct(targetUnderwriterApr, 1)}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-mono ${
                        targetAnalysis.meetsTarget
                          ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                          : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                      }`}
                    >
                      {targetAnalysis.meetsTarget
                        ? `Met (${formatSignedPct(targetAnalysis.gapApr, 1)})`
                        : `${formatSignedPct(targetAnalysis.gapApr, 1)} gap`}
                    </span>
                  </div>
                </div>
                <input
                  type="range"
                  min={5}
                  max={40}
                  step={0.5}
                  value={Number((targetUnderwriterApr * 100).toFixed(1))}
                  onChange={(e) =>
                    handleTargetAprChange(Number(e.target.value) / 100)
                  }
                  className="w-full h-1.5 cursor-pointer"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                  <div className="font-mono">
                    Needs{' '}
                    <span className="text-zinc-200">
                      {formatUsd(targetAnalysis.requiredGrossFeeUsd)}
                    </span>{' '}
                    ({formatPct(targetAnalysis.requiredTotalFeeRate, 2)}) fee
                    {targetAnalysis.requiredUtilization !== null
                      ? ` · or ${formatPct(targetAnalysis.requiredUtilization, 0)} util`
                      : ' · util >100%'}
                  </div>
                  <button
                    onClick={handleApplyTargetApr}
                    className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-medium transition cursor-pointer"
                  >
                    Match target APR
                  </button>
                </div>
              </div>
            </div>

            {/* Annualized Earnings Breakdown */}
            <div className="rounded-xl bg-zinc-900/40 border border-zinc-800/70 p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between text-zinc-300">
                <span>
                  Annual fee revenue ({formatUsd(result.deployedCapitalUsd, true)}{' '}
                  deployed)
                </span>
                <span className="font-mono tabular-nums text-emerald-400">
                  +{formatUsd(result.annualGrossFeeRevenueUsd)}
                </span>
              </div>
              {idleCapitalEarnsBaseline && (
                <div className="flex items-center justify-between text-zinc-400">
                  <span>
                    Idle capital yield ({formatUsd(result.idleCapitalUsd, true)})
                  </span>
                  <span className="font-mono tabular-nums text-zinc-200">
                    +{formatUsd(result.annualIdleYieldUsd)}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between text-zinc-400">
                <span>Expected tail loss / bad debt</span>
                <span className="font-mono tabular-nums text-rose-300">
                  -{formatUsd(result.annualExpectedLossUsd)}
                </span>
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-zinc-800 text-sm font-semibold">
                <span className="text-white">Net annual earnings</span>
                <span
                  className={`font-mono tabular-nums ${
                    result.annualNetEarningsUsd >= 0
                      ? 'text-emerald-400'
                      : 'text-rose-400'
                  }`}
                >
                  {formatSignedUsd(result.annualNetEarningsUsd)} / yr
                </span>
              </div>
            </div>
          </div>

          {/* Projected Cumulative Earnings Strip */}
          <div className="grid grid-cols-4 gap-2 p-3.5 rounded-xl bg-zinc-900/60 border border-zinc-800/70 text-center font-mono">
            {[
              { label: '30d', val: result.earnings30dUsd },
              { label: '90d', val: result.earnings90dUsd },
              { label: '180d', val: result.earnings180dUsd },
              { label: '1 yr', val: result.earnings365dUsd },
            ].map((item) => (
              <div key={item.label}>
                <div className="text-[11px] font-sans text-zinc-500">
                  {item.label}
                </div>
                <div className="text-xs font-semibold text-white mt-0.5 tabular-nums">
                  {formatSignedUsd(item.val)}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* SIDE BY SIDE CHARTS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Chart 1: Borrower Fee vs Duration */}
        <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h4 className="text-sm font-semibold text-white">
                Borrower Fee vs. Duration
              </h4>
              <p className="text-xs text-zinc-500">
                Period fee rate (%) compared to borrow interest offset
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] font-mono">
              <span className="inline-flex items-center gap-1 text-indigo-300">
                <span className="w-2.5 h-0.5 bg-indigo-400 inline-block" />
                Gross
              </span>
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <span className="w-2.5 h-0.5 bg-emerald-400 inline-block" />
                Offset
              </span>
              <span className="inline-flex items-center gap-1 text-amber-300">
                <span className="w-2.5 h-0.5 bg-amber-300 inline-block" />
                Net
              </span>
            </div>
          </div>

          <svg
            viewBox={`0 0 ${chartW} ${chartH}`}
            className="w-full h-auto overflow-visible"
            role="img"
            aria-label="Borrower fee rate versus duration chart"
          >
            {/* Horizontal grid lines */}
            {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
              const val = minRateY + frac * (maxRateY - minRateY);
              const y = mapRateY(val);
              return (
                <g key={frac}>
                  <line
                    x1={padL}
                    x2={chartW - padR}
                    y1={y}
                    y2={y}
                    stroke="#27272a"
                    strokeWidth={1}
                  />
                  <text
                    x={padL - 6}
                    y={y + 3}
                    textAnchor="end"
                    fill="#71717a"
                    fontSize={10}
                    className="font-mono"
                  >
                    {(val * 100).toFixed(1)}%
                  </text>
                </g>
              );
            })}

            {/* X-axis labels */}
            {[1, 3, 7, 10, 14].map((d) => (
              <text
                key={d}
                x={mapDayX(d)}
                y={chartH - 6}
                textAnchor="middle"
                fill="#71717a"
                fontSize={10}
                className="font-mono"
              >
                {d}d
              </text>
            ))}

            {/* Selected day vertical marker */}
            <line
              x1={mapDayX(durationDays)}
              x2={mapDayX(durationDays)}
              y1={padT}
              y2={padT + innerH}
              stroke="#52525b"
              strokeDasharray="3 3"
              strokeWidth={1}
            />

            {/* Curves */}
            <path
              d={offsetPath}
              fill="none"
              stroke="#34d399"
              strokeWidth={1.75}
              strokeDasharray="4 3"
            />
            <path
              d={netPath}
              fill="none"
              stroke="#fcd34d"
              strokeWidth={2}
            />
            <path
              d={grossPath}
              fill="none"
              stroke="#818cf8"
              strokeWidth={2.25}
            />

            {/* Active dots */}
            <circle
              cx={mapDayX(durationDays)}
              cy={mapRateY(result.totalFeeRate)}
              r={4}
              fill="#818cf8"
              stroke="#12141a"
              strokeWidth={1.5}
            />
            <circle
              cx={mapDayX(durationDays)}
              cy={mapRateY(result.netBorrowerCostRate)}
              r={3.5}
              fill="#fcd34d"
              stroke="#12141a"
              strokeWidth={1.5}
            />
          </svg>
        </div>

        {/* Chart 2: Underwriter Net Portfolio APR vs Utilization */}
        <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h4 className="text-sm font-semibold text-white">
                Underwriter Net APR vs. Utilization
              </h4>
              <p className="text-xs text-zinc-500">
                Portfolio APR across 10%–95% utilization vs. baseline yield
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] font-mono">
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <span className="w-2.5 h-0.5 bg-emerald-400 inline-block" />
                Net APR
              </span>
              <span className="inline-flex items-center gap-1 text-amber-300">
                <span className="w-2.5 h-0.5 bg-amber-300 inline-block" />
                Target
              </span>
              <span className="inline-flex items-center gap-1 text-zinc-400">
                <span className="w-2.5 h-0.5 bg-zinc-500 inline-block" />
                Baseline
              </span>
            </div>
          </div>

          <svg
            viewBox={`0 0 ${chartW} ${chartH}`}
            className="w-full h-auto overflow-visible"
            role="img"
            aria-label="Underwriter net APR versus utilization chart"
          >
            {/* Horizontal grid lines */}
            {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
              const val = minAprY + frac * (maxAprY - minAprY);
              const y = mapAprY(val);
              return (
                <g key={frac}>
                  <line
                    x1={padL}
                    x2={chartW - padR}
                    y1={y}
                    y2={y}
                    stroke="#27272a"
                    strokeWidth={1}
                  />
                  <text
                    x={padL - 6}
                    y={y + 3}
                    textAnchor="end"
                    fill="#71717a"
                    fontSize={10}
                    className="font-mono"
                  >
                    {(val * 100).toFixed(0)}%
                  </text>
                </g>
              );
            })}

            {/* X-axis labels */}
            {[0.1, 0.3, 0.5, 0.7, 0.95].map((u) => (
              <text
                key={u}
                x={mapUtilX(u)}
                y={chartH - 6}
                textAnchor="middle"
                fill="#71717a"
                fontSize={10}
                className="font-mono"
              >
                {Math.round(u * 100)}%
              </text>
            ))}

            {/* Baseline yield reference line */}
            <line
              x1={padL}
              x2={chartW - padR}
              y1={mapAprY(baselineYieldApr)}
              y2={mapAprY(baselineYieldApr)}
              stroke="#71717a"
              strokeDasharray="4 3"
              strokeWidth={1.5}
            />

            {/* Target Underwriter APR reference line */}
            <line
              x1={padL}
              x2={chartW - padR}
              y1={mapAprY(targetUnderwriterApr)}
              y2={mapAprY(targetUnderwriterApr)}
              stroke="#fcd34d"
              strokeDasharray="4 3"
              strokeWidth={1.5}
            />

            {/* Selected utilization vertical marker */}
            <line
              x1={mapUtilX(currentUtilClamped)}
              x2={mapUtilX(currentUtilClamped)}
              y1={padT}
              y2={padT + innerH}
              stroke="#52525b"
              strokeDasharray="3 3"
              strokeWidth={1}
            />

            {/* Underwriter Net APR Curve */}
            <path
              d={uwAprPath}
              fill="none"
              stroke="#34d399"
              strokeWidth={2.25}
            />

            {/* Active dot */}
            <circle
              cx={mapUtilX(currentUtilClamped)}
              cy={mapAprY(result.netPortfolioApr)}
              r={4.5}
              fill="#34d399"
              stroke="#12141a"
              strokeWidth={1.5}
            />
          </svg>
        </div>
      </div>

      {/* Duration Comparison Schedule */}
      <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-800/70 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-white">
              Duration Schedule
            </h4>
            <p className="text-xs text-zinc-500">
              Click any row to inspect that duration above.
            </p>
          </div>
          <span className="text-xs font-mono text-zinc-500">
            Coverage {formatUsd(coverageUsd, true)} · Capital{' '}
            {formatUsd(underwriterCapitalUsd, true)} @{' '}
            {formatPct(utilizationRate, 0)} util
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs font-mono">
            <thead>
              <tr className="border-b border-zinc-800/80 text-zinc-500 font-sans">
                <th className="text-left font-medium px-4 py-3">Duration</th>
                <th className="text-right font-medium px-3 py-3 text-indigo-300/80">
                  Gross Fee
                </th>
                <th className="text-right font-medium px-3 py-3 text-indigo-300/80">
                  Interest Offset
                </th>
                <th className="text-right font-medium px-3 py-3 text-indigo-300/80">
                  Net Cost
                </th>
                <th className="text-right font-medium px-3 py-3 text-indigo-300/80">
                  Net Cost APR
                </th>
                <th className="text-right font-medium px-3 py-3 text-emerald-400/80 border-l border-zinc-800/70">
                  Deal APR (100% util)
                </th>
                <th className="text-right font-medium px-3 py-3 text-emerald-400/80">
                  Net Pool APR
                </th>
                <th className="text-right font-medium px-4 py-3 text-emerald-400/80">
                  Annual Earnings
                </th>
              </tr>
            </thead>
            <tbody>
              {scheduleRows.map((row) => {
                const isSelected = row.durationDays === durationDays;
                return (
                  <tr
                    key={row.durationDays}
                    onClick={() => setDurationDays(row.durationDays)}
                    className={`border-b border-zinc-800/50 last:border-b-0 transition cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-500/12 text-white'
                        : 'hover:bg-zinc-900/60 text-zinc-300'
                    }`}
                  >
                    <td className="px-4 py-3 font-semibold text-white">
                      {row.durationDays}d
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      {formatUsd(row.grossFeeUsd)}{' '}
                      <span className="text-zinc-500">
                        ({formatPct(row.totalFeeRate, 2)})
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-emerald-400">
                      -{formatUsd(row.interestSavedUsd)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      {formatSignedUsd(row.netBorrowerCostUsd)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-indigo-300">
                      {formatSignedPct(row.netBorrowerEffectiveApr, 1)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums border-l border-zinc-800/70">
                      {formatPct(row.impliedDeployedApr, 1)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-emerald-400 font-semibold">
                      {formatPct(row.netPortfolioApr, 2)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-white">
                      {formatSignedUsd(row.annualNetEarningsUsd)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
