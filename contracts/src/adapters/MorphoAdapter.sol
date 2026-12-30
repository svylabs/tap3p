// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ILendingAdapter} from "../interfaces/ILendingAdapter.sol";
import {IMorpho, IMorphoFlashLoanCallback, IMorphoOracle, MarketParams} from "../interfaces/IMorpho.sol";
import {WadMath} from "../libraries/WadMath.sol";

/// @title MorphoPositionVault
/// @notice Minimal isolated custody vault holding a single borrower's Morpho Blue position.
///         Authorizes ONLY MorphoAdapter on Morpho Blue, preventing the borrower or any external
///         address from bypassing encumbrance locks directly on Morpho Blue.
contract MorphoPositionVault {
    address public immutable adapter;

    error OnlyAdapter();

    modifier onlyAdapter() {
        if (msg.sender != adapter) revert OnlyAdapter();
        _;
    }

    constructor(address morpho) {
        adapter = msg.sender;
        IMorpho(morpho).setAuthorization(msg.sender, true);
    }

    receive() external payable {}

    /// @notice Executes a call as this isolated Morpho position vault (callable exclusively by MorphoAdapter).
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

/// @title MorphoAdapter
/// @notice Protocol adapter connecting Tap3pHub to Morpho Blue isolated lending markets.
///         Each borrower position is held in a dedicated MorphoPositionVault controlled exclusively
///         by this adapter, enforcing strict encumbrance during active protection windows.
contract MorphoAdapter is ILendingAdapter, IMorphoFlashLoanCallback {
    using WadMath for uint256;

    uint256 public constant WAD = 1e18;
    uint256 public constant ORACLE_PRICE_SCALE = 1e36;
    uint256 public constant HF_SAFE_WAD = 1.05e18; // 1.05x minimum post-reborrow Health Factor
    uint256 internal constant VIRTUAL_SHARES = 1e6;
    uint256 internal constant VIRTUAL_ASSETS = 1;

    struct PositionRecord {
        address borrower;
        address vault;
        bytes32 marketId;
        MarketParams marketParams;
        bool exists;
    }

    address public immutable hub;
    address public owner;
    IMorpho public immutable morpho;

    uint256 public nextPositionNonce = 1;
    mapping(bytes32 => PositionRecord) public positions;
    mapping(bytes32 => bool) public encumbered;

    // Transient flash-loan context for atomic migratePosition()
    bool private _inMigration;

    event PositionOpened(
        bytes32 indexed positionId, address indexed borrower, bytes32 indexed marketId, address vault
    );
    event PositionMigrated(
        bytes32 indexed positionId,
        address indexed borrower,
        bytes32 indexed marketId,
        address vault,
        uint256 collateral,
        uint256 debtAssets
    );
    event PositionExecuted(bytes32 indexed positionId, address indexed target, bytes4 selector);
    event EncumbranceChanged(bytes32 indexed positionId, bool encumbered);

    error OnlyOwner();
    error OnlyHub();
    error OnlyMorpho();
    error OnlyPositionOwner();
    error PositionNotFound();
    error PositionEncumbered();
    error InvalidMarket();
    error InvalidStablecoin();
    error InvalidAmount();
    error InvalidFlashLoanContext();
    error InvalidTarget();
    error CustodyInvariantViolated();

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

    constructor(address _hub, address _owner, address _morpho) {
        hub = _hub;
        owner = _owner;
        morpho = IMorpho(_morpho);
    }

    function computeMarketId(MarketParams memory mp) public pure returns (bytes32) {
        return keccak256(abi.encode(mp));
    }

    // -------------------------------------------------------------------------
    // Borrower Position Lifecycle (Custodied by MorphoPositionVault)
    // -------------------------------------------------------------------------

    /// @notice Opens a new Morpho Blue position in a dedicated custodial vault so it can be protected by tap3p.
    function openPosition(MarketParams calldata mp) external returns (bytes32 positionId, address vault) {
        bytes32 marketId = computeMarketId(mp);
        (,,,, uint128 lastUpdate,) = morpho.market(marketId);
        if (lastUpdate == 0) revert InvalidMarket();

        vault = address(new MorphoPositionVault(address(morpho)));
        positionId = bytes32(nextPositionNonce++);

        positions[positionId] = PositionRecord({
            borrower: msg.sender,
            vault: vault,
            marketId: marketId,
            marketParams: mp,
            exists: true
        });

        emit PositionOpened(positionId, msg.sender, marketId, vault);
    }

    /// @notice Atomically migrates an existing Morpho Blue position owned by `msg.sender` into a
    ///         dedicated MorphoPositionVault using Morpho Blue's zero-fee flash loan.
    /// @dev Caller must have called `morpho.setAuthorization(address(morphoAdapter), true)` beforehand.
    function migratePosition(MarketParams calldata mp) external returns (bytes32 positionId, address vault) {
        bytes32 marketId = computeMarketId(mp);
        (,,,, uint128 lastUpdate,) = morpho.market(marketId);
        if (lastUpdate == 0) revert InvalidMarket();

        morpho.accrueInterest(mp);
        (, uint128 borrowShares, uint128 collateral) = morpho.position(marketId, msg.sender);
        if (collateral == 0 && borrowShares == 0) revert InvalidAmount();

        vault = address(new MorphoPositionVault(address(morpho)));
        positionId = bytes32(nextPositionNonce++);

        positions[positionId] = PositionRecord({
            borrower: msg.sender,
            vault: vault,
            marketId: marketId,
            marketParams: mp,
            exists: true
        });

        uint256 debtAssets = 0;
        if (borrowShares == 0) {
            morpho.withdrawCollateral(mp, collateral, msg.sender, address(this));
            WadMath.safeApprove(mp.collateralToken, address(morpho), collateral);
            morpho.supplyCollateral(mp, collateral, vault, "");
        } else {
            (,, uint128 totalBorrowAssets, uint128 totalBorrowShares,,) = morpho.market(marketId);
            debtAssets = _toAssetsUp(borrowShares, totalBorrowAssets, totalBorrowShares);

            bytes memory data = abi.encode(mp, msg.sender, vault, uint256(borrowShares), uint256(collateral));
            _inMigration = true;
            morpho.flashLoan(mp.loanToken, debtAssets, data);
            _inMigration = false;
        }

        emit PositionMigrated(positionId, msg.sender, marketId, vault, collateral, debtAssets);
    }

    /// @notice Morpho Blue flash-loan callback used exclusively by `migratePosition`.
    function onMorphoFlashLoan(uint256 assets, bytes calldata data) external override {
        if (msg.sender != address(morpho)) revert OnlyMorpho();
        if (!_inMigration) revert InvalidFlashLoanContext();

        (MarketParams memory mp, address borrower, address vault, uint256 borrowShares, uint256 collateral) =
            abi.decode(data, (MarketParams, address, address, uint256, uint256));

        // 1. Repay 100% of borrower's existing Morpho debt using flash-loaned loanToken
        WadMath.safeApprove(mp.loanToken, address(morpho), assets);
        (uint256 repaidAssets,) = morpho.repay(mp, 0, borrowShares, borrower, "");

        // 2. Withdraw borrower's collateral and supply it into the custodial vault
        morpho.withdrawCollateral(mp, collateral, borrower, address(this));
        WadMath.safeApprove(mp.collateralToken, address(morpho), collateral);
        morpho.supplyCollateral(mp, collateral, vault, "");

        // 3. Re-borrow exact repaid amount against the custodial vault to repay the flash loan
        morpho.borrow(mp, repaidAssets, 0, vault, address(this));

        // 4. Approve Morpho to pull back the zero-fee flash loan
        WadMath.safeApprove(mp.loanToken, address(morpho), assets);
    }

    /// @notice Single generic entrypoint allowing the borrower to execute arbitrary protocol calls
    ///         (borrow, repay, accrueInterest, supply/withdraw, claim rewards, etc.) directly from
    ///         their isolated MorphoPositionVault whenever protection is INACTIVE.
    /// @dev Enforces caller ownership, inactive protection, non-self target, and post-call custody
    ///      invariant (MorphoAdapter must remain authorized on Morpho Blue for this vault).
    function execute(bytes32 positionId, address target, uint256 value, bytes calldata data)
        external
        payable
        onlyPositionOwner(positionId)
        whenNotEncumbered(positionId)
        returns (bytes memory result)
    {
        if (target == address(0) || target == address(this)) revert InvalidTarget();
        PositionRecord storage rec = positions[positionId];

        result = MorphoPositionVault(payable(rec.vault)).execute{value: msg.value}(target, value, data);

        // Post-call custody invariant: borrower cannot revoke MorphoAdapter authorization via execute()
        if (!morpho.isAuthorized(rec.vault, address(this))) {
            revert CustodyInvariantViolated();
        }

        bytes4 selector = data.length >= 4 ? bytes4(data[:4]) : bytes4(0);
        emit PositionExecuted(positionId, target, selector);
    }

    /// @notice Borrower supplies collateral into their custodial Morpho vault (allowed even while protected).
    function supplyCollateral(bytes32 positionId, uint256 amount) external onlyPositionOwner(positionId) {
        if (amount == 0) revert InvalidAmount();
        PositionRecord storage rec = positions[positionId];
        WadMath.safeTransferFrom(rec.marketParams.collateralToken, msg.sender, address(this), amount);
        WadMath.safeApprove(rec.marketParams.collateralToken, address(morpho), amount);
        morpho.supplyCollateral(rec.marketParams, amount, rec.vault, "");
    }

    /// @notice Borrower withdraws collateral (strictly blocked while protected by tap3p).
    function withdrawCollateral(bytes32 positionId, uint256 amount)
        external
        onlyPositionOwner(positionId)
        whenNotEncumbered(positionId)
    {
        if (amount == 0) revert InvalidAmount();
        PositionRecord storage rec = positions[positionId];
        morpho.withdrawCollateral(rec.marketParams, amount, rec.vault, msg.sender);
    }

    /// @notice Borrower draws debt from their Morpho vault (strictly blocked while protected by tap3p).
    function borrowUser(bytes32 positionId, uint256 amount)
        external
        onlyPositionOwner(positionId)
        whenNotEncumbered(positionId)
    {
        if (amount == 0) revert InvalidAmount();
        PositionRecord storage rec = positions[positionId];
        morpho.borrow(rec.marketParams, amount, 0, rec.vault, msg.sender);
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
        return "MorphoBlue";
    }

    function verifyEncumbranceReady(bytes32 positionId, address _hub) external view override returns (bool) {
        PositionRecord storage rec = positions[positionId];
        return _hub == hub && rec.exists && rec.borrower != address(0)
            && morpho.isAuthorized(rec.vault, address(this));
    }

    function setEncumbered(bytes32 positionId, bool _encumbered) external override onlyHub {
        if (!positions[positionId].exists) revert PositionNotFound();
        encumbered[positionId] = _encumbered;
        emit EncumbranceChanged(positionId, _encumbered);
    }

    function getPositionState(bytes32 positionId) public view override returns (PositionState memory st) {
        PositionRecord storage rec = positions[positionId];
        if (!rec.exists) return st;

        (, uint128 borrowShares, uint128 collateral) = morpho.position(rec.marketId, rec.vault);
        (uint128 totalSupplyAssets,, uint128 totalBorrowAssets, uint128 totalBorrowShares,,) =
            morpho.market(rec.marketId);

        uint256 price = IMorphoOracle(rec.marketParams.oracle).price();
        uint256 collateralValueWad = (uint256(collateral) * price) / ORACLE_PRICE_SCALE;
        uint256 debtWad = _toAssetsUp(borrowShares, totalBorrowAssets, totalBorrowShares);
        uint256 lltvWad = rec.marketParams.lltv;

        uint256 collateralWeightedWad = collateralValueWad.mulWad(lltvWad);
        uint256 maxSafeTotalDebt = (collateralWeightedWad * WAD) / HF_SAFE_WAD;
        uint256 maxSafeBorrowWad = maxSafeTotalDebt > debtWad ? maxSafeTotalDebt - debtWad : 0;

        // Also bound by available idle liquidity in the isolated Morpho market
        uint256 availableMarketLiquidity =
            totalSupplyAssets > totalBorrowAssets ? uint256(totalSupplyAssets - totalBorrowAssets) : 0;
        if (maxSafeBorrowWad > availableMarketLiquidity) {
            maxSafeBorrowWad = availableMarketLiquidity;
        }

        st = PositionState({
            owner: rec.borrower,
            collateralToken: rec.marketParams.collateralToken,
            stablecoin: rec.marketParams.loanToken,
            collateralAmount: uint256(collateral),
            collateralValueWad: collateralValueWad,
            debtWad: debtWad,
            lltvWad: lltvWad,
            maxSafeBorrowWad: maxSafeBorrowWad,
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
        if (stablecoin != rec.marketParams.loanToken) revert InvalidStablecoin();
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
        if (stablecoin != rec.marketParams.loanToken) revert InvalidStablecoin();

        morpho.accrueInterest(rec.marketParams);
        PositionState memory st = getPositionState(positionId);
        borrowed = amount > st.maxSafeBorrowWad ? st.maxSafeBorrowWad : amount;
        if (borrowed == 0) return 0;

        (borrowed,) = morpho.borrow(rec.marketParams, borrowed, 0, rec.vault, recipient);
    }

    function seizeCollateral(bytes32 positionId, uint256 maxCollateralAmount, address recipient)
        external
        override
        onlyHub
        returns (address collateralToken, uint256 seized)
    {
        PositionRecord storage rec = positions[positionId];
        if (!rec.exists) revert PositionNotFound();

        collateralToken = rec.marketParams.collateralToken;
        morpho.accrueInterest(rec.marketParams);

        (, uint128 borrowShares, uint128 collateral) = morpho.position(rec.marketId, rec.vault);
        if (collateral == 0) return (collateralToken, 0);

        (,, uint128 totalBorrowAssets, uint128 totalBorrowShares,,) = morpho.market(rec.marketId);
        uint256 debtWad = _toAssetsUp(borrowShares, totalBorrowAssets, totalBorrowShares);
        uint256 price = IMorphoOracle(rec.marketParams.oracle).price();
        uint256 lltv = rec.marketParams.lltv;

        // Compute minimum collateral required to keep remaining Morpho debt at >= HF_SAFE_WAD
        uint256 minCollateralRequired = 0;
        if (debtWad > 0 && price > 0 && lltv > 0) {
            uint256 minValueWad = (debtWad * HF_SAFE_WAD + lltv - 1) / lltv;
            minCollateralRequired = (minValueWad * ORACLE_PRICE_SCALE + price - 1) / price;
        }

        if (uint256(collateral) <= minCollateralRequired) return (collateralToken, 0);

        uint256 freeable = uint256(collateral) - minCollateralRequired;
        seized = maxCollateralAmount < freeable ? maxCollateralAmount : freeable;
        if (seized == 0) return (collateralToken, 0);

        morpho.withdrawCollateral(rec.marketParams, seized, rec.vault, recipient);
    }

    // -------------------------------------------------------------------------
    // Internal Helpers
    // -------------------------------------------------------------------------

    function _repayInternal(bytes32 positionId, address payer, uint256 amount) internal returns (uint256 repaid) {
        PositionRecord storage rec = positions[positionId];
        morpho.accrueInterest(rec.marketParams);

        (, uint128 borrowShares,) = morpho.position(rec.marketId, rec.vault);
        if (borrowShares == 0) return 0;

        (,, uint128 totalBorrowAssets, uint128 totalBorrowShares,,) = morpho.market(rec.marketId);
        uint256 currentDebt = _toAssetsUp(borrowShares, totalBorrowAssets, totalBorrowShares);

        if (amount >= currentDebt) {
            // Full repayment by shares leaves zero dust
            WadMath.safeTransferFrom(rec.marketParams.loanToken, payer, address(this), currentDebt);
            WadMath.safeApprove(rec.marketParams.loanToken, address(morpho), currentDebt);
            (repaid,) = morpho.repay(rec.marketParams, 0, borrowShares, rec.vault, "");
            if (currentDebt > repaid) {
                WadMath.safeTransfer(rec.marketParams.loanToken, payer, currentDebt - repaid);
            }
        } else {
            WadMath.safeTransferFrom(rec.marketParams.loanToken, payer, address(this), amount);
            WadMath.safeApprove(rec.marketParams.loanToken, address(morpho), amount);
            (repaid,) = morpho.repay(rec.marketParams, amount, 0, rec.vault, "");
        }
    }

    function _toAssetsUp(uint256 shares, uint256 totalAssets, uint256 totalShares) internal pure returns (uint256) {
        if (shares == 0) return 0;
        return (shares * (totalAssets + VIRTUAL_ASSETS) + (totalShares + VIRTUAL_SHARES) - 1)
            / (totalShares + VIRTUAL_SHARES);
    }
}
