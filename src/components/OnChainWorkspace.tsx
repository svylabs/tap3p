import React, { useCallback, useEffect, useState } from 'react';
import {
  useAccount,
  useChainId,
  usePublicClient,
  useWalletClient,
} from 'wagmi';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import {
  formatUnits,
  isAddress,
  padHex,
  parseUnits,
  toHex,
  type Address,
  type Hex,
} from 'viem';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  FastForward,
  Lock,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  ShieldPlus,
  Unlock,
  AlertTriangle,
  Wallet,
  Zap,
  Target,
  ExternalLink,
  FolderInput,
} from 'lucide-react';
import {
  ETH_A_ILK,
  MAINNET_ADDRESSES,
  MORPHO_WSTETH_USDC_MARKET_ID,
  Tap3pDeploymentAddresses,
  loadSavedDeployment,
  saveDeployment,
} from '../onchain/config';
import {
  AAVE_ADAPTER_ABI,
  CDP_MANAGER_ABI,
  ERC20_ABI,
  MAKER_ADAPTER_ABI,
  MORPHO_ADAPTER_ABI,
  MORPHO_BLUE_ABI,
  MORPHO_ORACLE_ABI,
  SPOTTER_ABI,
  TAP3P_HUB_ABI,
  UNDERWRITER_POOL_ABI,
  VAT_ABI,
} from '../onchain/abis';

type LiveProtocol = 'morpho' | 'maker' | 'aave';
type WizardStep = 1 | 2 | 3;
type PathChoice = 'choose' | 'existing' | 'new' | 'load';

interface LivePositionState {
  positionId: Hex;
  numericId: bigint;
  owner: Address;
  collateralToken: Address;
  stablecoin: Address;
  collateralAmount: bigint;
  collateralValueWad: bigint;
  debtWad: bigint;
  lltvWad: bigint;
  maxSafeBorrowWad: bigint;
  isEncumbered: boolean;
  activeProtectionId: bigint;
  protectionStatus: number;
  protectionCoverage: bigint;
  protectionExpiresAt: bigint;
}

interface TxLogItem {
  id: string;
  label: string;
  hash?: Hex;
  status: 'pending' | 'confirmed' | 'error';
  detail?: string;
}

const STATUS_LABELS: Record<number, string> = {
  0: 'NONE',
  1: 'PENDING_FOK',
  2: 'ACTIVE',
  3: 'KILLED_REFUNDED',
  4: 'SETTLED_REBORROW',
  5: 'SETTLED_FALLBACK',
  6: 'SETTLED_EARLY',
};

interface OnChainWorkspaceProps {
  onSwitchToSimulator?: () => void;
}

