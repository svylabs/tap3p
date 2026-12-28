import React, { useState } from 'react';
import { Plus, Minus } from 'lucide-react';
import {
  CollateralSymbol,
  ProtocolId,
  UnderwriterPoolConfig,
} from '../types/tap3p';
import { COLLATERALS, PROTOCOLS } from '../data/defaults';
import {
  computePoolCurveFeeRate,
  formatPct,
  formatUsd,
} from '../engine/simulation';

interface UnderwriterPoolViewProps {
  pools: UnderwriterPoolConfig[];
  onUpdatePool: (
    poolId: string,
    patch: Partial<UnderwriterPoolConfig>
  ) => void;
  onAdjustLiquidity: (poolId: string, delta: number) => void;
}

export const UnderwriterPoolView: React.FC<UnderwriterPoolViewProps> = ({
  pools,
  onUpdatePool,
  onAdjustLiquidity,
}) => {
  const [activePoolId, setActivePoolId] = useState<string>(
    pools[0]?.id ?? 'pool-core'
  );
  const pool = pools.find((p) => p.id === activePoolId) ?? pools[0];
  if (!pool) return null;

  const util =
    pool.totalLiquidity > 0 ? pool.deployedLiquidity / pool.totalLiquidity : 0;
  const avail = Math.max(
    0,
    pool.totalLiquidity * pool.maxUtilization - pool.deployedLiquidity
  );

  const toggleProtocol = (pid: ProtocolId) => {
    const exists = pool.allowedProtocols.includes(pid);
    const next = exists
      ? pool.allowedProtocols.filter((p) => p !== pid)
      : [...pool.allowedProtocols, pid];
    if (next.length === 0) return;
    onUpdatePool(pool.id, { allowedProtocols: next });
  };

  const toggleCollateral = (sym: CollateralSymbol) => {
    const exists = pool.allowedCollaterals.includes(sym);
    const next = exists
      ? pool.allowedCollaterals.filter((c) => c !== sym)
      : [...pool.allowedCollaterals, sym];
    if (next.length === 0) return;
    onUpdatePool(pool.id, { allowedCollaterals: next });
  };

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight">
            Underwriter Pools
          </h2>
          <p className="text-sm text-zinc-400 mt-1">
            Configure liquidity and risk rules for Instant Protection funding.
          </p>
        </div>

        {/* Clean Pool Selector */}
        <div className="flex gap-1.5 bg-[#12141a] border border-zinc-800 p-1 rounded-xl">
          {pools.map((p) => (
            <button
              key={p.id}
              onClick={() => setActivePoolId(p.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                p.id === pool.id
                  ? 'bg-zinc-800 text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {p.name}
            </button>
          ))}
        </div>
      </div>

      {/* Focused Single Pool Card */}
      <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-6 sm:p-8 space-y-7">
        {/* Header & Liquidity */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="text-lg font-semibold text-white">{pool.name}</h3>
            <p className="text-sm text-zinc-400 mt-0.5 max-w-md">
              {pool.description}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => onAdjustLiquidity(pool.id, 50_000)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-mono font-medium bg-zinc-800 hover:bg-zinc-700 text-emerald-300 transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> $50k
            </button>
            <button
              onClick={() => onAdjustLiquidity(pool.id, -50_000)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-mono font-medium bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-zinc-800 transition cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" /> $50k
            </button>
          </div>
        </div>

        {/* Clean Metrics Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-4 px-5 rounded-xl bg-zinc-900/60 border border-zinc-800/70 font-mono">
          <div>
            <div className="text-xs font-sans text-zinc-500">Total TVL</div>
            <div className="text-base font-semibold text-white mt-0.5 tabular-nums">
              {formatUsd(pool.totalLiquidity, true)}
            </div>
          </div>
          <div>
            <div className="text-xs font-sans text-zinc-500">Available</div>
            <div className="text-base font-semibold text-emerald-400 mt-0.5 tabular-nums">
              {formatUsd(avail, true)}
            </div>
          </div>
          <div>
            <div className="text-xs font-sans text-zinc-500">Utilization</div>
            <div className="text-base font-semibold text-zinc-200 mt-0.5 tabular-nums">
              {formatPct(util, 0)}
            </div>
          </div>
          <div>
            <div className="text-xs font-sans text-zinc-500">Earned Fees</div>
            <div className="text-base font-semibold text-indigo-400 mt-0.5 tabular-nums">
              {formatUsd(pool.earnedFees)}
            </div>
          </div>
        </div>

        {/* Parameters Grid — Spacious & Readable */}
        <div className="space-y-6">
          {/* Pricing Curve Controls + Live Preview */}
          <div className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/70 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
              <div>
                <div className="flex justify-between text-xs mb-2">
                  <span className="text-zinc-400">Base Fee / Day</span>
                  <span className="font-mono font-medium text-white">
                    {formatPct(pool.baseDailyFeeRate, 2)} / day
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={25}
                  step={1}
                  value={Math.round(pool.baseDailyFeeRate * 10000)}
                  onChange={(e) =>
                    onUpdatePool(pool.id, {
                      baseDailyFeeRate: Number(e.target.value) / 10000,
                    })
                  }
                  className="w-full h-1.5 cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-2">
                  <span className="text-zinc-400">
                    Daily Time Factor (Exponential)
                  </span>
                  <span className="font-mono font-medium text-indigo-300">
                    +{formatPct(pool.timeFactor, 1)} / day
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={8}
                  step={0.5}
                  value={Number((pool.timeFactor * 100).toFixed(1))}
                  onChange={(e) =>
                    onUpdatePool(pool.id, {
                      timeFactor: Number(e.target.value) / 100,
                    })
                  }
                  className="w-full h-1.5 cursor-pointer"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-zinc-800/70 text-xs font-mono text-zinc-400">
              <span>Fee Curve Preview:</span>
              <div className="flex flex-wrap gap-3 text-zinc-200">
                {[1, 7, 14, 30].map((d) => (
                  <span key={d}>
                    <span className="text-zinc-500">{d}d:</span>{' '}
                    {formatPct(
                      computePoolCurveFeeRate(
                        pool.baseDailyFeeRate,
                        pool.timeFactor,
                        d
                      ),
                      2
                    )}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-6">
            <div>
              <div className="flex justify-between text-xs mb-2">
                <span className="text-zinc-400">Max Initial LTV</span>
                <span className="font-mono font-medium text-white">
                  {formatPct(pool.maxInitialLtv, 0)}
                </span>
              </div>
              <input
                type="range"
                min={50}
                max={85}
                step={1}
                value={Math.round(pool.maxInitialLtv * 100)}
                onChange={(e) =>
                  onUpdatePool(pool.id, {
                    maxInitialLtv: Number(e.target.value) / 100,
                  })
                }
                className="w-full h-1.5 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-2">
                <span className="text-zinc-400">
                  Min Protected Health Factor
                </span>
                <span className="font-mono font-medium text-white">
                  {pool.minProtectedHf.toFixed(2)}x
                </span>
              </div>
              <input
                type="range"
                min={1.15}
                max={2.5}
                step={0.05}
                value={pool.minProtectedHf}
                onChange={(e) =>
                  onUpdatePool(pool.id, {
                    minProtectedHf: Number(e.target.value),
                  })
                }
                className="w-full h-1.5 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-2">
                <span className="text-zinc-400">Max Coverage per Loan</span>
                <span className="font-mono font-medium text-white">
                  {formatUsd(pool.maxCoveragePerLoan, true)}
                </span>
              </div>
              <input
                type="range"
                min={20_000}
                max={300_000}
                step={10_000}
                value={pool.maxCoveragePerLoan}
                onChange={(e) =>
                  onUpdatePool(pool.id, {
                    maxCoveragePerLoan: Number(e.target.value),
                  })
                }
                className="w-full h-1.5 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-2">
                <span className="text-zinc-400">Max Protection Duration</span>
                <span className="font-mono font-medium text-white">
                  {pool.maxDurationDays} days
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={90}
                step={1}
                value={pool.maxDurationDays}
                onChange={(e) =>
                  onUpdatePool(pool.id, {
                    maxDurationDays: Number(e.target.value),
                  })
                }
                className="w-full h-1.5 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-2">
                <span className="text-zinc-400">Max Utilization Cap</span>
                <span className="font-mono font-medium text-white">
                  {formatPct(pool.maxUtilization, 0)}
                </span>
              </div>
              <input
                type="range"
                min={40}
                max={98}
                step={2}
                value={Math.round(pool.maxUtilization * 100)}
                onChange={(e) =>
                  onUpdatePool(pool.id, {
                    maxUtilization: Number(e.target.value) / 100,
                  })
                }
                className="w-full h-1.5 cursor-pointer"
              />
            </div>
          </div>
        </div>

        {/* Eligible Markets */}
        <div className="pt-5 border-t border-zinc-800/80 grid grid-cols-1 sm:grid-cols-2 gap-6">
          <div>
            <div className="text-xs font-medium text-zinc-400 mb-2.5">
              Supported Protocols
            </div>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(PROTOCOLS) as ProtocolId[]).map((pid) => {
                const active = pool.allowedProtocols.includes(pid);
                return (
                  <button
                    key={pid}
                    onClick={() => toggleProtocol(pid)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${
                      active
                        ? 'bg-zinc-800 border-indigo-500 text-white'
                        : 'bg-zinc-900/40 border-zinc-800 text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    {PROTOCOLS[pid].shortName}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="text-xs font-medium text-zinc-400 mb-2.5">
              Supported Collaterals
            </div>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(COLLATERALS) as CollateralSymbol[]).map((sym) => {
                const active = pool.allowedCollaterals.includes(sym);
                return (
                  <button
                    key={sym}
                    onClick={() => toggleCollateral(sym)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-mono font-medium border transition cursor-pointer ${
                      active
                        ? 'bg-zinc-800 border-indigo-500 text-white'
                        : 'bg-zinc-900/40 border-zinc-800 text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    {sym}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
