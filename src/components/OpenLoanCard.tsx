import React, { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { CollateralSymbol, ProtocolId } from '../types/tap3p';
import { COLLATERALS, PROTOCOLS } from '../data/defaults';
import { formatHf, formatPct, formatUsd } from '../engine/simulation';

interface OpenLoanCardProps {
  prices: Record<CollateralSymbol, number>;
  onOpenLoan: (params: {
    protocolId: ProtocolId;
    collateralSymbol: CollateralSymbol;
    collateralAmount: number;
    borrowAmount: number;
  }) => void;
}

export const OpenLoanCard: React.FC<OpenLoanCardProps> = ({
  prices,
  onOpenLoan,
}) => {
  const [protocolId, setProtocolId] = useState<ProtocolId>('morpho');
  const [collateralSymbol, setCollateralSymbol] =
    useState<CollateralSymbol>('WETH');
  const [collateralAmount, setCollateralAmount] = useState<number>(30);
  const [ltvPct, setLtvPct] = useState<number>(68);

  const protocol = PROTOCOLS[protocolId];
  const price = prices[collateralSymbol];
  const collateralUsd = collateralAmount * price;
  const maxLtvPct = Math.floor(protocol.maxBorrowLtv * 100);
  const effectiveLtvPct = Math.min(ltvPct, maxLtvPct);
  const borrowAmount = Math.round((collateralUsd * effectiveLtvPct) / 100);
  const hf =
    borrowAmount > 0 ? (collateralUsd * protocol.lltv) / borrowAmount : Infinity;
  const liqPrice =
    collateralAmount > 0
      ? borrowAmount / (collateralAmount * protocol.lltv)
      : 0;

  const handleCollateralChange = (sym: CollateralSymbol) => {
    setCollateralSymbol(sym);
    if (sym === 'WBTC') setCollateralAmount(1.2);
    else if (sym === 'wstETH') setCollateralAmount(25);
    else setCollateralAmount(30);
  };

  return (
    <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-6 sm:p-8">
      <div className="mb-7">
        <h2 className="text-xl font-semibold text-white tracking-tight">
          Open a Borrowing Position
        </h2>
        <p className="text-sm text-zinc-400 mt-1">
          Choose any lending protocol and set your collateral and loan size.
        </p>
      </div>

      {/* Protocol */}
      <div className="mb-6">
        <label className="block text-xs font-medium text-zinc-400 mb-2.5">
          Lending Protocol
        </label>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {(Object.keys(PROTOCOLS) as ProtocolId[]).map((pid) => {
            const p = PROTOCOLS[pid];
            const active = pid === protocolId;
            return (
              <button
                key={pid}
                onClick={() => setProtocolId(pid)}
                className={`py-2.5 px-3 rounded-xl text-sm font-medium border transition cursor-pointer ${
                  active
                    ? 'bg-zinc-800 border-indigo-500 text-white'
                    : 'bg-zinc-900/50 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                }`}
              >
                <div>{p.shortName}</div>
                <div className="text-[11px] font-mono text-zinc-500 mt-0.5">
                  {p.stablecoin} · {formatPct(p.lltv, 0)} LLTV
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Collateral */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
        <div>
          <label className="block text-xs font-medium text-zinc-400 mb-2">
            Collateral Asset
          </label>
          <div className="flex gap-2">
            {(Object.keys(COLLATERALS) as CollateralSymbol[]).map((sym) => {
              const active = sym === collateralSymbol;
              return (
                <button
                  key={sym}
                  onClick={() => handleCollateralChange(sym)}
                  className={`flex-1 py-2.5 rounded-xl text-sm font-medium border transition cursor-pointer ${
                    active
                      ? 'bg-zinc-800 border-indigo-500 text-white'
                      : 'bg-zinc-900/50 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {sym}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <label className="text-xs font-medium text-zinc-400">
              Deposit Amount ({collateralSymbol})
            </label>
            <span className="text-xs font-mono text-zinc-400 tabular-nums">
              {formatUsd(collateralUsd)}
            </span>
          </div>
          <input
            type="number"
            min={0.1}
            step={collateralSymbol === 'WBTC' ? 0.1 : 1}
            value={collateralAmount}
            onChange={(e) =>
              setCollateralAmount(Math.max(0.1, Number(e.target.value) || 0))
            }
            className="w-full bg-zinc-900/80 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm font-mono text-white focus:outline-none focus:border-indigo-500"
          />
        </div>
      </div>

      {/* Borrow Slider */}
      <div className="mb-7">
        <div className="flex items-baseline justify-between mb-2.5">
          <label className="text-xs font-medium text-zinc-400">
            Borrow ({protocol.stablecoin})
          </label>
          <div className="flex items-baseline gap-2.5 font-mono">
            <span className="text-lg font-semibold text-white tabular-nums">
              {formatUsd(borrowAmount)}
            </span>
            <span className="text-xs text-indigo-400 tabular-nums">
              {effectiveLtvPct}% LTV
            </span>
          </div>
        </div>
        <input
          type="range"
          min={25}
          max={maxLtvPct}
          value={effectiveLtvPct}
          onChange={(e) => setLtvPct(Number(e.target.value))}
          className="w-full h-1.5 cursor-pointer"
        />
        <div className="flex justify-between text-xs text-zinc-500 mt-1.5">
          <span>Safe (25%)</span>
          <span>Max ({maxLtvPct}%)</span>
        </div>
      </div>

      {/* Clean Summary Strip */}
      <div className="flex items-center justify-between py-4 px-4 rounded-xl bg-zinc-900/60 border border-zinc-800/70 mb-6 text-sm">
        <div>
          <div className="text-xs text-zinc-500">Health Factor</div>
          <div
            className={`font-mono font-semibold mt-0.5 tabular-nums ${
              hf < 1.25
                ? 'text-rose-400'
                : hf < 1.5
                  ? 'text-amber-300'
                  : 'text-emerald-400'
            }`}
          >
            {formatHf(hf)}
          </div>
        </div>
        <div className="text-center">
          <div className="text-xs text-zinc-500">Liquidation Price</div>
          <div className="font-mono font-semibold text-white mt-0.5 tabular-nums">
            {formatUsd(liqPrice)}
          </div>
        </div>
        <div className="text-right">
          <div className="text-xs text-zinc-500">Borrow APR</div>
          <div className="font-mono font-semibold text-zinc-200 mt-0.5 tabular-nums">
            {formatPct(protocol.borrowApr, 1)}
          </div>
        </div>
      </div>

      <button
        onClick={() =>
          onOpenLoan({
            protocolId,
            collateralSymbol,
            collateralAmount,
            borrowAmount,
          })
        }
        className="w-full inline-flex items-center justify-center gap-2 py-3 px-5 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer"
      >
        Open Loan & Continue to Protection
        <ArrowRight className="w-4 h-4" />
      </button>
    </div>
  );
};