export const OnChainWorkspace: React.FC<OnChainWorkspaceProps> = ({
  onSwitchToSimulator,
}) => {
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { data: walletClient } = useWalletClient();

  const [protocol, setProtocol] = useState<LiveProtocol>('morpho');
  const [pathChoice, setPathChoice] = useState<PathChoice>('choose');
  const [showProtectionForm, setShowProtectionForm] = useState<boolean>(false);
  const [showConfig, setShowConfig] = useState<boolean>(false);
  const [deployment, setDeployment] = useState<Tap3pDeploymentAddresses>(() =>
    loadSavedDeployment()
  );

  // Market telemetry
  const [makerEthPrice, setMakerEthPrice] = useState<number | null>(null);
  const [makerLltvPct, setMakerLltvPct] = useState<number | null>(null);
  const [morphoPrice, setMorphoPrice] = useState<number | null>(null);
  const [morphoAvailUsdc, setMorphoAvailUsdc] = useState<number | null>(null);
  const [morphoMarketParams, setMorphoMarketParams] = useState<{
    loanToken: Address;
    collateralToken: Address;
    oracle: Address;
    irm: Address;
    lltv: bigint;
  } | null>(null);

  // Wallet balances & existing Morpho EOA position
  const [balances, setBalances] = useState({
    weth: 0n,
    wsteth: 0n,
    dai: 0n,
    usdc: 0n,
  });
  const [eoaMorphoPos, setEoaMorphoPos] = useState<{
    collateral: bigint;
    borrowShares: bigint;
  } | null>(null);

  // Form inputs
  const [collateralInput, setCollateralInput] = useState<string>('60');
  const [borrowInput, setBorrowInput] = useState<string>('65000');
  const [importCdpInput, setImportCdpInput] = useState<string>('');
  const [loadPosInput, setLoadPosInput] = useState<string>('1');

  // Active position + quote
  const [position, setPosition] = useState<LivePositionState | null>(null);
  const [coverageInput, setCoverageInput] = useState<string>('30000');
  const [durationDays, setDurationDays] = useState<number>(14);
  const [fundingModel, setFundingModel] = useState<'instant' | 'fok'>('instant');
  const [fokFeeInput, setFokFeeInput] = useState<string>('400');
  const [quote, setQuote] = useState<{
    eligible: boolean;
    feeAmount: bigint;
    feeRateWad: bigint;
    reason: string;
  } | null>(null);

  const [busy, setBusy] = useState<string | null>(null);
  const [txLogs, setTxLogs] = useState<TxLogItem[]>([]);

  const isMorpho = protocol === 'morpho';
  const isAave = protocol === 'aave';
  const isMaker = protocol === 'maker';
  const loanDecimals = isMaker ? 18 : 6;
  const loanSymbol = isMaker ? 'DAI' : 'USDC';
  const collateralSymbol = isMorpho ? 'wstETH' : 'WETH';
  const adapterAddr = isMorpho
    ? deployment.morphoAdapter
    : isAave
      ? deployment.aaveAdapter
      : deployment.makerAdapter;
  const poolAddr = isMaker ? deployment.daiPool : deployment.usdcPool;

  const deploymentReady =
    isAddress(deployment.tap3pHub) &&
    isAddress(adapterAddr) &&
    isAddress(poolAddr);

  // Derived 3-step wizard state
  const currentStep: WizardStep = !isConnected ? 1 : !position ? 2 : 3;

  const pushLog = (item: Omit<TxLogItem, 'id'>) => {
    setTxLogs((prev) => [
      { ...item, id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}` },
      ...prev.slice(0, 14),
    ]);
  };

  // Auto-load deployment manifest if served at /deployments/mainnet-fork.json
  useEffect(() => {
    if (isAddress(deployment.tap3pHub)) return;
    fetch('/deployments/mainnet-fork.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.tap3pContracts?.tap3pHub) {
          const next: Tap3pDeploymentAddresses = {
            tap3pHub: data.tap3pContracts.tap3pHub ?? '',
            makerAdapter: data.tap3pContracts.makerAdapter ?? '',
            morphoAdapter: data.tap3pContracts.morphoAdapter ?? '',
            aaveAdapter: data.tap3pContracts.aaveAdapter ?? '',
            daiPool:
              data.tap3pContracts.daiPool ?? data.tap3pContracts.corePool ?? '',
            usdcPool:
              data.tap3pContracts.usdcPool ?? data.tap3pContracts.alphaPool ?? '',
          };
          setDeployment(next);
          saveDeployment(next);
        }
      })
      .catch(() => {});
  }, [deployment.tap3pHub]);

  // Refresh live Mainnet / Fork market telemetry & wallet balances
  const refreshChainData = useCallback(async () => {
    if (!publicClient) return;
    try {
      const [vatIlk, spotIlk] = await Promise.all([
        publicClient.readContract({
          address: MAINNET_ADDRESSES.VAT,
          abi: VAT_ABI,
          functionName: 'ilks',
          args: [ETH_A_ILK],
        }),
        publicClient.readContract({
          address: MAINNET_ADDRESSES.SPOTTER,
          abi: SPOTTER_ABI,
          functionName: 'ilks',
          args: [ETH_A_ILK],
        }),
      ]);
      const spotRay = vatIlk[2];
      const matRay = spotIlk[1];
      if (matRay > 0n) {
        const ethUsd = Number((spotRay * matRay) / 10n ** 52n) / 100;
        const lltv = Number((10n ** 31n) / matRay) / 100;
        setMakerEthPrice(ethUsd);
        setMakerLltvPct(lltv);
      }

      const [mpTuple, mkt] = await Promise.all([
        publicClient.readContract({
          address: MAINNET_ADDRESSES.MORPHO_BLUE,
          abi: MORPHO_BLUE_ABI,
          functionName: 'idToMarketParams',
          args: [MORPHO_WSTETH_USDC_MARKET_ID],
        }),
        publicClient.readContract({
          address: MAINNET_ADDRESSES.MORPHO_BLUE,
          abi: MORPHO_BLUE_ABI,
          functionName: 'market',
          args: [MORPHO_WSTETH_USDC_MARKET_ID],
        }),
      ]);
      const mp = {
        loanToken: mpTuple[0],
        collateralToken: mpTuple[1],
        oracle: mpTuple[2],
        irm: mpTuple[3],
        lltv: mpTuple[4],
      };
      setMorphoMarketParams(mp);

      const oraclePrice = await publicClient.readContract({
        address: mp.oracle,
        abi: MORPHO_ORACLE_ABI,
        functionName: 'price',
      });
      setMorphoPrice(Number(oraclePrice / 10n ** 22n) / 100);
      const avail =
        mkt[0] > mkt[2] ? Number(formatUnits(mkt[0] - mkt[2], 6)) : 0;
      setMorphoAvailUsdc(avail);

      if (address) {
        const [weth, wsteth, dai, usdc, eoaPos] = await Promise.all([
          publicClient.readContract({
            address: MAINNET_ADDRESSES.WETH,
            abi: ERC20_ABI,
            functionName: 'balanceOf',
            args: [address],
          }),
          publicClient.readContract({
            address: MAINNET_ADDRESSES.WSTETH,
            abi: ERC20_ABI,
            functionName: 'balanceOf',
            args: [address],
          }),
          publicClient.readContract({
            address: MAINNET_ADDRESSES.DAI,
            abi: ERC20_ABI,
            functionName: 'balanceOf',
            args: [address],
          }),
          publicClient.readContract({
            address: MAINNET_ADDRESSES.USDC,
            abi: ERC20_ABI,
            functionName: 'balanceOf',
            args: [address],
          }),
          publicClient.readContract({
            address: MAINNET_ADDRESSES.MORPHO_BLUE,
            abi: MORPHO_BLUE_ABI,
            functionName: 'position',
            args: [MORPHO_WSTETH_USDC_MARKET_ID, address],
          }),
        ]);
        setBalances({ weth, wsteth, dai, usdc });
        setEoaMorphoPos({ collateral: eoaPos[2], borrowShares: eoaPos[1] });
      }
    } catch {
      // RPC might not be running yet
    }
  }, [publicClient, address]);

  useEffect(() => {
    refreshChainData();
  }, [refreshChainData, chainId]);

  const loadPositionById = useCallback(
    async (numericId: bigint) => {
      if (
        !publicClient ||
        !isAddress(adapterAddr) ||
        !isAddress(deployment.tap3pHub)
      )
        return;
      const posHex = padHex(toHex(numericId), { size: 32 });
      const st = await publicClient.readContract({
        address: adapterAddr as Address,
        abi: isMorpho
          ? MORPHO_ADAPTER_ABI
          : isAave
            ? AAVE_ADAPTER_ABI
            : MAKER_ADAPTER_ABI,
        functionName: 'getPositionState',
        args: [posHex],
      });
      const activeProtId = await publicClient.readContract({
        address: deployment.tap3pHub as Address,
        abi: TAP3P_HUB_ABI,
        functionName: 'activeProtectionForPosition',
        args: [adapterAddr as Address, posHex],
      });

      let protStatus = 0;
      let protCoverage = 0n;
      let protExpiresAt = 0n;
      if (activeProtId > 0n) {
        const p = await publicClient.readContract({
          address: deployment.tap3pHub as Address,
          abi: TAP3P_HUB_ABI,
          functionName: 'protections',
          args: [activeProtId],
        });
        protStatus = p[6];
        protCoverage = p[8];
        protExpiresAt = p[14];
      }

      setPosition({
        positionId: posHex,
        numericId,
        owner: st.owner,
        collateralToken: st.collateralToken,
        stablecoin: st.stablecoin,
        collateralAmount: st.collateralAmount,
        collateralValueWad: st.collateralValueWad,
        debtWad: st.debtWad,
        lltvWad: st.lltvWad,
        maxSafeBorrowWad: st.maxSafeBorrowWad,
        isEncumbered: st.isEncumbered,
        activeProtectionId: activeProtId,
        protectionStatus: protStatus,
        protectionCoverage: protCoverage,
        protectionExpiresAt: protExpiresAt,
      });
    },
    [publicClient, adapterAddr, deployment.tap3pHub, isMorpho, isAave]
  );

  // Live on-chain pool quote whenever position / coverage / duration changes
  useEffect(() => {
    if (
      !publicClient ||
      !position ||
      !isAddress(poolAddr) ||
      !isAddress(adapterAddr)
    ) {
      setQuote(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const covUnits = parseUnits(coverageInput || '0', loanDecimals);
        if (covUnits <= 0n) return;
        const res = await publicClient.readContract({
          address: poolAddr as Address,
          abi: UNDERWRITER_POOL_ABI,
          functionName: 'quote',
          args: [
            adapterAddr as Address,
            position.positionId,
            covUnits,
            durationDays,
          ],
        });
        if (!cancelled) {
          setQuote({
            eligible: res[0],
            feeRateWad: res[1],
            feeAmount: res[2],
            reason: res[3],
          });
        }
      } catch {
        if (!cancelled) setQuote(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    publicClient,
    position,
    coverageInput,
    durationDays,
    poolAddr,
    adapterAddr,
    loanDecimals,
  ]);

  const sendTx = async (
    label: string,
    fn: () => Promise<Hex>
  ): Promise<Hex | null> => {
    if (!publicClient) return null;
    setBusy(label);
    try {
      const hash = await fn();
      pushLog({ label, hash, status: 'pending' });
      await publicClient.waitForTransactionReceipt({ hash });
      pushLog({ label, hash, status: 'confirmed' });
      return hash;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message.slice(0, 140)
          : 'Transaction reverted';
      pushLog({ label, status: 'error', detail: msg });
      return null;
    } finally {
      setBusy(null);
    }
  };

  // --- Actions ---

  const handleOpenPosition = async () => {
    if (!walletClient || !publicClient || !address || !isAddress(adapterAddr))
      return;
    const collUnits = parseUnits(collateralInput || '0', 18);
    const borrowUnits = parseUnits(borrowInput || '0', loanDecimals);

    if (isMorpho) {
      if (!morphoMarketParams) return;
      const nonceBefore = await publicClient.readContract({
        address: adapterAddr as Address,
        abi: MORPHO_ADAPTER_ABI,
        functionName: 'nextPositionNonce',
      });
      const h1 = await sendTx('MorphoAdapter.openPosition', () =>
        walletClient.writeContract({
          address: adapterAddr as Address,
          abi: MORPHO_ADAPTER_ABI,
          functionName: 'openPosition',
          args: [morphoMarketParams],
        })
      );
      if (!h1) return;
      const posHex = padHex(toHex(nonceBefore), { size: 32 });

      const h2 = await sendTx('Approve wstETH', () =>
        walletClient.writeContract({
          address: MAINNET_ADDRESSES.WSTETH,
          abi: ERC20_ABI,
          functionName: 'approve',
          args: [adapterAddr as Address, collUnits],
        })
      );
      if (!h2) return;

      const h3 = await sendTx('MorphoAdapter.supplyCollateral', () =>
        walletClient.writeContract({
          address: adapterAddr as Address,
          abi: MORPHO_ADAPTER_ABI,
          functionName: 'supplyCollateral',
          args: [posHex, collUnits],
        })
      );
      if (!h3) return;

      const h4 = await sendTx('MorphoAdapter.borrowUser (USDC)', () =>
        walletClient.writeContract({
          address: adapterAddr as Address,
          abi: MORPHO_ADAPTER_ABI,
          functionName: 'borrowUser',
          args: [posHex, borrowUnits],
        })
      );
      if (!h4) return;
      setShowProtectionForm(false);
      await Promise.all([loadPositionById(nonceBefore), refreshChainData()]);
    } else if (isAave) {
      const nonceBefore = await publicClient.readContract({
        address: adapterAddr as Address,
        abi: AAVE_ADAPTER_ABI,
        functionName: 'nextPositionNonce',
      });
      const h1 = await sendTx('AaveAdapter.openPosition(WETH, USDC)', () =>
        walletClient.writeContract({
          address: adapterAddr as Address,
          abi: AAVE_ADAPTER_ABI,
          functionName: 'openPosition',
          args: [MAINNET_ADDRESSES.WETH, MAINNET_ADDRESSES.USDC],
        })
      );
      if (!h1) return;
      const posHex = padHex(toHex(nonceBefore), { size: 32 });

      const h2 = await sendTx('Approve WETH', () =>
        walletClient.writeContract({
          address: MAINNET_ADDRESSES.WETH,
          abi: ERC20_ABI,
          functionName: 'approve',
          args: [adapterAddr as Address, collUnits],
        })
      );
      if (!h2) return;

      const h3 = await sendTx('AaveAdapter.supplyCollateral', () =>
        walletClient.writeContract({
          address: adapterAddr as Address,
          abi: AAVE_ADAPTER_ABI,
          functionName: 'supplyCollateral',
          args: [posHex, collUnits],
        })
      );
      if (!h3) return;

      const h4 = await sendTx('AaveAdapter.borrowUser (USDC)', () =>
        walletClient.writeContract({
          address: adapterAddr as Address,
          abi: AAVE_ADAPTER_ABI,
          functionName: 'borrowUser',
          args: [posHex, borrowUnits],
        })
      );
      if (!h4) return;
      setShowProtectionForm(false);
      await Promise.all([loadPositionById(nonceBefore), refreshChainData()]);
    } else {
      const h1 = await sendTx('MakerAdapter.openCdp(ETH-A)', () =>
        walletClient.writeContract({
          address: adapterAddr as Address,
          abi: MAKER_ADAPTER_ABI,
          functionName: 'openCdp',
          args: [ETH_A_ILK],
        })
      );
      if (!h1) return;
      const cdpId = await publicClient.readContract({
        address: MAINNET_ADDRESSES.CDP_MANAGER,
        abi: CDP_MANAGER_ABI,
        functionName: 'cdpi',
      });

      const h2 = await sendTx('Approve WETH', () =>
        walletClient.writeContract({
          address: MAINNET_ADDRESSES.WETH,
          abi: ERC20_ABI,
          functionName: 'approve',
          args: [adapterAddr as Address, collUnits],
        })
      );
      if (!h2) return;

      const h3 = await sendTx('MakerAdapter.depositCollateral', () =>
        walletClient.writeContract({
          address: adapterAddr as Address,
          abi: MAKER_ADAPTER_ABI,
          functionName: 'depositCollateral',
          args: [cdpId, collUnits],
        })
      );
      if (!h3) return;

      const h4 = await sendTx('MakerAdapter.borrowUserDai', () =>
        walletClient.writeContract({
          address: adapterAddr as Address,
          abi: MAKER_ADAPTER_ABI,
          functionName: 'borrowUserDai',
          args: [cdpId, borrowUnits],
        })
      );
      if (!h4) return;
      setShowProtectionForm(false);
      await Promise.all([loadPositionById(cdpId), refreshChainData()]);
    }
  };

  const handleImportOrMigrate = async () => {
    if (!walletClient || !publicClient || !isAddress(adapterAddr)) return;

    if (isMorpho) {
      if (!morphoMarketParams) return;
      const nonceBefore = await publicClient.readContract({
        address: adapterAddr as Address,
        abi: MORPHO_ADAPTER_ABI,
        functionName: 'nextPositionNonce',
      });
      const h1 = await sendTx(
        'Morpho.setAuthorization(MorphoAdapter, true)',
        () =>
          walletClient.writeContract({
            address: MAINNET_ADDRESSES.MORPHO_BLUE,
            abi: MORPHO_BLUE_ABI,
            functionName: 'setAuthorization',
            args: [adapterAddr as Address, true],
          })
      );
      if (!h1) return;

      const h2 = await sendTx(
        'MorphoAdapter.migratePosition (Flash Loan)',
        () =>
          walletClient.writeContract({
            address: adapterAddr as Address,
            abi: MORPHO_ADAPTER_ABI,
            functionName: 'migratePosition',
            args: [morphoMarketParams],
          })
      );
      if (!h2) return;
      setShowProtectionForm(true);
      await Promise.all([loadPositionById(nonceBefore), refreshChainData()]);
    } else {
      const cdpId = BigInt(importCdpInput || '0');
      if (cdpId <= 0n) return;
      const h1 = await sendTx(`CdpManager.cdpAllow(#${cdpId})`, () =>
        walletClient.writeContract({
          address: MAINNET_ADDRESSES.CDP_MANAGER,
          abi: CDP_MANAGER_ABI,
          functionName: 'cdpAllow',
          args: [cdpId, adapterAddr as Address, 1n],
        })
      );
      if (!h1) return;

      const h2 = await sendTx(`MakerAdapter.importCdp(#${cdpId})`, () =>
        walletClient.writeContract({
          address: adapterAddr as Address,
          abi: MAKER_ADAPTER_ABI,
          functionName: 'importCdp',
          args: [cdpId],
        })
      );
      if (!h2) return;
      setShowProtectionForm(true);
      await Promise.all([loadPositionById(cdpId), refreshChainData()]);
    }
  };

  const handleActivateProtection = async () => {
    if (!walletClient || !position || !deploymentReady) return;
    const covUnits = parseUnits(coverageInput || '0', loanDecimals);
    const stableAddr = isMaker
      ? MAINNET_ADDRESSES.DAI
      : MAINNET_ADDRESSES.USDC;

    if (fundingModel === 'instant') {
      if (!quote || !quote.eligible) return;
      const h1 = await sendTx(`Approve ${loanSymbol} fee`, () =>
        walletClient.writeContract({
          address: stableAddr,
          abi: ERC20_ABI,
          functionName: 'approve',
          args: [deployment.tap3pHub as Address, quote.feeAmount],
        })
      );
      if (!h1) return;

      const h2 = await sendTx('Tap3pHub.activateInstantProtection', () =>
        walletClient.writeContract({
          address: deployment.tap3pHub as Address,
          abi: TAP3P_HUB_ABI,
          functionName: 'activateInstantProtection',
          args: [
            adapterAddr as Address,
            position.positionId,
            poolAddr as Address,
            covUnits,
            durationDays,
          ],
        })
      );
      if (!h2) return;
    } else {
      const feeUnits = parseUnits(fokFeeInput || '0', loanDecimals);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 6 * 3600);
      const h1 = await sendTx(`Approve ${loanSymbol} FOK fee`, () =>
        walletClient.writeContract({
          address: stableAddr,
          abi: ERC20_ABI,
          functionName: 'approve',
          args: [deployment.tap3pHub as Address, feeUnits],
        })
      );
      if (!h1) return;

      const h2 = await sendTx('Tap3pHub.createFokIntent', () =>
        walletClient.writeContract({
          address: deployment.tap3pHub as Address,
          abi: TAP3P_HUB_ABI,
          functionName: 'createFokIntent',
          args: [
            adapterAddr as Address,
            position.positionId,
            covUnits,
            durationDays,
            feeUnits,
            deadline,
          ],
        })
      );
      if (!h2) return;
    }
    setShowProtectionForm(false);
    await Promise.all([
      loadPositionById(position.numericId),
      refreshChainData(),
    ]);
  };

  const handleEarlyRepay = async () => {
    if (!walletClient || !position || position.activeProtectionId === 0n) return;
    const stableAddr = isMaker
      ? MAINNET_ADDRESSES.DAI
      : MAINNET_ADDRESSES.USDC;
    const h1 = await sendTx(`Approve ${loanSymbol} principal`, () =>
      walletClient.writeContract({
        address: stableAddr,
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [deployment.tap3pHub as Address, position.protectionCoverage],
      })
    );
    if (!h1) return;

    await sendTx('Tap3pHub.earlyRepay', () =>
      walletClient.writeContract({
        address: deployment.tap3pHub as Address,
        abi: TAP3P_HUB_ABI,
        functionName: 'earlyRepay',
        args: [position.activeProtectionId],
      })
    );
    await Promise.all([
      loadPositionById(position.numericId),
      refreshChainData(),
    ]);
  };

  const handleSettle = async () => {
    if (!walletClient || !position || position.activeProtectionId === 0n) return;
    await sendTx('Tap3pHub.settle', () =>
      walletClient.writeContract({
        address: deployment.tap3pHub as Address,
        abi: TAP3P_HUB_ABI,
        functionName: 'settle',
        args: [position.activeProtectionId, 0n],
      })
    );
    await Promise.all([
      loadPositionById(position.numericId),
      refreshChainData(),
    ]);
  };

  const handleReclaimMakerCdp = async () => {
    if (!walletClient || !position || isMorpho) return;
    await sendTx(`MakerAdapter.reclaimCdp(#${position.numericId})`, () =>
      walletClient.writeContract({
        address: adapterAddr as Address,
        abi: MAKER_ADAPTER_ABI,
        functionName: 'reclaimCdp',
        args: [position.numericId],
      })
    );
    await Promise.all([
      loadPositionById(position.numericId),
      refreshChainData(),
    ]);
  };

  const handleAnvilWarp = async (days: number) => {
    if (!publicClient || chainId !== 31337) return;
    setBusy(`Warping Anvil +${days}d...`);
    try {
      await publicClient.request({
        method: 'evm_increaseTime' as never,
        params: [days * 86400] as never,
      });
      await publicClient.request({
        method: 'evm_mine' as never,
        params: [] as never,
      });
      pushLog({
        label: `Anvil Time Warp (+${days}d)`,
        status: 'confirmed',
        detail: 'Block timestamp advanced for expiry settlement.',
      });
      if (position) await loadPositionById(position.numericId);
      await refreshChainData();
    } catch (err) {
      pushLog({
        label: 'Anvil Time Warp',
        status: 'error',
        detail: err instanceof Error ? err.message : 'Failed',
      });
    } finally {
      setBusy(null);
    }
  };

  const hf =
    position && position.debtWad > 0n
      ? (Number(formatUnits(position.collateralValueWad, loanDecimals)) *
          Number(formatUnits(position.lltvWad, 18))) /
        Number(formatUnits(position.debtWad, loanDecimals))
      : Infinity;

  const hasDetectedEoaMorpho =
    eoaMorphoPos !== null && eoaMorphoPos.collateral > 0n;

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      {/* Guided 3-Step Progress Indicator */}
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-2 sm:gap-4">
          {[
            { num: 1 as WizardStep, label: 'Connect Wallet' },
            { num: 2 as WizardStep, label: 'Your Loan' },
            { num: 3 as WizardStep, label: 'Add Protection' },
          ].map((s, idx) => {
            const isCurrent = currentStep === s.num;
            const isDone = currentStep > s.num;
            const canJumpBack =
              s.num === 2 && isConnected && position !== null;
            return (
              <div key={s.num} className="flex items-center gap-2 sm:gap-4">
                <button
                  disabled={!canJumpBack}
                  onClick={() => {
                    if (canJumpBack) {
                      setPosition(null);
                      setPathChoice('choose');
                      setShowProtectionForm(false);
                    }
                  }}
                  className={`inline-flex items-center gap-2 text-xs font-medium transition ${
                    isCurrent
                      ? 'text-white'
                      : isDone
                        ? 'text-emerald-400 hover:text-emerald-300 cursor-pointer'
                        : 'text-zinc-600 cursor-default'
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-mono ${
                      isCurrent
                        ? 'bg-indigo-600 text-white'
                        : isDone
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                          : 'bg-zinc-900 text-zinc-600 border border-zinc-800'
                    }`}
                  >
                    {isDone ? '✓' : s.num}
                  </span>
                  <span>{s.label}</span>
                </button>
                {idx < 2 && <div className="w-4 sm:w-8 h-px bg-zinc-800" />}
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          {isConnected && (
            <button
              onClick={() => refreshChainData()}
              className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white cursor-pointer"
              title="Refresh on-chain data"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            onClick={() => setShowConfig((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer ${
              deploymentReady
                ? 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-white'
                : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
            }`}
            title="Configure deployed tap3p contract addresses"
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Contracts</span>
          </button>
        </div>
      </div>

      {/* Collapsible Contract Addresses Drawer */}
      {showConfig && (
        <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-300">
              Deployed Contract Addresses ({chainId === 31337 ? 'Anvil Fork' : `Chain ${chainId}`})
            </span>
            <span className="text-[11px] font-mono text-zinc-500">
              Auto-loads /deployments/mainnet-fork.json
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {(
              [
                ['tap3pHub', 'Tap3pHub'],
                ['makerAdapter', 'MakerAdapter'],
                ['morphoAdapter', 'MorphoAdapter'],
                ['aaveAdapter', 'AaveAdapter (New Loans)'],
                ['daiPool', 'DAI Pool (Maker)'],
                ['usdcPool', 'USDC Pool (Morpho / Aave)'],
              ] as const
            ).map(([key, label]) => (
              <div key={key}>
                <label className="block text-[11px] text-zinc-500 mb-1">
                  {label}
                </label>
                <input
                  value={deployment[key]}
                  onChange={(e) => {
                    const next = {
                      ...deployment,
                      [key]: e.target.value.trim(),
                    };
                    setDeployment(next);
                    saveDeployment(next);
                  }}
                  placeholder="0x..."
                  className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* STEP 1: Ask the user if they want to connect their wallet         */}
      {/* ================================================================= */}
      {currentStep === 1 && (
        <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-8 sm:p-10 text-center space-y-5">
          <div className="w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center mx-auto">
            <Wallet className="w-6 h-6 text-indigo-400" />
          </div>

          <div className="space-y-2">
            <h2 className="text-xl font-semibold text-white tracking-tight">
              Would you like to connect your wallet?
            </h2>
            <p className="text-sm text-zinc-400 max-w-md mx-auto">
              Connect your Ethereum wallet to open or protect a real{' '}
              <span className="text-zinc-200">Morpho Blue</span> or{' '}
              <span className="text-zinc-200">Maker / Sky DSS</span> loan
              position on Mainnet or your local Anvil fork.
            </p>
          </div>

          <div className="flex justify-center pt-1">
            <ConnectButton label="Connect Wallet" />
          </div>

          {onSwitchToSimulator && (
            <div className="pt-3 border-t border-zinc-800/70">
              <button
                onClick={onSwitchToSimulator}
                className="text-xs text-zinc-400 hover:text-white transition cursor-pointer"
              >
                Not ready to connect?{' '}
                <span className="underline text-indigo-400">
                  Explore in Simulator mode instead
                </span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* STEP 2: Existing Loan vs. Open a New Loan                         */}
      {/* ================================================================= */}
      {currentStep === 2 && (
        <div className="space-y-5">
          {/* Compact Wallet & Live Market Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="p-3 rounded-xl bg-[#12141a] border border-zinc-800/80">
              <div className="text-zinc-500">Morpho wstETH</div>
              <div className="font-mono text-white font-semibold mt-0.5">
                {morphoPrice ? `$${morphoPrice.toLocaleString()}` : '—'}
              </div>
              <div className="text-[11px] text-zinc-500 font-mono">
                {morphoAvailUsdc !== null
                  ? `$${(morphoAvailUsdc / 1e6).toFixed(1)}M avail`
                  : '86% LLTV'}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#12141a] border border-zinc-800/80">
              <div className="text-zinc-500">Maker ETH-A</div>
              <div className="font-mono text-white font-semibold mt-0.5">
                {makerEthPrice ? `$${makerEthPrice.toLocaleString()}` : '—'}
              </div>
              <div className="text-[11px] text-zinc-500 font-mono">
                {makerLltvPct ? `${makerLltvPct.toFixed(1)}% LLTV` : '—'}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#12141a] border border-zinc-800/80">
              <div className="text-zinc-500">Collateral</div>
              <div className="font-mono text-white font-semibold mt-0.5">
                {Number(formatUnits(balances.wsteth, 18)).toFixed(2)} wstETH
              </div>
              <div className="text-[11px] text-zinc-500 font-mono">
                {Number(formatUnits(balances.weth, 18)).toFixed(2)} WETH
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#12141a] border border-zinc-800/80">
              <div className="text-zinc-500">Stablecoins</div>
              <div className="font-mono text-white font-semibold mt-0.5">
                {Number(formatUnits(balances.usdc, 6)).toLocaleString(
                  undefined,
                  { maximumFractionDigits: 0 }
                )}{' '}
                USDC
              </div>
              <div className="text-[11px] text-zinc-500 font-mono">
                {Number(formatUnits(balances.dai, 18)).toLocaleString(
                  undefined,
                  { maximumFractionDigits: 0 }
                )}{' '}
                DAI
              </div>
            </div>
          </div>

          {!deploymentReady && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <div>
                Configure your deployed tap3p contract addresses in{' '}
                <button
                  onClick={() => setShowConfig(true)}
                  className="underline font-medium cursor-pointer"
                >
                  Contracts
                </button>{' '}
                above (or run{' '}
                <code className="font-mono">npm run anvil:deploy:fork</code>).
              </div>
            </div>
          )}

          {/* Path Choice Screen */}
          {pathChoice === 'choose' && (
            <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-6 sm:p-8 space-y-6">
              <div>
                <h2 className="text-xl font-semibold text-white tracking-tight">
                  Do you already have a loan position to protect?
                </h2>
                <p className="text-sm text-zinc-400 mt-1">
                  Bring an existing Morpho Blue or Maker CDP position, or open a
                  new loan now and add liquidation protection whenever you are
                  ready.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <button
                  onClick={() => {
                    if (protocol === 'aave') setProtocol('morpho');
                    setPathChoice('existing');
                  }}
                  className="text-left p-5 rounded-2xl bg-zinc-900/70 border border-zinc-800 hover:border-indigo-500/70 hover:bg-zinc-900 transition cursor-pointer flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2.5">
                    <div className="w-10 h-10 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center">
                      <FolderInput className="w-5 h-5 text-indigo-400" />
                    </div>
                    <div className="text-base font-semibold text-white">
                      Protect an Existing Loan
                    </div>
                    <p className="text-xs text-zinc-400 leading-relaxed">
                      Migrate your existing Morpho Blue position (zero-fee flash
                      loan) or import an existing Maker CDP to activate
                      protection.
                    </p>
                    {hasDetectedEoaMorpho && (
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[11px] font-mono text-emerald-300">
                        Detected{' '}
                        {Number(
                          formatUnits(eoaMorphoPos!.collateral, 18)
                        ).toFixed(2)}{' '}
                        wstETH on Morpho
                      </div>
                    )}
                  </div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-400">
                    Import or Migrate <ArrowRight className="w-3.5 h-3.5" />
                  </div>
                </button>

                <button
                  onClick={() => setPathChoice('new')}
                  className="text-left p-5 rounded-2xl bg-zinc-900/70 border border-zinc-800 hover:border-emerald-500/70 hover:bg-zinc-900 transition cursor-pointer flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2.5">
                    <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
                      <Plus className="w-5 h-5 text-emerald-400" />
                    </div>
                    <div className="text-base font-semibold text-white">
                      Open a New Loan Position
                    </div>
                    <p className="text-xs text-zinc-400 leading-relaxed">
                      Supply collateral and borrow on Morpho Blue or Maker DSS
                      now. You can add liquidation protection immediately or
                      later.
                    </p>
                  </div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
                    Open New Loan <ArrowRight className="w-3.5 h-3.5" />
                  </div>
                </button>
              </div>

              <div className="pt-2 border-t border-zinc-800/70 flex items-center justify-between text-xs text-zinc-500">
                <span>Already opened a position through tap3p?</span>
                <button
                  onClick={() => setPathChoice('load')}
                  className="text-indigo-400 hover:text-indigo-300 font-medium cursor-pointer"
                >
                  Load by Position ID →
                </button>
              </div>
            </div>
          )}

          {/* Sub-flow: Open New Loan / Import Existing / Load ID */}
          {pathChoice !== 'choose' && (
            <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-6 sm:p-8 space-y-5">
              <div className="flex items-center justify-between">
                <button
                  onClick={() => setPathChoice('choose')}
                  className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" /> Back
                </button>
                <span className="text-xs font-medium text-zinc-400">
                  {pathChoice === 'new'
                    ? 'Open New Loan Position'
                    : pathChoice === 'existing'
                      ? 'Protect Existing Loan Position'
                      : 'Load Existing tap3p Position'}
                </span>
              </div>

              {/* Protocol Selector (Aave v3 is New Loans / Load only, not Existing Loans) */}
              <div
                className={`grid gap-2.5 ${
                  pathChoice === 'existing' ? 'grid-cols-2' : 'grid-cols-3'
                }`}
              >
                <button
                  onClick={() => {
                    setProtocol('morpho');
                    setCollateralInput('60');
                  }}
                  className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                    isMorpho
                      ? 'bg-zinc-800 border-indigo-500 text-white'
                      : 'bg-zinc-900/50 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <div className="text-sm font-semibold">Morpho Blue</div>
                  <div className="text-[11px] font-mono text-zinc-400 mt-0.5">
                    wstETH → USDC · 86% LLTV
                  </div>
                </button>
                <button
                  onClick={() => {
                    setProtocol('maker');
                    setCollateralInput('80');
                  }}
                  className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                    isMaker
                      ? 'bg-zinc-800 border-emerald-500 text-white'
                      : 'bg-zinc-900/50 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <div className="text-sm font-semibold">Maker / Sky DSS</div>
                  <div className="text-[11px] font-mono text-zinc-400 mt-0.5">
                    ETH-A · WETH → DAI
                  </div>
                </button>
                {pathChoice !== 'existing' && (
                  <button
                    onClick={() => {
                      setProtocol('aave');
                      setCollateralInput('80');
                    }}
                    className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                      isAave
                        ? 'bg-zinc-800 border-purple-500 text-white'
                        : 'bg-zinc-900/50 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <div className="text-sm font-semibold">Aave v3</div>
                    <div className="text-[11px] font-mono text-zinc-400 mt-0.5">
                      WETH → USDC · New Loans Only
                    </div>
                  </button>
                )}
              </div>

              {pathChoice === 'new' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1.5">
                        Deposit Collateral ({collateralSymbol})
                      </label>
                      <input
                        type="number"
                        value={collateralInput}
                        onChange={(e) => setCollateralInput(e.target.value)}
                        className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm font-mono text-white focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1.5">
                        Borrow Debt ({loanSymbol})
                      </label>
                      <input
                        type="number"
                        value={borrowInput}
                        onChange={(e) => setBorrowInput(e.target.value)}
                        className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm font-mono text-white focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  </div>
                  <p className="text-xs text-zinc-500">
                    Your loan will open unprotected first — you can add
                    liquidation protection on the next screen or come back later
                    anytime.
                  </p>
                  <button
                    disabled={!!busy || !deploymentReady}
                    onClick={handleOpenPosition}
                    className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white transition cursor-pointer"
                  >
                    {busy
                      ? busy
                      : `Open ${isMorpho ? 'Morpho Blue' : isAave ? 'Aave v3' : 'Maker ETH-A'} Loan`}
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              )}

              {pathChoice === 'existing' && (
                <div className="space-y-4">
                  {isMorpho ? (
                    <>
                      <div className="p-4 rounded-xl bg-zinc-900/70 border border-zinc-800 text-xs space-y-1.5">
                        <div className="text-zinc-400">
                          Your Wallet&apos;s Existing Morpho Blue Position
                          (wstETH / USDC):
                        </div>
                        <div className="font-mono text-sm text-white">
                          {hasDetectedEoaMorpho
                            ? `${Number(formatUnits(eoaMorphoPos!.collateral, 18)).toFixed(4)} wstETH collateral · ${eoaMorphoPos!.borrowShares.toString()} borrow shares`
                            : 'No existing EOA position detected on Morpho Blue wstETH/USDC'}
                        </div>
                      </div>
                      <button
                        disabled={
                          !!busy || !deploymentReady || !hasDetectedEoaMorpho
                        }
                        onClick={handleImportOrMigrate}
                        className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white transition cursor-pointer"
                      >
                        {busy
                          ? busy
                          : 'Migrate Position via Zero-Fee Flash Loan'}
                        <Zap className="w-4 h-4" />
                      </button>
                    </>
                  ) : (
                    <>
                      <div>
                        <label className="block text-xs text-zinc-400 mb-1.5">
                          Existing Maker CDP ID (owned by connected wallet)
                        </label>
                        <input
                          type="number"
                          value={importCdpInput}
                          onChange={(e) => setImportCdpInput(e.target.value)}
                          placeholder="e.g. 31415"
                          className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm font-mono text-white focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                      <button
                        disabled={!!busy || !deploymentReady || !importCdpInput}
                        onClick={handleImportOrMigrate}
                        className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-sm font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white transition cursor-pointer"
                      >
                        {busy
                          ? busy
                          : 'Authorize & Import Maker CDP into tap3p'}
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>
              )}

              {pathChoice === 'load' && (
                <div className="flex gap-2">
                  <input
                    type="number"
                    value={loadPosInput}
                    onChange={(e) => setLoadPosInput(e.target.value)}
                    placeholder={
                      isMorpho
                        ? 'Morpho position ID (e.g. 1)'
                        : 'Maker CDP ID'
                    }
                    className="flex-1 bg-zinc-900 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-sm font-mono text-white focus:outline-none focus:border-indigo-500"
                  />
                  <button
                    disabled={!deploymentReady || !loadPosInput}
                    onClick={() => loadPositionById(BigInt(loadPosInput))}
                    className="px-5 py-2.5 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white cursor-pointer"
                  >
                    Load Position
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* STEP 3: Active Loan Position -> Option to Add / Manage Protection */}
      {/* ================================================================= */}
      {currentStep === 3 && position && (
        <div className="space-y-5">
          {/* Active Loan Summary Card */}
          <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-6 sm:p-7 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-xs text-zinc-400 font-mono">
                  {isMorpho ? 'Morpho Blue' : isAave ? 'Aave v3' : 'Maker ETH-A'} · Position #
                  {position.numericId.toString()}
                </div>
                <div className="text-2xl font-semibold text-white font-mono mt-1">
                  {Number(
                    formatUnits(position.collateralAmount, 18)
                  ).toFixed(3)}{' '}
                  {collateralSymbol}{' '}
                  <span className="text-sm font-normal text-zinc-400">
                    ($
                    {Number(
                      formatUnits(position.collateralValueWad, loanDecimals)
                    ).toLocaleString(undefined, { maximumFractionDigits: 0 })}
                    )
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {position.isEncumbered ? (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    <Lock className="w-3.5 h-3.5" /> Protected (
                    {STATUS_LABELS[position.protectionStatus] ?? 'ACTIVE'})
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-zinc-800 text-zinc-300">
                    <Unlock className="w-3.5 h-3.5" /> Active · Unprotected
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 p-4 rounded-xl bg-zinc-900/70 border border-zinc-800/70 text-xs">
              <div>
                <div className="text-zinc-500">Current Debt</div>
                <div className="font-mono text-sm font-semibold text-white mt-0.5">
                  {Number(
                    formatUnits(position.debtWad, loanDecimals)
                  ).toLocaleString(undefined, { maximumFractionDigits: 2 })}{' '}
                  {loanSymbol}
                </div>
              </div>
              <div>
                <div className="text-zinc-500">Health Factor</div>
                <div
                  className={`font-mono text-sm font-semibold mt-0.5 ${
                    hf < 1.25
                      ? 'text-rose-400'
                      : hf < 1.5
                        ? 'text-amber-300'
                        : 'text-emerald-400'
                  }`}
                >
                  {Number.isFinite(hf) ? `${hf.toFixed(2)}x` : '∞'}
                </div>
              </div>
              <div>
                <div className="text-zinc-500">Max Safe Re-Borrow</div>
                <div className="font-mono text-sm font-semibold text-zinc-200 mt-0.5">
                  {Number(
                    formatUnits(position.maxSafeBorrowWad, loanDecimals)
                  ).toLocaleString(undefined, { maximumFractionDigits: 0 })}{' '}
                  {loanSymbol}
                </div>
              </div>
            </div>

            {/* Unprotected: Explicit Option to Add Protection (now or later) */}
            {!position.isEncumbered && !showProtectionForm && (
              <div className="pt-2 border-t border-zinc-800/80 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-zinc-400">
                  Your loan is active. Ready to add liquidation protection?
                </div>
                <div className="flex items-center gap-2">
                  {isMaker && (
                    <button
                      disabled={!!busy}
                      onClick={handleReclaimMakerCdp}
                      className="px-3.5 py-2 rounded-xl text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                    >
                      Reclaim CDP
                    </button>
                  )}
                  <button
                    onClick={() => setShowProtectionForm(true)}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer"
                  >
                    <ShieldPlus className="w-4 h-4" />
                    Add Protection
                  </button>
                </div>
              </div>
            )}

            {/* Unprotected: Expanded Add Protection Form */}
            {!position.isEncumbered && showProtectionForm && (
              <div className="space-y-4 pt-3 border-t border-zinc-800/80">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-white">
                    Configure Liquidation Protection
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      onClick={() => setFundingModel('instant')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs cursor-pointer ${
                        fundingModel === 'instant'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-zinc-900 text-zinc-400'
                      }`}
                    >
                      <Zap className="w-3 h-3" /> Instant Pool
                    </button>
                    <button
                      onClick={() => setFundingModel('fok')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs cursor-pointer ${
                        fundingModel === 'fok'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-zinc-900 text-zinc-400'
                      }`}
                    >
                      <Target className="w-3 h-3" /> Fill-or-Kill
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">
                      Coverage ({loanSymbol})
                    </label>
                    <input
                      type="number"
                      value={coverageInput}
                      onChange={(e) => setCoverageInput(e.target.value)}
                      className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-sm font-mono text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">
                      Duration (Days)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={90}
                      value={durationDays}
                      onChange={(e) =>
                        setDurationDays(
                          Math.max(1, Number(e.target.value) || 1)
                        )
                      }
                      className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-sm font-mono text-white"
                    />
                  </div>
                  {fundingModel === 'instant' ? (
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1">
                        On-Chain Quote Fee
                      </label>
                      <div className="bg-zinc-900/70 border border-zinc-800 rounded-xl px-3 py-2 text-sm font-mono">
                        {quote ? (
                          quote.eligible ? (
                            <span className="text-emerald-400">
                              {Number(
                                formatUnits(quote.feeAmount, loanDecimals)
                              ).toFixed(2)}{' '}
                              {loanSymbol}
                            </span>
                          ) : (
                            <span className="text-rose-400 text-xs">
                              {quote.reason || 'INELIGIBLE'}
                            </span>
                          )
                        ) : (
                          <span className="text-zinc-500">—</span>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1">
                        FOK Fee ({loanSymbol})
                      </label>
                      <input
                        type="number"
                        value={fokFeeInput}
                        onChange={(e) => setFokFeeInput(e.target.value)}
                        className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-sm font-mono text-white"
                      />
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap gap-2.5">
                  <button
                    disabled={
                      !!busy ||
                      (fundingModel === 'instant' &&
                        (!quote || !quote.eligible))
                    }
                    onClick={handleActivateProtection}
                    className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white transition cursor-pointer"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    {busy
                      ? busy
                      : fundingModel === 'instant'
                        ? 'Approve Fee & Activate Protection'
                        : 'Approve Fee & Publish FOK Intent'}
                  </button>
                  <button
                    onClick={() => setShowProtectionForm(false)}
                    className="px-4 py-2.5 rounded-xl text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-300 cursor-pointer"
                  >
                    Maybe Later
                  </button>
                </div>
              </div>
            )}

            {/* Protected: Active Protection Management */}
            {position.isEncumbered && (
              <div className="flex flex-wrap gap-2.5 pt-3 border-t border-zinc-800/80">
                <button
                  disabled={!!busy}
                  onClick={handleEarlyRepay}
                  className="flex-1 py-2.5 px-4 rounded-xl text-sm font-medium bg-zinc-800 hover:bg-zinc-700 text-white cursor-pointer"
                >
                  Early Repay (
                  {Number(
                    formatUnits(position.protectionCoverage, loanDecimals)
                  ).toLocaleString()}{' '}
                  {loanSymbol})
                </button>
                <button
                  disabled={!!busy}
                  onClick={handleSettle}
                  className="flex-1 py-2.5 px-4 rounded-xl text-sm font-semibold bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
                >
                  Settle at Expiry
                </button>
                {chainId === 31337 && (
                  <button
                    disabled={!!busy}
                    onClick={() => handleAnvilWarp(durationDays)}
                    className="inline-flex items-center gap-1.5 py-2.5 px-3.5 rounded-xl text-xs font-medium bg-amber-500/15 border border-amber-500/30 text-amber-300 hover:bg-amber-500/25 cursor-pointer"
                  >
                    <FastForward className="w-3.5 h-3.5" />
                    Anvil +{durationDays}d
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex justify-end">
            <button
              onClick={() => {
                setPosition(null);
                setPathChoice('choose');
                setShowProtectionForm(false);
              }}
              className="text-xs text-zinc-400 hover:text-white cursor-pointer"
            >
              ← Switch or Open Another Loan Position
            </button>
          </div>
        </div>
      )}

      {/* On-Chain Tx Feed */}
      {txLogs.length > 0 && (
        <div className="bg-[#12141a] border border-zinc-800/80 rounded-2xl p-5 space-y-2.5">
          <div className="text-xs font-semibold text-zinc-300">
            On-Chain Transaction Log
          </div>
          {txLogs.map((item) => (
            <div
              key={item.id}
              className="flex items-center justify-between gap-3 text-xs p-2.5 rounded-lg bg-zinc-900/70 border border-zinc-800/70"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  {item.status === 'confirmed' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : item.status === 'error' ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5 text-indigo-400 animate-spin shrink-0" />
                  )}
                  <span className="font-medium text-white truncate">
                    {item.label}
                  </span>
                </div>
                {item.detail && (
                  <div className="text-[11px] text-zinc-400 mt-0.5 break-all">
                    {item.detail}
                  </div>
                )}
              </div>
              {item.hash && (
                <a
                  href={
                    chainId === 1
                      ? `https://etherscan.io/tx/${item.hash}`
                      : undefined
                  }
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-[11px] text-indigo-400 hover:underline inline-flex items-center gap-1 shrink-0"
                >
                  {item.hash.slice(0, 8)}…{item.hash.slice(-6)}
                  {chainId === 1 && <ExternalLink className="w-3 h-3" />}
                </a>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
