export const ERC20_ABI = [
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'allowance',
    stateMutability: 'view',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
    ],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'approve',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
  {
    type: 'function',
    name: 'decimals',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint8' }],
  },
  {
    type: 'function',
    name: 'symbol',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'string' }],
  },
] as const;

export const TAP3P_HUB_ABI = [
  {
    type: 'function',
    name: 'activateInstantProtection',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'adapter', type: 'address' },
      { name: 'positionId', type: 'bytes32' },
      { name: 'pool', type: 'address' },
      { name: 'coverage', type: 'uint256' },
      { name: 'durationDays', type: 'uint32' },
    ],
    outputs: [{ name: 'protectionId', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'createFokIntent',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'adapter', type: 'address' },
      { name: 'positionId', type: 'bytes32' },
      { name: 'coverage', type: 'uint256' },
      { name: 'durationDays', type: 'uint32' },
      { name: 'totalFee', type: 'uint256' },
      { name: 'fundingDeadline', type: 'uint64' },
    ],
    outputs: [{ name: 'protectionId', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'fundFokIntent',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'protectionId', type: 'uint256' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'killExpiredFokIntent',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'protectionId', type: 'uint256' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'earlyRepay',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'protectionId', type: 'uint256' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'settle',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'protectionId', type: 'uint256' },
      { name: 'minSwapOut', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'activeProtectionForPosition',
    stateMutability: 'view',
    inputs: [
      { name: 'adapter', type: 'address' },
      { name: 'positionId', type: 'bytes32' },
    ],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'protections',
    stateMutability: 'view',
    inputs: [{ name: 'id', type: 'uint256' }],
    outputs: [
      { name: 'id', type: 'uint256' },
      { name: 'borrower', type: 'address' },
      { name: 'adapter', type: 'address' },
      { name: 'positionId', type: 'bytes32' },
      { name: 'stablecoin', type: 'address' },
      { name: 'model', type: 'uint8' },
      { name: 'status', type: 'uint8' },
      { name: 'pool', type: 'address' },
      { name: 'targetCoverage', type: 'uint256' },
      { name: 'filledAmount', type: 'uint256' },
      { name: 'totalFee', type: 'uint256' },
      { name: 'durationDays', type: 'uint32' },
      { name: 'fundingDeadline', type: 'uint64' },
      { name: 'activatedAt', type: 'uint64' },
      { name: 'expiresAt', type: 'uint64' },
      { name: 'principalRecovered', type: 'uint256' },
    ],
  },
] as const;

export const POSITION_STATE_COMPONENTS = [
  { name: 'owner', type: 'address' },
  { name: 'collateralToken', type: 'address' },
  { name: 'stablecoin', type: 'address' },
  { name: 'collateralAmount', type: 'uint256' },
  { name: 'collateralValueWad', type: 'uint256' },
  { name: 'debtWad', type: 'uint256' },
  { name: 'lltvWad', type: 'uint256' },
  { name: 'maxSafeBorrowWad', type: 'uint256' },
  { name: 'isEncumbered', type: 'bool' },
] as const;

export const MAKER_ADAPTER_ABI = [
  {
    type: 'function',
    name: 'openCdp',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'ilk', type: 'bytes32' }],
    outputs: [
      { name: 'cdpId', type: 'uint256' },
      { name: 'positionId', type: 'bytes32' },
    ],
  },
  {
    type: 'function',
    name: 'importCdp',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'cdpId', type: 'uint256' }],
    outputs: [{ name: 'positionId', type: 'bytes32' }],
  },
  {
    type: 'function',
    name: 'reclaimCdp',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'cdpId', type: 'uint256' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'depositCollateral',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'cdpId', type: 'uint256' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'withdrawCollateral',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'cdpId', type: 'uint256' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'borrowUserDai',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'cdpId', type: 'uint256' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'repayUserDebt',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'cdpId', type: 'uint256' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'execute',
    stateMutability: 'payable',
    inputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'target', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'data', type: 'bytes' },
    ],
    outputs: [{ name: 'result', type: 'bytes' }],
  },
  {
    type: 'function',
    name: 'cdpVault',
    stateMutability: 'view',
    inputs: [{ name: 'cdpId', type: 'uint256' }],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function',
    name: 'getPositionState',
    stateMutability: 'view',
    inputs: [{ name: 'positionId', type: 'bytes32' }],
    outputs: [
      {
        name: 'st',
        type: 'tuple',
        components: POSITION_STATE_COMPONENTS,
      },
    ],
  },
  {
    type: 'function',
    name: 'verifyEncumbranceReady',
    stateMutability: 'view',
    inputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: '_hub', type: 'address' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
] as const;

const MARKET_PARAMS_COMPONENTS = [
  { name: 'loanToken', type: 'address' },
  { name: 'collateralToken', type: 'address' },
  { name: 'oracle', type: 'address' },
  { name: 'irm', type: 'address' },
  { name: 'lltv', type: 'uint256' },
] as const;

