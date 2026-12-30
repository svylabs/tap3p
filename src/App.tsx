import { useEffect, useState } from 'react';
import { History, X, Plus } from 'lucide-react';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import {
  ActivityEvent,
  CollateralSymbol,
  LoanPosition,
  ProtocolId,
  ProtectionRecord,
  UnderwriterPoolConfig,
} from './types/tap3p';
import { INITIAL_POOLS, INITIAL_PRICES, PROTOCOLS } from './data/defaults';
import { formatUsd, simulateSettlement } from './engine/simulation';
import { OpenLoanCard } from './components/OpenLoanCard';
import { AddProtectionPanel } from './components/AddProtectionPanel';
import { ActiveLoanWorkspace } from './components/ActiveLoanWorkspace';
import { IntentMarketView } from './components/IntentMarketView';
import { UnderwriterPoolView } from './components/UnderwriterPoolView';
import { OnChainWorkspace } from './components/OnChainWorkspace';
import { LandingPage } from './components/LandingPage';
import { Tap3pLogo } from './components/Tap3pLogo';
import { WhitepaperView } from './components/WhitepaperView';
import { AprSimulator } from './components/AprSimulator';

const SHOW_LIVE_ONCHAIN = false;

type View = 'landing' | 'app' | 'whitepaper';
type Tab = 'onchain' | 'borrower' | 'apr' | 'intents' | 'pools';
type FlowStep = 1 | 2 | 3;

const DEFAULT_APP_TAB: Tab = SHOW_LIVE_ONCHAIN ? 'onchain' : 'borrower';

function parseRoute(pathname: string): { view: View; tab: Tab } {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/whitepaper') {
    return { view: 'whitepaper', tab: DEFAULT_APP_TAB };
  }
  if (clean === '/app' || clean.startsWith('/app/')) {
    const sub = clean.slice('/app'.length).replace(/^\/+/, '');
    if (sub === 'apr') return { view: 'app', tab: 'apr' };
    if (sub === 'intents') return { view: 'app', tab: 'intents' };
    if (sub === 'pools') return { view: 'app', tab: 'pools' };
    if (sub === 'onchain' && SHOW_LIVE_ONCHAIN) {
      return { view: 'app', tab: 'onchain' };
    }
    return { view: 'app', tab: 'borrower' };
  }
  return { view: 'landing', tab: DEFAULT_APP_TAB };
}

function buildRoutePath(view: View, tab: Tab): string {
  if (view === 'landing') return '/';
  if (view === 'whitepaper') return '/whitepaper';
  if (tab === 'apr') return '/app/apr';
  if (tab === 'intents') return '/app/intents';
  if (tab === 'pools') return '/app/pools';
  if (tab === 'onchain' && SHOW_LIVE_ONCHAIN) return '/app/onchain';
  return '/app';
}

