// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "../interfaces/IERC20.sol";
import {ILendingAdapter} from "../interfaces/ILendingAdapter.sol";
import {IAaveV3DataProvider, IAaveV3Oracle, IAaveV3Pool} from "../interfaces/IAaveV3.sol";
import {WadMath} from "../libraries/WadMath.sol";

/// @title AavePositionVault
/// @notice Minimal isolated custody contract that owns a single borrower's Aave v3 position
///         (holding its aTokens and variable debt exclusively). Only AaveAdapter can execute
///         calls through it, preventing borrowers from bypassing encumbrance locks on Aave v3.
contract AavePositionVault {
    address public immutable adapter;

    error OnlyAdapter();

    modifier onlyAdapter() {
        if (msg.sender != adapter) revert OnlyAdapter();
        _;
    }

    constructor() {
        adapter = msg.sender;
    }

    receive() external payable {}

    /// @notice Executes a call as this isolated Aave position vault (callable exclusively by AaveAdapter).
    function execute(address target, uint256 value, bytes calldata data)
        external
        payable
        onlyAdapter
        returns (bytes memory result)
    {
        (bool ok, bytes memory ret) = target.call{value: value}(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
        return ret;
    }
}

/// @title AaveAdapter
/// @notice Protocol adapter connecting Tap3pHub to Aave v3 for NEW loans only.
///         Each loan is opened in its own isolated AavePositionVault contract (due to Aave v3's
///         account-level cross-collateralization). When protection is inactive, the borrower can
///         call arbitrary Aave operations via `execute(...)`; when protection is active, all
///         mutating operations (borrow, repay, withdraw, execute) are strictly blocked.
contract AaveAdapter is ILendingAdapter {
    using WadMath for uint256;

    uint256 public constant WAD = 1e18;
    uint256 public constant HF_SAFE_WAD = 1.05e18; // 1.05x minimum post-reborrow Health Factor
    uint256 public constant VARIABLE_RATE_MODE = 2;

    struct PositionRecord {
        address borrower;
        address vault;
        address collateralToken;
        address stablecoin;
        uint8 collateralDecimals;
        uint8 stablecoinDecimals;
        bool exists;
    }

    address public immutable hub;
    address public owner;
    IAaveV3Pool public immutable aavePool;
    IAaveV3Oracle public immutable oracle;
    IAaveV3DataProvider public immutable dataProvider;

    uint256 public nextPositionNonce = 1;
    mapping(bytes32 => PositionRecord) public positions;
    mapping(bytes32 => bool) public encumbered;

    event PositionOpened(
        bytes32 indexed positionId,
        address indexed borrower,
        address indexed collateralToken,
        address stablecoin,
        address vault
    );
    event PositionExecuted(bytes32 indexed positionId, address indexed target, bytes4 selector);
    event EncumbranceChanged(bytes32 indexed positionId, bool encumbered);

    error OnlyOwner();
    error OnlyHub();
    error OnlyPositionOwner();
    error PositionNotFound();
    error PositionEncumbered();
    error InvalidReserve();
    error InvalidStablecoin();
    error InvalidAmount();
    error InvalidTarget();

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    modifier onlyHub() {
        if (msg.sender != hub) revert OnlyHub();
        _;
    }

    modifier onlyPositionOwner(bytes32 positionId) {
        if (!positions[positionId].exists) revert PositionNotFound();
        if (positions[positionId].borrower != msg.sender) revert OnlyPositionOwner();
        _;
    }

    modifier whenNotEncumbered(bytes32 positionId) {
        if (encumbered[positionId]) revert PositionEncumbered();
        _;
    }

    constructor(
        address _hub,
        address _owner,
        address _aavePool,
        address _oracle,
        address _dataProvider
    ) {
        hub = _hub;
        owner = _owner;
        aavePool = IAaveV3Pool(_aavePool);
        oracle = IAaveV3Oracle(_oracle);
        dataProvider = IAaveV3DataProvider(_dataProvider);
    }

    // -------------------------------------------------------------------------
    // New Loan Position Lifecycle (New Loans Only — Isolated AavePositionVault)
    // -------------------------------------------------------------------------

    /// @notice Opens a new isolated Aave v3 loan position owned by a fresh AavePositionVault.
    function openPosition(address collateralToken, address stablecoin)
        external
        returns (bytes32 positionId, address vault)
    {
        if (collateralToken == address(0) || stablecoin == address(0) || collateralToken == stablecoin) {
            revert InvalidReserve();
        }
        (uint256 collDec,,,,, bool collEnabled,,, bool collActive, bool collFrozen) =
            dataProvider.getReserveConfigurationData(collateralToken);
        (uint256 stableDec,,,,,, bool borrowEnabled,, bool stableActive, bool stableFrozen) =
            dataProvider.getReserveConfigurationData(stablecoin);

        if (!collActive || collFrozen || !collEnabled) revert InvalidReserve();
        if (!stableActive || stableFrozen || !borrowEnabled) revert InvalidReserve();

        vault = address(new AavePositionVault());
        positionId = bytes32(nextPositionNonce++);

        positions[positionId] = PositionRecord({
            borrower: msg.sender,
            vault: vault,
            collateralToken: collateralToken,
            stablecoin: stablecoin,
            collateralDecimals: uint8(collDec),
            stablecoinDecimals: uint8(stableDec),
            exists: true
        });

        emit PositionOpened(positionId, msg.sender, collateralToken, stablecoin, vault);
    }

    /// @notice Single generic entrypoint allowing the borrower to execute arbitrary protocol calls
    ///         (borrow, repay, claim incentives, manage collateral, etc.) directly from their
    ///         isolated AavePositionVault whenever protection is INACTIVE.
    function execute(bytes32 positionId, address target, uint256 value, bytes calldata data)
        external
        payable
        onlyPositionOwner(positionId)
        whenNotEncumbered(positionId)
        returns (bytes memory result)
    {
        if (target == address(0) || target == address(this)) revert InvalidTarget();
        PositionRecord storage rec = positions[positionId];

        result = AavePositionVault(payable(rec.vault)).execute{value: msg.value}(target, value, data);

        bytes4 selector = data.length >= 4 ? bytes4(data[:4]) : bytes4(0);
        emit PositionExecuted(positionId, target, selector);
    }

    /// @notice Borrower supplies collateral into their isolated Aave v3 vault (allowed even while protected).
    function supplyCollateral(bytes32 positionId, uint256 amount) external onlyPositionOwner(positionId) {
        if (amount == 0) revert InvalidAmount();
        PositionRecord storage rec = positions[positionId];

        WadMath.safeTransferFrom(rec.collateralToken, msg.sender, address(this), amount);
        WadMath.safeApprove(rec.collateralToken, address(aavePool), amount);
        aavePool.supply(rec.collateralToken, amount, rec.vault, 0);
    }

    /// @notice Borrower withdraws collateral (strictly blocked while protected by tap3p).
    function withdrawCollateral(bytes32 positionId, uint256 amount)
        external
        onlyPositionOwner(positionId)
        whenNotEncumbered(positionId)
    {
        if (amount == 0) revert InvalidAmount();
        PositionRecord storage rec = positions[positionId];

        AavePositionVault(payable(rec.vault)).execute(
            address(aavePool), 0, abi.encodeCall(IAaveV3Pool.withdraw, (rec.collateralToken, amount, msg.sender))
        );
    }

    /// @notice Borrower draws variable-rate stablecoin debt (strictly blocked while protected by tap3p).
    function borrowUser(bytes32 positionId, uint256 amount)
        external
        onlyPositionOwner(positionId)
        whenNotEncumbered(positionId)
    {
        if (amount == 0) revert InvalidAmount();
        PositionRecord storage rec = positions[positionId];

        AavePositionVault(payable(rec.vault)).execute(
            address(aavePool),
            0,
            abi.encodeCall(IAaveV3Pool.borrow, (rec.stablecoin, amount, VARIABLE_RATE_MODE, 0, rec.vault))
        );
        AavePositionVault(payable(rec.vault)).execute(
            rec.stablecoin, 0, abi.encodeCall(IERC20.transfer, (msg.sender, amount))
        );
    }

    /// @notice Borrower repays debt directly (blocked while protected; use Tap3pHub.earlyRepay instead).
    function repayUserDebt(bytes32 positionId, uint256 amount)
        external
        onlyPositionOwner(positionId)
        whenNotEncumbered(positionId)
    {
        if (amount == 0) revert InvalidAmount();
        _repayInternal(positionId, msg.sender, amount);
    }

    // -------------------------------------------------------------------------
    // ILendingAdapter Implementation (Called by Tap3pHub)
    // -------------------------------------------------------------------------

    function protocolName() external pure override returns (string memory) {
        return "AaveV3";
    }

    function verifyEncumbranceReady(bytes32 positionId, address _hub) external view override returns (bool) {
        PositionRecord storage rec = positions[positionId];
        return _hub == hub && rec.exists && rec.borrower != address(0) && rec.vault != address(0);
    }

    function setEncumbered(bytes32 positionId, bool _encumbered) external override onlyHub {
        if (!positions[positionId].exists) revert PositionNotFound();
        encumbered[positionId] = _encumbered;
        emit EncumbranceChanged(positionId, _encumbered);
    }

    function getPositionState(bytes32 positionId) public view override returns (PositionState memory st) {
        PositionRecord storage rec = positions[positionId];
        if (!rec.exists) return st;

        (address aCollateral,,) = dataProvider.getReserveTokensAddresses(rec.collateralToken);
        (address aStable,, address varDebtStable) = dataProvider.getReserveTokensAddresses(rec.stablecoin);
        (,, uint256 liqThresholdBps,,,,,,,) = dataProvider.getReserveConfigurationData(rec.collateralToken);

        uint256 collateralAmount = IERC20(aCollateral).balanceOf(rec.vault);
        uint256 debtAmount = IERC20(varDebtStable).balanceOf(rec.vault);

        uint256 collPriceBase = oracle.getAssetPrice(rec.collateralToken);
        uint256 stablePriceBase = oracle.getAssetPrice(rec.stablecoin);

        uint256 collUnit = 10 ** uint256(rec.collateralDecimals);
        uint256 stableUnit = 10 ** uint256(rec.stablecoinDecimals);

        // Collateral value denominated in stablecoin units
        uint256 collateralValueInStable = stablePriceBase > 0
            ? (collateralAmount * collPriceBase * stableUnit) / (stablePriceBase * collUnit)
            : 0;

        // Aave liquidationThreshold is in bps (e.g., 8300 => 0.83e18)
        uint256 lltvWad = liqThresholdBps * 1e14;

        uint256 collateralWeighted = collateralValueInStable.mulWad(lltvWad);
        uint256 maxSafeTotalDebt = (collateralWeighted * WAD) / HF_SAFE_WAD;
        uint256 maxSafeBorrow = maxSafeTotalDebt > debtAmount ? maxSafeTotalDebt - debtAmount : 0;

        // Bound by available idle liquidity in the Aave v3 reserve
        uint256 availableLiquidity = IERC20(rec.stablecoin).balanceOf(aStable);
        if (maxSafeBorrow > availableLiquidity) {
            maxSafeBorrow = availableLiquidity;
        }

        st = PositionState({
            owner: rec.borrower,
            collateralToken: rec.collateralToken,
            stablecoin: rec.stablecoin,
            collateralAmount: collateralAmount,
            collateralValueWad: collateralValueInStable,
            debtWad: debtAmount,
            lltvWad: lltvWad,
            maxSafeBorrowWad: maxSafeBorrow,
            isEncumbered: encumbered[positionId]
        });
    }

    function repayDebt(bytes32 positionId, address stablecoin, uint256 amount)
        external
        override
        onlyHub
        returns (uint256 repaid)
    {
        PositionRecord storage rec = positions[positionId];
        if (!rec.exists) revert PositionNotFound();
        if (stablecoin != rec.stablecoin) revert InvalidStablecoin();
        return _repayInternal(positionId, msg.sender, amount);
    }

    function borrowDebt(bytes32 positionId, address stablecoin, uint256 amount, address recipient)
        external
        override
        onlyHub
        returns (uint256 borrowed)
    {
        PositionRecord storage rec = positions[positionId];
        if (!rec.exists) revert PositionNotFound();
        if (stablecoin != rec.stablecoin) revert InvalidStablecoin();

        PositionState memory st = getPositionState(positionId);
        borrowed = amount > st.maxSafeBorrowWad ? st.maxSafeBorrowWad : amount;
        if (borrowed == 0) return 0;

        AavePositionVault(payable(rec.vault)).execute(
            address(aavePool),
            0,
            abi.encodeCall(IAaveV3Pool.borrow, (rec.stablecoin, borrowed, VARIABLE_RATE_MODE, 0, rec.vault))
        );
        AavePositionVault(payable(rec.vault)).execute(
            rec.stablecoin, 0, abi.encodeCall(IERC20.transfer, (recipient, borrowed))
        );
    }

    function seizeCollateral(bytes32 positionId, uint256 maxCollateralAmount, address recipient)
        external
        override
        onlyHub
        returns (address collateralToken, uint256 seized)
    {
        PositionRecord storage rec = positions[positionId];
        if (!rec.exists) revert PositionNotFound();

        collateralToken = rec.collateralToken;
        (address aCollateral,,) = dataProvider.getReserveTokensAddresses(rec.collateralToken);
        (,, address varDebtStable) = dataProvider.getReserveTokensAddresses(rec.stablecoin);
        (,, uint256 liqThresholdBps,,,,,,,) = dataProvider.getReserveConfigurationData(rec.collateralToken);

        uint256 collateralAmount = IERC20(aCollateral).balanceOf(rec.vault);
        if (collateralAmount == 0) return (collateralToken, 0);

        uint256 debtAmount = IERC20(varDebtStable).balanceOf(rec.vault);
        uint256 collPriceBase = oracle.getAssetPrice(rec.collateralToken);
        uint256 stablePriceBase = oracle.getAssetPrice(rec.stablecoin);
        uint256 lltvWad = liqThresholdBps * 1e14;

        uint256 minCollateralRequired = 0;
        if (debtAmount > 0 && collPriceBase > 0 && lltvWad > 0) {
            uint256 collUnit = 10 ** uint256(rec.collateralDecimals);
            uint256 stableUnit = 10 ** uint256(rec.stablecoinDecimals);
            uint256 minValueInStable = (debtAmount * HF_SAFE_WAD + lltvWad - 1) / lltvWad;
            uint256 denom = collPriceBase * stableUnit;
            minCollateralRequired = (minValueInStable * stablePriceBase * collUnit + denom - 1) / denom;
        }

        if (collateralAmount <= minCollateralRequired) return (collateralToken, 0);

        uint256 freeable = collateralAmount - minCollateralRequired;
        seized = maxCollateralAmount < freeable ? maxCollateralAmount : freeable;
        if (seized == 0) return (collateralToken, 0);

        AavePositionVault(payable(rec.vault)).execute(
            address(aavePool), 0, abi.encodeCall(IAaveV3Pool.withdraw, (rec.collateralToken, seized, recipient))
        );
    }

    // -------------------------------------------------------------------------
    // Internal Helper
    // -------------------------------------------------------------------------

    function _repayInternal(bytes32 positionId, address payer, uint256 amount) internal returns (uint256 repaid) {
        PositionRecord storage rec = positions[positionId];
        (,, address varDebtStable) = dataProvider.getReserveTokensAddresses(rec.stablecoin);
        uint256 currentDebt = IERC20(varDebtStable).balanceOf(rec.vault);

        repaid = amount > currentDebt ? currentDebt : amount;
        if (repaid == 0) return 0;

        WadMath.safeTransferFrom(rec.stablecoin, payer, address(this), repaid);
        WadMath.safeApprove(rec.stablecoin, address(aavePool), repaid);
        repaid = aavePool.repay(rec.stablecoin, repaid, VARIABLE_RATE_MODE, rec.vault);
    }
}
