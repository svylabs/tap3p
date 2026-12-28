import React, { useState } from 'react';
import {
  CheckCircle2,
  XOctagon,
  Clock,
  ArrowUpRight,
  Inbox,
} from 'lucide-react';
import {
  CollateralSymbol,
  LoanPosition,
  ProtectionRecord,
} from '../types/tap3p';
import { PROTOCOLS } from '../data/defaults';
import {
  computeLoanMetrics,
  formatHf,
  formatPct,
  formatUsd,
} from '../engine/simulation';

interface IntentMarketViewProps {
  loans: LoanPosition[];
  protections: ProtectionRecord[];
  prices: Record<CollateralSymbol, number>;
  onFundFokIntent: (
    protectionId: string,
    underwriterName: string,
    amount: number
  ) => void;
  onKillFokIntent: (protectionId: string) => void;
  onSelectLoanInBorrower: (loanId: string) => void;
}

export const IntentMarketView: React.FC<IntentMarketViewProps> = ({
  loans,
  protections,
  prices,
  onFundFokIntent,
  onKillFokIntent,
  onSelectLoanInBorrower,
}) => {
  const [underwriterName, setUnderwriterName] = useState('Underwriter A');
  const [customAmounts, setCustomAmounts] = useState<Record<string, number>>(
    {}
  );

  const fokIntents = protections.filter((p) => p.model === 'fok');
  const openIntents = fokIntents.filter((p) => p.status === 'PENDING_FOK');
  const closedIntents = fokIntents.filter((p) => p.status !== 'PENDING_FOK');

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight">
            Fill-or-Kill Intent Book
          </h2>
          <p className="text-sm text-zinc-400 mt-1">
            Fund borrower protection intents pro-rata. 100% fill activates
            protection; unfilled intents refund at deadline.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-zinc-500">Underwriter</span>
          <input
            type="text"
            value={underwriterName}
            onChange={(e) => setUnderwriterName(e.target.value)}
            className="bg-[#12141a] border border-zinc-800 rounded-xl px-3 py-1.5 text-xs font-medium text-white focus:outline-none focus:border-indigo-500 w-36"
          />
        </div>
      </div>

      {openIntents.length === 0 ? (
        <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-12 text-center">
          <Inbox className="w-8 h-8 text-zinc-600 mx-auto mb-3" />
          <div className="text-sm font-medium text-zinc-200">
            No open Fill-or-Kill intents
          </div>
          <p className="text-xs text-zinc-500 mt-1 max-w-sm mx-auto">
            Publish a Fill-or-Kill protection request from the Protect Loan flow
            to underwrite it here.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {openIntents.map((intent) => {
            const loan = loans.find((l) => l.id === intent.loanId);
            if (!loan) return null;
            const protocol = PROTOCOLS[loan.protocolId];
            const activeLoanProtections = protections.filter(
              (p) => p.loanId === loan.id && p.status === 'ACTIVE'
            );
            const metrics = computeLoanMetrics(
              loan,
              prices,
              activeLoanProtections,
              intent.targetCoverage
            );
            const remaining = Math.max(
              0,
              intent.targetCoverage - intent.filledAmount
            );
            const fillPct =
              (intent.filledAmount / intent.targetCoverage) * 100;
            const amount =
              customAmounts[intent.id] ??
              Math.min(remaining, Math.round(intent.targetCoverage * 0.5));
            const clampedAmount = Math.min(remaining, Math.max(0, amount));
            const projectedFee = clampedAmount * intent.feeRate;

            return (
              <div
                key={intent.id}
                className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-6 space-y-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-zinc-400">
                      <span className="font-medium text-zinc-200">
                        {protocol.shortName}
                      </span>
                      <span>·</span>
                      <span className="font-mono">
                        {loan.collateralAmount.toFixed(1)}{' '}
                        {loan.collateralSymbol}
                      </span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1 text-amber-300">
                        <Clock className="w-3 h-3" />
                        {intent.fundingDeadlineHours}h deadline
                      </span>
                    </div>
                    <div className="text-xl font-mono font-semibold text-white mt-1 tabular-nums">
                      {formatUsd(intent.targetCoverage)}{' '}
                      <span className="text-sm font-sans font-normal text-zinc-400">
                        for {intent.durationDays}d
                      </span>
                    </div>
                  </div>

                  <div className="text-right font-mono">
                    <div className="text-base font-semibold text-emerald-400">
                      {formatPct(intent.feeRate, 2)} fee
                    </div>
                    <div className="text-xs text-zinc-500">
                      Protected HF {formatHf(metrics.protectedHf)}
                    </div>
                  </div>
                </div>

                {/* Progress */}
                <div>
                  <div className="flex justify-between text-xs font-mono text-zinc-400 mb-1.5">
                    <span>
                      {formatUsd(intent.filledAmount)} /{' '}
                      {formatUsd(intent.targetCoverage)} filled
                    </span>
                    <span className="text-white">{fillPct.toFixed(0)}%</span>
                  </div>
                  <div className="h-2 bg-zinc-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-500 transition-all"
                      style={{ width: `${fillPct}%` }}
                    />
                  </div>
                </div>

                {/* Funding Row */}
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <div className="flex-1 min-w-[180px]">
                    <input
                      type="number"
                      min={100}
                      max={remaining}
                      step={500}
                      value={clampedAmount}
                      onChange={(e) =>
                        setCustomAmounts((prev) => ({
                          ...prev,
                          [intent.id]: Number(e.target.value) || 0,
                        }))
                      }
                      className="w-full bg-zinc-900/80 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm font-mono text-white focus:outline-none focus:border-indigo-500"
                    />
                    <div className="flex justify-between text-[11px] font-mono text-zinc-500 mt-1 px-0.5">
                      <span>Remaining: {formatUsd(remaining)}</span>
                      <span className="text-emerald-400">
                        You earn {formatUsd(projectedFee)}
                      </span>
                    </div>
                  </div>

                  <button
                    disabled={clampedAmount <= 0}
                    onClick={() =>
                      onFundFokIntent(
                        intent.id,
                        underwriterName.trim() || 'Underwriter',
                        clampedAmount
                      )
                    }
                    className="py-2.5 px-5 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer"
                  >
                    Fund {formatUsd(clampedAmount)}
                  </button>

                  <button
                    onClick={() => onKillFokIntent(intent.id)}
                    className="py-2.5 px-3.5 rounded-xl text-xs font-medium text-rose-400 hover:bg-rose-500/10 border border-zinc-800 transition cursor-pointer"
                    title="Simulate deadline expiry and refund"
                  >
                    <XOctagon className="w-3.5 h-3.5 inline mr-1" />
                    Expire
                  </button>

                  <button
                    onClick={() => onSelectLoanInBorrower(loan.id)}
                    className="p-2.5 rounded-xl text-zinc-400 hover:text-white bg-zinc-900 border border-zinc-800 transition cursor-pointer"
                    title="View loan"
                  >
                    <ArrowUpRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {closedIntents.length > 0 && (
        <div className="pt-2 space-y-2">
          <h3 className="text-xs font-medium text-zinc-500 uppercase tracking-wider">
            Past Intents
          </h3>
          {closedIntents.map((intent) => (
            <div
              key={intent.id}
              className="bg-[#12141a] border border-zinc-800/70 rounded-xl px-4 py-3 flex items-center justify-between text-xs font-mono"
            >
              <div className="flex items-center gap-2.5">
                {intent.status === 'KILLED_REFUNDED' ? (
                  <XOctagon className="w-4 h-4 text-rose-400" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                )}
                <span className="text-white font-medium">
                  {formatUsd(intent.targetCoverage)} {intent.stablecoin}
                </span>
                <span className="text-zinc-500">
                  {intent.durationDays}d · {formatPct(intent.feeRate, 2)}
                </span>
              </div>
              <span className="text-zinc-400">{intent.status}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