export function App() {
  const initialRoute = parseRoute(window.location.pathname);
  const [view, setView] = useState<View>(initialRoute.view);
  const [activeTab, setActiveTab] = useState<Tab>(initialRoute.tab);

  const navigate = (nextView: View, nextTab?: Tab) => {
    const resolvedTab = nextTab ?? activeTab;
    setView(nextView);
    if (nextTab) setActiveTab(nextTab);
    const nextPath = buildRoutePath(nextView, resolvedTab);
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
  };

  useEffect(() => {
    const onPopState = () => {
      const next = parseRoute(window.location.pathname);
      setView(next.view);
      setActiveTab(next.tab);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  const [step, setStep] = useState<FlowStep>(1);
  const [currentDay, setCurrentDay] = useState<number>(0);
  const [prices, setPrices] =
    useState<Record<CollateralSymbol, number>>(INITIAL_PRICES);
  const [loans, setLoans] = useState<LoanPosition[]>([]);
  const [selectedLoanId, setSelectedLoanId] = useState<string | null>(null);
  const [protections, setProtections] = useState<ProtectionRecord[]>([]);
  const [pools, setPools] = useState<UnderwriterPoolConfig[]>(INITIAL_POOLS);
  const [showActivity, setShowActivity] = useState<boolean>(false);
  const [events, setEvents] = useState<ActivityEvent[]>([]);

  const logEvent = (
    type: ActivityEvent['type'],
    title: string,
    detail: string,
    tone: ActivityEvent['tone'] = 'neutral',
    dayOverride?: number
  ) => {
    setEvents((prev) => [
      {
        id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        day: dayOverride ?? currentDay,
        type,
        title,
        detail,
        tone,
      },
      ...prev.slice(0, 49),
    ]);
  };

  const selectedLoan =
    loans.find((l) => l.id === selectedLoanId) ?? loans[0] ?? null;
  const selectedLoanProtections = selectedLoan
    ? protections.filter((p) => p.loanId === selectedLoan.id)
    : [];

  const pendingFokCount = protections.filter(
    (p) => p.status === 'PENDING_FOK'
  ).length;

  // --- Handlers ---

  const handleOpenLoan = (params: {
    protocolId: ProtocolId;
    collateralSymbol: CollateralSymbol;
    collateralAmount: number;
    borrowAmount: number;
  }) => {
    const id = `loan-${params.protocolId}-${Date.now().toString().slice(-4)}`;
    const newLoan: LoanPosition = {
      id,
      protocolId: params.protocolId,
      collateralSymbol: params.collateralSymbol,
      collateralAmount: params.collateralAmount,
      initialDebt: params.borrowAmount,
      currentDebt: params.borrowAmount,
      createdAtDay: currentDay,
      encumbered: false,
      status: 'OPEN',
      protectionIds: [],
      settlementHistory: [],
    };
    setLoans((prev) => [newLoan, ...prev]);
    setSelectedLoanId(id);
    setStep(2);
    logEvent(
      'LOAN_OPENED',
      `Opened ${PROTOCOLS[params.protocolId].shortName} Position`,
      `${params.collateralAmount} ${params.collateralSymbol} · ${formatUsd(params.borrowAmount)} borrowed.`,
      'indigo'
    );
  };

  const hasOpenOrActiveProtection = (loanId: string) =>
    protections.some(
      (p) =>
        p.loanId === loanId &&
        (p.status === 'ACTIVE' || p.status === 'PENDING_FOK')
    );

  const handleCreateFokIntent = (params: {
    loanId: string;
    coverage: number;
    durationDays: number;
    feeRate: number;
    fundingDeadlineHours: number;
  }) => {
    const loan = loans.find((l) => l.id === params.loanId);
    if (!loan || hasOpenOrActiveProtection(loan.id)) return;
    const protocol = PROTOCOLS[loan.protocolId];
    const protId = `fok-${Date.now().toString().slice(-5)}`;
    const newProt: ProtectionRecord = {
      id: protId,
      loanId: loan.id,
      model: 'fok',
      stablecoin: protocol.stablecoin,
      targetCoverage: params.coverage,
      filledAmount: 0,
      durationDays: params.durationDays,
      feeRate: params.feeRate,
      totalFee: params.coverage * params.feeRate,
      createdAtDay: currentDay,
      fundingDeadlineHours: params.fundingDeadlineHours,
      activatedAtDay: null,
      expiresAtDay: null,
      status: 'PENDING_FOK',
      fills: [],
    };
    setProtections((prev) => [newProt, ...prev]);
    setLoans((prev) =>
      prev.map((l) =>
        l.id === loan.id
          ? { ...l, protectionIds: [protId, ...l.protectionIds] }
          : l
      )
    );
    setStep(3);
    logEvent(
      'FOK_CREATED',
      'Fill-or-Kill Intent Published',
      `${formatUsd(params.coverage)} ${protocol.stablecoin} for ${params.durationDays}d (${(params.feeRate * 100).toFixed(2)}% fee).`,
      'warning'
    );
  };

  const handleFundFokIntent = (
    protectionId: string,
    underwriterName: string,
    amount: number
  ) => {
    const target = protections.find((p) => p.id === protectionId);
    if (!target || target.status !== 'PENDING_FOK') return;
    const remaining = target.targetCoverage - target.filledAmount;
    const applied = Math.min(remaining, amount);
    if (applied <= 0) return;

    const newFilled = target.filledAmount + applied;
    const fullyFilled = newFilled >= target.targetCoverage - 0.01;
    const feeShare = applied * target.feeRate;

    const fillEntry = {
      id: `fill-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      underwriterName,
      amount: applied,
      filledAtDay: currentDay,
      feeShare,
    };

    setProtections((prev) =>
      prev.map((p) => {
        if (p.id !== protectionId) return p;
        return {
          ...p,
          filledAmount: fullyFilled ? p.targetCoverage : newFilled,
          fills: [...p.fills, fillEntry],
          status: fullyFilled ? 'ACTIVE' : 'PENDING_FOK',
          activatedAtDay: fullyFilled ? currentDay : null,
          expiresAtDay: fullyFilled ? currentDay + p.durationDays : null,
        };
      })
    );

    if (fullyFilled) {
      setLoans((prev) =>
        prev.map((l) =>
          l.id === target.loanId
            ? {
                ...l,
                encumbered: true,
                status: 'PROTECTED',
                currentDebt: Math.max(0, l.currentDebt - target.targetCoverage),
              }
            : l
        )
      );
      logEvent(
        'FOK_ACTIVATED',
        'Fill-or-Kill Intent Activated',
        `${formatUsd(target.targetCoverage)} funded & repaid on underlying protocol.`,
        'success'
      );
    } else {
      logEvent(
        'FOK_FILL',
        'Partial FOK Fill',
        `${underwriterName} committed ${formatUsd(applied)}.`,
        'indigo'
      );
    }
  };

  const handleKillFokIntent = (protectionId: string) => {
    const target = protections.find((p) => p.id === protectionId);
    if (!target || target.status !== 'PENDING_FOK') return;

    setProtections((prev) =>
      prev.map((p) =>
        p.id === protectionId ? { ...p, status: 'KILLED_REFUNDED' } : p
      )
    );
    logEvent(
      'FOK_KILLED',
      'Fill-or-Kill Intent Expired & Refunded',
      `Unfilled intent killed; all partial deposits returned.`,
      'danger'
    );
  };

  const handleActivateInstant = (params: {
    loanId: string;
    poolId: string;
    coverage: number;
    durationDays: number;
    feeRate: number;
  }) => {
    const loan = loans.find((l) => l.id === params.loanId);
    const pool = pools.find((p) => p.id === params.poolId);
    if (!loan || !pool || hasOpenOrActiveProtection(loan.id)) return;

    const protocol = PROTOCOLS[loan.protocolId];
    const protId = `inst-${Date.now().toString().slice(-5)}`;
    const totalFee = params.coverage * params.feeRate;

    const newProt: ProtectionRecord = {
      id: protId,
      loanId: loan.id,
      model: 'instant',
      stablecoin: protocol.stablecoin,
      targetCoverage: params.coverage,
      filledAmount: params.coverage,
      durationDays: params.durationDays,
      feeRate: params.feeRate,
      totalFee,
      createdAtDay: currentDay,
      fundingDeadlineHours: 0,
      activatedAtDay: currentDay,
      expiresAtDay: currentDay + params.durationDays,
      status: 'ACTIVE',
      poolId: pool.id,
      fills: [
        {
          id: `pool-fill-${Date.now()}`,
          underwriterName: pool.name,
          amount: params.coverage,
          filledAtDay: currentDay,
          feeShare: totalFee,
        },
      ],
    };

    setProtections((prev) => [newProt, ...prev]);
    setPools((prev) =>
      prev.map((p) =>
        p.id === pool.id
          ? {
              ...p,
              deployedLiquidity: p.deployedLiquidity + params.coverage,
              earnedFees: p.earnedFees + totalFee,
            }
          : p
      )
    );
    setLoans((prev) =>
      prev.map((l) =>
        l.id === loan.id
          ? {
              ...l,
              encumbered: true,
              status: 'PROTECTED',
              protectionIds: [protId, ...l.protectionIds],
              currentDebt: Math.max(0, l.currentDebt - params.coverage),
            }
          : l
      )
    );
    setStep(3);
    logEvent(
      'INSTANT_ACTIVATED',
      `Instant Protection Activated`,
      `${formatUsd(params.coverage)} funded via ${pool.name} for ${params.durationDays}d.`,
      'success'
    );
  };

  const handleSettleAtExpiry = (loanId: string, protectionId: string) => {
    const loan = loans.find((l) => l.id === loanId);
    if (!loan) return;
    const prot = protections.find((p) => p.id === protectionId);
    if (!prot || prot.status !== 'ACTIVE') return;

    const otherActiveProtections = protections.filter(
      (p) => p.loanId === loanId && p.id !== protectionId && p.status === 'ACTIVE'
    );
    const otherActiveCoverage = otherActiveProtections.reduce(
      (sum, p) => sum + p.filledAmount,
      0
    );

    const settleDay = Math.max(currentDay, prot.expiresAtDay ?? currentDay);
    if (settleDay > currentDay) setCurrentDay(settleDay);

    const { record, updatedCollateralAmount, updatedInitialDebt } =
      simulateSettlement(loan, prot, prices, settleDay, otherActiveCoverage);

    setProtections((prev) =>
      prev.map((p) =>
        p.id === prot.id
          ? {
              ...p,
              status:
                record.outcome === 'REBORROW'
                  ? 'SETTLED_REBORROW'
                  : 'SETTLED_FALLBACK',
            }
          : p
      )
    );

    if (prot.poolId) {
      setPools((prev) =>
        prev.map((pool) =>
          pool.id === prot.poolId
            ? {
                ...pool,
                deployedLiquidity: Math.max(
                  0,
                  pool.deployedLiquidity - prot.filledAmount
                ),
                totalLiquidity: Math.max(
                  0,
                  pool.totalLiquidity - record.badDebt
                ),
                realizedLoss: pool.realizedLoss + record.badDebt,
              }
            : pool
        )
      );
    }

    const stillProtected = otherActiveProtections.length > 0;
    setLoans((prev) =>
      prev.map((l) =>
        l.id === loan.id
          ? {
              ...l,
              collateralAmount: updatedCollateralAmount,
              initialDebt: updatedInitialDebt,
              currentDebt: Math.max(0, updatedInitialDebt - otherActiveCoverage),
              encumbered: stillProtected,
              status:
                updatedCollateralAmount <= 0
                  ? 'CLOSED'
                  : stillProtected
                    ? 'PROTECTED'
                    : 'OPEN',
              settlementHistory: [record, ...l.settlementHistory],
            }
          : l
      )
    );

    logEvent(
      'SETTLEMENT',
      record.outcome === 'REBORROW'
        ? 'Settled · Full Re-Borrow'
        : 'Settled · Fallback Collateral Sale',
      record.outcome === 'REBORROW'
        ? `Re-borrowed ${formatUsd(record.reborrowedAmount)}. Zero collateral sold.`
        : `Sold ${record.collateralSold.toFixed(3)} ${loan.collateralSymbol} to recover ${formatUsd(record.recoveredTotal)}.`,
      record.outcome === 'REBORROW' ? 'success' : 'warning',
      settleDay
    );
  };

  const handleEarlyRepay = (loanId: string, protectionId: string) => {
    const loan = loans.find((l) => l.id === loanId);
    if (!loan) return;
    const prot = protections.find((p) => p.id === protectionId);
    if (!prot || prot.status !== 'ACTIVE') return;

    const otherActiveProtections = protections.filter(
      (p) => p.loanId === loanId && p.id !== protectionId && p.status === 'ACTIVE'
    );
    const otherActiveCoverage = otherActiveProtections.reduce(
      (sum, p) => sum + p.filledAmount,
      0
    );

    const protocol = PROTOCOLS[loan.protocolId];
    const activeDays = Math.max(
      1,
      currentDay - (prot.activatedAtDay ?? currentDay)
    );
    const interestSavedUsd =
      prot.filledAmount * protocol.borrowApr * (activeDays / 365);

    const record = {
      id: `early-${Date.now()}`,
      protectionId: prot.id,
      settledAtDay: currentDay,
      outcome: 'EARLY_REPAY' as const,
      coverageAmount: prot.filledAmount,
      reborrowedAmount: 0,
      shortfallAmount: 0,
      collateralSold: 0,
      collateralSoldUsd: 0,
      recoveredTotal: prot.filledAmount,
      badDebt: 0,
      collateralPriceAtSettlement: prices[loan.collateralSymbol],
      interestSavedUsd,
      feePaidUsd: prot.totalFee,
    };

    setProtections((prev) =>
      prev.map((p) =>
        p.id === prot.id ? { ...p, status: 'SETTLED_EARLY' } : p
      )
    );

    if (prot.poolId) {
      setPools((prev) =>
        prev.map((pool) =>
          pool.id === prot.poolId
            ? {
                ...pool,
                deployedLiquidity: Math.max(
                  0,
                  pool.deployedLiquidity - prot.filledAmount
                ),
              }
            : pool
        )
      );
    }

    const stillProtected = otherActiveProtections.length > 0;
    const nextInitialDebt = Math.max(0, loan.initialDebt - prot.filledAmount);
    setLoans((prev) =>
      prev.map((l) =>
        l.id === loan.id
          ? {
              ...l,
              initialDebt: nextInitialDebt,
              currentDebt: Math.max(0, nextInitialDebt - otherActiveCoverage),
              encumbered: stillProtected,
              status: stillProtected ? 'PROTECTED' : 'OPEN',
              settlementHistory: [record, ...l.settlementHistory],
            }
          : l
      )
    );

    logEvent(
      'EARLY_REPAY',
      'Early Repayment Completed',
      `Repaid ${formatUsd(prot.filledAmount)} early.${stillProtected ? ' Other layers remain active.' : ' Position unlocked.'}`,
      'success'
    );
  };

  const handleUpdatePool = (
    poolId: string,
    patch: Partial<UnderwriterPoolConfig>
  ) => {
    setPools((prev) =>
      prev.map((p) => (p.id === poolId ? { ...p, ...patch } : p))
    );
  };

  const handleAdjustLiquidity = (poolId: string, delta: number) => {
    setPools((prev) =>
      prev.map((p) => {
        if (p.id !== poolId) return p;
        return {
          ...p,
          totalLiquidity: Math.max(p.deployedLiquidity, p.totalLiquidity + delta),
        };
      })
    );
  };

  if (view === 'landing') {
    return (
      <LandingPage
        onLaunchApp={(tab) => navigate('app', tab ?? DEFAULT_APP_TAB)}
        onOpenWhitepaper={() => navigate('whitepaper')}
      />
    );
  }

  if (view === 'whitepaper') {
    return (
      <WhitepaperView
        onBack={() => navigate('landing')}
        onLaunchApp={() => navigate('app', DEFAULT_APP_TAB)}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#0a0b0e] text-zinc-100 flex flex-col">
      {/* Minimalist Top Bar */}
      <header className="border-b border-zinc-800/70 bg-[#0a0b0e]/90 backdrop-blur sticky top-0 z-30">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <button
            onClick={() => navigate('landing')}
            className="cursor-pointer hover:opacity-90 transition"
            title="Back to tap3p Home"
          >
            <Tap3pLogo size={32} />
          </button>

          <nav className="flex items-center gap-1">
            {[
              ...(SHOW_LIVE_ONCHAIN
                ? [{ id: 'onchain' as Tab, label: 'Live On-Chain' }]
                : []),
              { id: 'borrower' as Tab, label: 'Simulator' },
              { id: 'apr' as Tab, label: 'APR Simulator' },
              {
                id: 'intents' as Tab,
                label: 'Intent Book',
                badge: pendingFokCount,
              },
              { id: 'pools' as Tab, label: 'Underwriter Pools' },
            ].map((item) => (
              <button
                key={item.id}
                onClick={() => navigate('app', item.id)}
                className={`px-3.5 py-1.5 rounded-lg text-sm font-medium transition cursor-pointer inline-flex items-center gap-1.5 ${
                  activeTab === item.id
                    ? 'bg-zinc-800/90 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {item.label}
                {item.badge ? (
                  <span className="px-1.5 py-0.2 rounded-full text-[11px] font-mono bg-indigo-500/25 text-indigo-300">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            <ConnectButton
              accountStatus="address"
              chainStatus="icon"
              showBalance={false}
            />
            <button
              onClick={() => setShowActivity(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-white hover:bg-zinc-900 border border-zinc-800/80 transition cursor-pointer"
            >
              <History className="w-3.5 h-3.5" />
              Activity
              {events.length > 0 && (
                <span className="font-mono text-[11px] text-zinc-500">
                  ({events.length})
                </span>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-5xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 flex-1">
        {SHOW_LIVE_ONCHAIN && activeTab === 'onchain' && (
          <OnChainWorkspace
            onSwitchToSimulator={() => navigate('app', 'borrower')}
          />
        )}

        {activeTab === 'borrower' && (
          <div className="max-w-2xl mx-auto">
            {/* Clean 3-Step Indicator */}
            <div className="flex items-center justify-between mb-6 px-1">
              <div className="flex items-center gap-2 sm:gap-4">
                {[
                  { num: 1 as FlowStep, label: 'Open Loan' },
                  { num: 2 as FlowStep, label: 'Add Protection' },
                  { num: 3 as FlowStep, label: 'Live & Settle' },
                ].map((s, idx) => {
                  const isCurrent = step === s.num;
                  const canClick =
                    s.num === 1 ||
                    (s.num === 2 &&
                      selectedLoan !== null &&
                      !hasOpenOrActiveProtection(selectedLoan.id)) ||
                    (s.num === 3 && selectedLoan !== null);
                  return (
                    <div key={s.num} className="flex items-center gap-2 sm:gap-4">
                      <button
                        disabled={!canClick}
                        onClick={() => canClick && setStep(s.num)}
                        className={`inline-flex items-center gap-2 text-xs font-medium transition ${
                          isCurrent
                            ? 'text-white'
                            : canClick
                              ? 'text-zinc-400 hover:text-zinc-200 cursor-pointer'
                              : 'text-zinc-600 cursor-not-allowed'
                        }`}
                      >
                        <span
                          className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-mono ${
                            isCurrent
                              ? 'bg-indigo-600 text-white'
                              : canClick
                                ? 'bg-zinc-800 text-zinc-300'
                                : 'bg-zinc-900 text-zinc-600 border border-zinc-800'
                          }`}
                        >
                          {s.num}
                        </span>
                        <span>{s.label}</span>
                      </button>
                      {idx < 2 && (
                        <div className="w-4 sm:w-8 h-px bg-zinc-800" />
                      )}
                    </div>
                  );
                })}
              </div>

              {loans.length > 0 && step !== 1 && (
                <button
                  onClick={() => setStep(1)}
                  className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-white transition cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> New loan
                </button>
              )}
            </div>

            {/* Multiple Loan Switcher (only shown if >1 loan exists) */}
            {loans.length > 1 && step !== 1 && (
              <div className="flex flex-wrap gap-1.5 mb-5">
                {loans.map((l) => (
                  <button
                    key={l.id}
                    onClick={() => {
                      setSelectedLoanId(l.id);
                      setStep(l.protectionIds.length > 0 ? 3 : 2);
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-mono border transition cursor-pointer ${
                      l.id === selectedLoan?.id
                        ? 'bg-zinc-800 border-indigo-500 text-white'
                        : 'bg-[#12141a] border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {PROTOCOLS[l.protocolId].shortName} ·{' '}
                    {l.collateralAmount.toFixed(1)} {l.collateralSymbol}
                  </button>
                ))}
              </div>
            )}

            {/* Step Content */}
            {step === 1 && (
              <OpenLoanCard prices={prices} onOpenLoan={handleOpenLoan} />
            )}

            {step === 2 && selectedLoan && (
              <AddProtectionPanel
                loan={selectedLoan}
                existingProtections={selectedLoanProtections}
                prices={prices}
                pools={pools}
                onCreateFokIntent={handleCreateFokIntent}
                onActivateInstant={handleActivateInstant}
                onJumpToPools={() => navigate('app', 'pools')}
              />
            )}

            {step === 3 && selectedLoan && (
              <ActiveLoanWorkspace
                loan={selectedLoan}
                protections={selectedLoanProtections}
                prices={prices}
                currentDay={currentDay}
                pools={pools}
                onSetPrice={(sym, val) =>
                  setPrices((prev) => ({ ...prev, [sym]: val }))
                }
                onResetPrice={(sym) =>
                  setPrices((prev) => ({ ...prev, [sym]: INITIAL_PRICES[sym] }))
                }
                onFundFokIntent={handleFundFokIntent}
                onKillFokIntent={handleKillFokIntent}
                onSettleAtExpiry={handleSettleAtExpiry}
                onEarlyRepay={handleEarlyRepay}
                onAddProtection={() => setStep(2)}
              />
            )}
          </div>
        )}

        {activeTab === 'apr' && <AprSimulator pools={pools} />}

        {activeTab === 'intents' && (
          <IntentMarketView
            loans={loans}
            protections={protections}
            prices={prices}
            onFundFokIntent={handleFundFokIntent}
            onKillFokIntent={handleKillFokIntent}
            onSelectLoanInBorrower={(loanId) => {
              setSelectedLoanId(loanId);
              setStep(3);
              navigate('app', 'borrower');
            }}
          />
        )}

        {activeTab === 'pools' && (
          <UnderwriterPoolView
            pools={pools}
            onUpdatePool={handleUpdatePool}
            onAdjustLiquidity={handleAdjustLiquidity}
          />
        )}
      </main>

      {/* Slide-Over Activity Drawer (Hidden by default) */}
      {showActivity && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs">
          <div className="w-full max-w-md bg-[#12141a] border-l border-zinc-800 h-full flex flex-col">
            <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800">
              <span className="text-sm font-semibold text-white">
                Simulated Onchain Activity
              </span>
              <button
                onClick={() => setShowActivity(false)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {events.length === 0 ? (
                <p className="text-xs text-zinc-500 text-center py-8">
                  No transactions yet. Open a loan to begin.
                </p>
              ) : (
                events.map((ev) => (
                  <div
                    key={ev.id}
                    className="p-3.5 rounded-xl bg-zinc-900/70 border border-zinc-800/80 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-medium ${
                          ev.tone === 'success'
                            ? 'text-emerald-400'
                            : ev.tone === 'warning'
                              ? 'text-amber-300'
                              : ev.tone === 'danger'
                                ? 'text-rose-400'
                                : 'text-white'
                        }`}
                      >
                        {ev.title}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500">
                        Day {ev.day}
                      </span>
                    </div>
                    <p className="text-zinc-400 mt-1">{ev.detail}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
