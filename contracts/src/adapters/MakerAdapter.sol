// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ILendingAdapter} from "../interfaces/ILendingAdapter.sol";
import {ICdpManager, IDaiJoin, IGemJoin, IJug, ISpotter, IVat} from "../interfaces/IMakerDSS.sol";
import {WadMath} from "../libraries/WadMath.sol";

/// @title MakerPositionVault
/// @notice Minimal isolated custody contract that owns a single Maker/Sky CDP.
///         Only its parent MakerAdapter can execute calls through it, guaranteeing per-position
///         isolation and strict encumbrance while protection is active.
contract MakerPositionVault {
    address public immutable adapter;

    error OnlyAdapter();

    modifier onlyAdapter() {
        if (msg.sender != adapter) revert OnlyAdapter();
        _;
    }

    constructor(address vat, address daiJoin) {
        adapter = msg.sender;
        // Authorize DaiJoin to exit internal vat DAI held by this isolated vault
        IVat(vat).hope(daiJoin);
    }

    receive() external payable {}

    /// @notice Executes a call as this isolated CDP owner vault (callable exclusively by MakerAdapter).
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

/// @title MakerAdapter
/// @notice Protocol adapter connecting Tap3pHub to Maker / Sky Multi-Collateral Dai (DSS) Vaults.
///         Each CDP is owned by its own isolated MakerPositionVault contract. When protection is
///         inactive, the borrower can perform arbitrary Maker operations via `execute(...)` provided
///         custody invariants remain intact; when protection is active, encumbrance locks all mutations.
contract MakerAdapter is ILendingAdapter {
    using WadMath for uint256;

    uint256 public constant WAD = 1e18;
    uint256 public constant RAY = 1e27;
    uint256 public constant HF_SAFE_WAD = 1.05e18; // 1.05x minimum post-reborrow Health Factor

    address public immutable hub;
    address public owner;

    IVat public immutable vat;
    ICdpManager public immutable cdpManager;
    IDaiJoin public immutable daiJoin;
    ISpotter public immutable spotter;
    IJug public immutable jug;
    address public immutable dai;

    // ilk => GemJoin adapter (e.g., "ETH-A" => EthJoin)
    mapping(bytes32 => address) public gemJoins;

    // cdpId => original borrower who controls the CDP when unencumbered
    mapping(uint256 => address) public cdpOwner;

    // cdpId => isolated MakerPositionVault contract that owns the CDP in CdpManager
    mapping(uint256 => address) public cdpVault;

    // cdpId => true while Tap3pHub has an active protection lock
    mapping(uint256 => bool) public encumbered;

    event GemJoinConfigured(bytes32 indexed ilk, address indexed gemJoin);
    event CdpOpened(uint256 indexed cdpId, address indexed borrower, bytes32 indexed ilk, address vault);
    event CdpImported(uint256 indexed cdpId, address indexed borrower, bytes32 indexed ilk, address vault);
    event CdpReclaimed(uint256 indexed cdpId, address indexed borrower);
    event PositionExecuted(bytes32 indexed positionId, address indexed target, bytes4 selector);
    event EncumbranceChanged(uint256 indexed cdpId, bool encumbered);

    error OnlyOwner();
    error OnlyHub();
    error OnlyCdpOwner();
    error NotCdpManagerOwner();
    error PositionEncumbered();
    error UnsupportedIlk();
    error InvalidStablecoin();
    error InvalidAmount();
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

    modifier onlyCdpOwner(uint256 cdpId) {
        if (cdpOwner[cdpId] != msg.sender) revert OnlyCdpOwner();
        _;
    }

    modifier whenNotEncumbered(uint256 cdpId) {
        if (encumbered[cdpId]) revert PositionEncumbered();
        _;
    }

    constructor(
        address _hub,
        address _owner,
        address _vat,
        address _cdpManager,
        address _daiJoin,
        address _spotter,
        address _jug
    ) {
        hub = _hub;
        owner = _owner;
        vat = IVat(_vat);
        cdpManager = ICdpManager(_cdpManager);
        daiJoin = IDaiJoin(_daiJoin);
        spotter = ISpotter(_spotter);
        jug = IJug(_jug);
        dai = IDaiJoin(_daiJoin).dai();
    }

    function setGemJoin(bytes32 ilk, address gemJoin) external onlyOwner {
        gemJoins[ilk] = gemJoin;
        emit GemJoinConfigured(ilk, gemJoin);
    }

    // -------------------------------------------------------------------------
    // Borrower Vault Lifecycle (Each CDP owned by its own MakerPositionVault)
    // -------------------------------------------------------------------------

    /// @notice Opens a new Maker CDP owned by a fresh isolated MakerPositionVault.
    function openCdp(bytes32 ilk) external returns (uint256 cdpId, bytes32 positionId) {
        if (gemJoins[ilk] == address(0)) revert UnsupportedIlk();
        address vault = address(new MakerPositionVault(address(vat), address(daiJoin)));
        cdpId = cdpManager.open(ilk, vault);
        cdpOwner[cdpId] = msg.sender;
        cdpVault[cdpId] = vault;
        positionId = bytes32(cdpId);
        emit CdpOpened(cdpId, msg.sender, ilk, vault);
    }

    /// @notice Transfers custody of an existing Maker CDP into a fresh isolated MakerPositionVault.
    /// @dev Caller must be the current CDP owner in CdpManager and have called
    ///      `cdpManager.cdpAllow(cdpId, address(makerAdapter), 1)` beforehand.
    function importCdp(uint256 cdpId) external returns (bytes32 positionId) {
        if (cdpManager.owns(cdpId) != msg.sender) revert NotCdpManagerOwner();
        bytes32 ilk = cdpManager.ilks(cdpId);
        if (gemJoins[ilk] == address(0)) revert UnsupportedIlk();

        address vault = address(new MakerPositionVault(address(vat), address(daiJoin)));
        cdpManager.give(cdpId, vault);
        cdpOwner[cdpId] = msg.sender;
        cdpVault[cdpId] = vault;
        positionId = bytes32(cdpId);
        emit CdpImported(cdpId, msg.sender, ilk, vault);
    }

    /// @notice Returns CDP ownership back to the borrower once no protection is active.
    function reclaimCdp(uint256 cdpId) external onlyCdpOwner(cdpId) whenNotEncumbered(cdpId) {
        address vault = cdpVault[cdpId];
        cdpOwner[cdpId] = address(0);
        cdpVault[cdpId] = address(0);
        MakerPositionVault(payable(vault)).execute(
            address(cdpManager), 0, abi.encodeCall(ICdpManager.give, (cdpId, msg.sender))
        );
        emit CdpReclaimed(cdpId, msg.sender);
    }

    /// @notice Single generic entrypoint allowing the borrower to execute arbitrary protocol calls
    ///         (borrow, repay, drip/pay interest, manage collateral, etc.) directly from their
    ///         isolated MakerPositionVault whenever protection is INACTIVE.
    /// @dev Enforces caller ownership, inactive protection, non-self target, and post-call custody
    ///      invariants (vault must retain CDP ownership and DaiJoin authorization).
    function execute(bytes32 positionId, address target, uint256 value, bytes calldata data)
        external
        payable
        onlyCdpOwner(uint256(positionId))
        whenNotEncumbered(uint256(positionId))
        returns (bytes memory result)
    {
        if (target == address(0) || target == address(this)) revert InvalidTarget();
        uint256 cdpId = uint256(positionId);
        address vault = cdpVault[cdpId];

        result = MakerPositionVault(payable(vault)).execute{value: msg.value}(target, value, data);

        // Post-call custody invariants: borrower cannot sneakily give away CDP or revoke DaiJoin
        if (cdpManager.owns(cdpId) != vault || vat.can(vault, address(daiJoin)) != 1) {
            revert CustodyInvariantViolated();
        }

        bytes4 selector = data.length >= 4 ? bytes4(data[:4]) : bytes4(0);
        emit PositionExecuted(positionId, target, selector);
    }

    /// @notice Borrower deposits collateral into their CDP (allowed even while protected).
    function depositCollateral(uint256 cdpId, uint256 amount) external onlyCdpOwner(cdpId) {
        if (amount == 0) revert InvalidAmount();
        bytes32 ilk = cdpManager.ilks(cdpId);
        address gemJoin = gemJoins[ilk];
        if (gemJoin == address(0)) revert UnsupportedIlk();

        address gem = IGemJoin(gemJoin).gem();
        WadMath.safeTransferFrom(gem, msg.sender, address(this), amount);
        WadMath.safeApprove(gem, gemJoin, amount);
        IGemJoin(gemJoin).join(cdpManager.urns(cdpId), amount);

        MakerPositionVault(payable(cdpVault[cdpId])).execute(
            address(cdpManager), 0, abi.encodeCall(ICdpManager.frob, (cdpId, int256(amount), 0))
        );
    }

    /// @notice Borrower withdraws collateral (strictly blocked while protected by tap3p).
    function withdrawCollateral(uint256 cdpId, uint256 amount)
        external
        onlyCdpOwner(cdpId)
        whenNotEncumbered(cdpId)
    {
        if (amount == 0) revert InvalidAmount();
        bytes32 ilk = cdpManager.ilks(cdpId);
        address gemJoin = gemJoins[ilk];
        if (gemJoin == address(0)) revert UnsupportedIlk();

        address vault = cdpVault[cdpId];
        MakerPositionVault(payable(vault)).execute(
            address(cdpManager), 0, abi.encodeCall(ICdpManager.frob, (cdpId, -int256(amount), 0))
        );
        MakerPositionVault(payable(vault)).execute(
            address(cdpManager), 0, abi.encodeCall(ICdpManager.flux, (cdpId, vault, amount))
        );
        MakerPositionVault(payable(vault)).execute(
            gemJoin, 0, abi.encodeCall(IGemJoin.exit, (msg.sender, amount))
        );
    }

    /// @notice Borrower draws DAI debt (strictly blocked while protected by tap3p).
    function borrowUserDai(uint256 cdpId, uint256 amount) external onlyCdpOwner(cdpId) whenNotEncumbered(cdpId) {
        if (amount == 0) revert InvalidAmount();
        bytes32 ilk = cdpManager.ilks(cdpId);
        uint256 rate = jug.drip(ilk);

        address vault = cdpVault[cdpId];
        uint256 dart = (amount * RAY + rate - 1) / rate;
        MakerPositionVault(payable(vault)).execute(
            address(cdpManager), 0, abi.encodeCall(ICdpManager.frob, (cdpId, 0, int256(dart)))
        );
        MakerPositionVault(payable(vault)).execute(
            address(cdpManager), 0, abi.encodeCall(ICdpManager.move, (cdpId, vault, amount * RAY))
        );
        MakerPositionVault(payable(vault)).execute(
            address(daiJoin), 0, abi.encodeCall(IDaiJoin.exit, (msg.sender, amount))
        );
    }

    /// @notice Borrower repays DAI debt directly (blocked while protected; use Tap3pHub.earlyRepay instead).
    function repayUserDebt(uint256 cdpId, uint256 amount) external onlyCdpOwner(cdpId) whenNotEncumbered(cdpId) {
        if (amount == 0) revert InvalidAmount();
        _repayInternal(cdpId, msg.sender, amount);
    }

    // -------------------------------------------------------------------------
    // ILendingAdapter Implementation (Called by Tap3pHub)
    // -------------------------------------------------------------------------

    function protocolName() external pure override returns (string memory) {
        return "MakerDSS";
    }

    function verifyEncumbranceReady(bytes32 positionId, address _hub) external view override returns (bool) {
        uint256 cdpId = uint256(positionId);
        address vault = cdpVault[cdpId];
        return _hub == hub && vault != address(0) && cdpManager.owns(cdpId) == vault && cdpOwner[cdpId] != address(0);
    }

    function setEncumbered(bytes32 positionId, bool _encumbered) external override onlyHub {
        uint256 cdpId = uint256(positionId);
        encumbered[cdpId] = _encumbered;
        emit EncumbranceChanged(cdpId, _encumbered);
    }

    function getPositionState(bytes32 positionId) public view override returns (PositionState memory st) {
        uint256 cdpId = uint256(positionId);
        bytes32 ilk = cdpManager.ilks(cdpId);
        address urn = cdpManager.urns(cdpId);
        address gemJoin = gemJoins[ilk];

        (uint256 ink, uint256 art) = vat.urns(ilk, urn);
        (, uint256 rate, uint256 spot,,) = vat.ilks(ilk);
        (, uint256 mat) = spotter.ilks(ilk);

        uint256 collateralWeightedWad = (ink * spot) / RAY;
        uint256 lltvWad = mat > 0 ? (RAY * WAD) / mat : 0;
        uint256 collateralValueWad = mat > 0 ? (collateralWeightedWad * mat) / RAY : 0;
        uint256 debtWad = (art * rate) / RAY;

        uint256 maxSafeTotalDebt = (collateralWeightedWad * WAD) / HF_SAFE_WAD;
        uint256 maxSafeBorrowWad = maxSafeTotalDebt > debtWad ? maxSafeTotalDebt - debtWad : 0;

        st = PositionState({
            owner: cdpOwner[cdpId],
            collateralToken: gemJoin != address(0) ? IGemJoin(gemJoin).gem() : address(0),
            stablecoin: dai,
            collateralAmount: ink,
            collateralValueWad: collateralValueWad,
            debtWad: debtWad,
            lltvWad: lltvWad,
            maxSafeBorrowWad: maxSafeBorrowWad,
            isEncumbered: encumbered[cdpId]
        });
    }

    function repayDebt(bytes32 positionId, address stablecoin, uint256 amount)
        external
        override
        onlyHub
        returns (uint256 repaid)
    {
        if (stablecoin != dai) revert InvalidStablecoin();
        return _repayInternal(uint256(positionId), msg.sender, amount);
    }

    function borrowDebt(bytes32 positionId, address stablecoin, uint256 amount, address recipient)
        external
        override
        onlyHub
        returns (uint256 borrowed)
    {
        if (stablecoin != dai) revert InvalidStablecoin();
        uint256 cdpId = uint256(positionId);
        bytes32 ilk = cdpManager.ilks(cdpId);
        uint256 rate = jug.drip(ilk);

        PositionState memory st = getPositionState(positionId);
        borrowed = amount > st.maxSafeBorrowWad ? st.maxSafeBorrowWad : amount;
        if (borrowed == 0) return 0;

        address vault = cdpVault[cdpId];
        uint256 dart = (borrowed * RAY + rate - 1) / rate;
        MakerPositionVault(payable(vault)).execute(
            address(cdpManager), 0, abi.encodeCall(ICdpManager.frob, (cdpId, 0, int256(dart)))
        );
        MakerPositionVault(payable(vault)).execute(
            address(cdpManager), 0, abi.encodeCall(ICdpManager.move, (cdpId, vault, borrowed * RAY))
        );
        MakerPositionVault(payable(vault)).execute(
            address(daiJoin), 0, abi.encodeCall(IDaiJoin.exit, (recipient, borrowed))
        );
    }

    function seizeCollateral(bytes32 positionId, uint256 maxCollateralAmount, address recipient)
        external
        override
        onlyHub
        returns (address collateralToken, uint256 seized)
    {
        uint256 cdpId = uint256(positionId);
        bytes32 ilk = cdpManager.ilks(cdpId);
        address gemJoin = gemJoins[ilk];
        if (gemJoin == address(0)) revert UnsupportedIlk();

        collateralToken = IGemJoin(gemJoin).gem();
        address urn = cdpManager.urns(cdpId);
        (uint256 ink, uint256 art) = vat.urns(ilk, urn);
        (, uint256 rate, uint256 spot,,) = vat.ilks(ilk);

        if (ink == 0) return (collateralToken, 0);

        uint256 minInkRequired = 0;
        if (art > 0 && spot > 0) {
            uint256 debtRad = art * rate;
            minInkRequired = ((debtRad * HF_SAFE_WAD) / WAD + spot - 1) / spot;
        }

        if (ink <= minInkRequired) return (collateralToken, 0);

        uint256 freeableInk = ink - minInkRequired;
        seized = maxCollateralAmount < freeableInk ? maxCollateralAmount : freeableInk;
        if (seized == 0) return (collateralToken, 0);

        address vault = cdpVault[cdpId];
        MakerPositionVault(payable(vault)).execute(
            address(cdpManager), 0, abi.encodeCall(ICdpManager.frob, (cdpId, -int256(seized), 0))
        );
        MakerPositionVault(payable(vault)).execute(
            address(cdpManager), 0, abi.encodeCall(ICdpManager.flux, (cdpId, vault, seized))
        );
        MakerPositionVault(payable(vault)).execute(
            gemJoin, 0, abi.encodeCall(IGemJoin.exit, (recipient, seized))
        );
    }

    // -------------------------------------------------------------------------
    // Internal Helper
    // -------------------------------------------------------------------------

    function _repayInternal(uint256 cdpId, address payer, uint256 amount) internal returns (uint256 repaid) {
        bytes32 ilk = cdpManager.ilks(cdpId);
        address urn = cdpManager.urns(cdpId);
        uint256 rate = jug.drip(ilk);
        (, uint256 art) = vat.urns(ilk, urn);

        uint256 currentDebt = (art * rate) / RAY;
        repaid = amount > currentDebt ? currentDebt : amount;
        if (repaid == 0) return 0;

        WadMath.safeTransferFrom(dai, payer, address(this), repaid);
        WadMath.safeApprove(dai, address(daiJoin), repaid);
        daiJoin.join(urn, repaid);

        uint256 dart = (repaid * RAY) / rate;
        if (dart > art) dart = art;
        MakerPositionVault(payable(cdpVault[cdpId])).execute(
            address(cdpManager), 0, abi.encodeCall(ICdpManager.frob, (cdpId, 0, -int256(dart)))
        );
    }
}