export const MORPHO_ADAPTER_ABI = [
  {
    type: 'function',
    name: 'openPosition',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'mp', type: 'tuple', components: MARKET_PARAMS_COMPONENTS }],
    outputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'vault', type: 'address' },
    ],
  },
  {
    type: 'function',
    name: 'migratePosition',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'mp', type: 'tuple', components: MARKET_PARAMS_COMPONENTS }],
    outputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'vault', type: 'address' },
    ],
  },
  {
    type: 'function',
    name: 'supplyCollateral',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'withdrawCollateral',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'borrowUser',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'repayUserDebt',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'execute',
    stateMutability: 'payable',
    inputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'target', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'data', type: 'bytes' },
    ],
    outputs: [{ name: 'result', type: 'bytes' }],
  },
  {
    type: 'function',
    name: 'cdpVault',
    stateMutability: 'view',
    inputs: [{ name: 'cdpId', type: 'uint256' }],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function',
    name: 'getPositionState',
    stateMutability: 'view',
    inputs: [{ name: 'positionId', type: 'bytes32' }],
    outputs: [
      {
        name: 'st',
        type: 'tuple',
        components: POSITION_STATE_COMPONENTS,
      },
    ],
  },
  {
    type: 'function',
    name: 'execute',
    stateMutability: 'payable',
    inputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'target', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'data', type: 'bytes' },
    ],
    outputs: [{ name: 'result', type: 'bytes' }],
  },
  {
    type: 'function',
    name: 'nextPositionNonce',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;

export const UNDERWRITER_POOL_ABI = [
  {
    type: 'function',
    name: 'quote',
    stateMutability: 'view',
    inputs: [
      { name: 'adapter', type: 'address' },
      { name: 'positionId', type: 'bytes32' },
      { name: 'coverage', type: 'uint256' },
      { name: 'durationDays', type: 'uint32' },
    ],
    outputs: [
      { name: 'eligible', type: 'bool' },
      { name: 'feeRateWad', type: 'uint256' },
      { name: 'feeAmount', type: 'uint256' },
      { name: 'reason', type: 'string' },
    ],
  },
  {
    type: 'function',
    name: 'idleLiquidity',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'deployedLiquidity',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'totalAssets',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;

export const CDP_MANAGER_ABI = [
  {
    type: 'function',
    name: 'cdpAllow',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'cdp', type: 'uint256' },
      { name: 'usr', type: 'address' },
      { name: 'ok', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'owns',
    stateMutability: 'view',
    inputs: [{ name: 'cdp', type: 'uint256' }],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function',
    name: 'cdpi',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;

export const VAT_ABI = [
  {
    type: 'function',
    name: 'ilks',
    stateMutability: 'view',
    inputs: [{ name: 'ilk', type: 'bytes32' }],
    outputs: [
      { name: 'Art', type: 'uint256' },
      { name: 'rate', type: 'uint256' },
      { name: 'spot', type: 'uint256' },
      { name: 'line', type: 'uint256' },
      { name: 'dust', type: 'uint256' },
    ],
  },
] as const;

export const SPOTTER_ABI = [
  {
    type: 'function',
    name: 'ilks',
    stateMutability: 'view',
    inputs: [{ name: 'ilk', type: 'bytes32' }],
    outputs: [
      { name: 'pip', type: 'address' },
      { name: 'mat', type: 'uint256' },
    ],
  },
] as const;

export const MORPHO_BLUE_ABI = [
  {
    type: 'function',
    name: 'idToMarketParams',
    stateMutability: 'view',
    inputs: [{ name: 'id', type: 'bytes32' }],
    outputs: [
      { name: 'loanToken', type: 'address' },
      { name: 'collateralToken', type: 'address' },
      { name: 'oracle', type: 'address' },
      { name: 'irm', type: 'address' },
      { name: 'lltv', type: 'uint256' },
    ],
  },
  {
    type: 'function',
    name: 'market',
    stateMutability: 'view',
    inputs: [{ name: 'id', type: 'bytes32' }],
    outputs: [
      { name: 'totalSupplyAssets', type: 'uint128' },
      { name: 'totalSupplyShares', type: 'uint128' },
      { name: 'totalBorrowAssets', type: 'uint128' },
      { name: 'totalBorrowShares', type: 'uint128' },
      { name: 'lastUpdate', type: 'uint128' },
      { name: 'fee', type: 'uint128' },
    ],
  },
  {
    type: 'function',
    name: 'position',
    stateMutability: 'view',
    inputs: [
      { name: 'id', type: 'bytes32' },
      { name: 'user', type: 'address' },
    ],
    outputs: [
      { name: 'supplyShares', type: 'uint256' },
      { name: 'borrowShares', type: 'uint128' },
      { name: 'collateral', type: 'uint128' },
    ],
  },
  {
    type: 'function',
    name: 'setAuthorization',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'authorized', type: 'address' },
      { name: 'newIsAuthorized', type: 'bool' },
    ],
    outputs: [],
  },
] as const;

export const MORPHO_ORACLE_ABI = [
  {
    type: 'function',
    name: 'price',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;

export const AAVE_ADAPTER_ABI = [
  {
    type: 'function',
    name: 'openPosition',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'collateralToken', type: 'address' },
      { name: 'stablecoin', type: 'address' },
    ],
    outputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'vault', type: 'address' },
    ],
  },
  {
    type: 'function',
    name: 'supplyCollateral',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'withdrawCollateral',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'borrowUser',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'repayUserDebt',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'execute',
    stateMutability: 'payable',
    inputs: [
      { name: 'positionId', type: 'bytes32' },
      { name: 'target', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'data', type: 'bytes' },
    ],
    outputs: [{ name: 'result', type: 'bytes' }],
  },
  {
    type: 'function',
    name: 'getPositionState',
    stateMutability: 'view',
    inputs: [{ name: 'positionId', type: 'bytes32' }],
    outputs: [
      {
        name: 'st',
        type: 'tuple',
        components: POSITION_STATE_COMPONENTS,
      },
    ],
  },
  {
    type: 'function',
    name: 'nextPositionNonce',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;
