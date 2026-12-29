// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ILendingAdapter} from "../interfaces/ILendingAdapter.sol";
import {ICdpManager, IDaiJoin, IGemJoin, IJug, ISpotter, IVat} from "../interfaces/IMakerDSS.sol";
import {WadMath} from "../libraries/WadMath.sol";

/// @title MakerAdapter
/// @notice Protocol adapter connecting Tap3pHub to Maker / Sky Multi-Collateral Dai (DSS) Vaults.
///         Holds custody of borrower CDPs via CDPManager to enforce strict encumbrance while protected.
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

    // cdpId => true while Tap3pHub has an active protection lock
    mapping(uint256 => bool) public encumbered;

    event GemJoinConfigured(bytes32 indexed ilk, address indexed gemJoin);
    event CdpOpened(uint256 indexed cdpId, address indexed borrower, bytes32 indexed ilk);
    event CdpImported(uint256 indexed cdpId, address indexed borrower, bytes32 indexed ilk);
    event CdpReclaimed(uint256 indexed cdpId, address indexed borrower);
    event EncumbranceChanged(uint256 indexed cdpId, bool encumbered);

    error OnlyOwner();
    error OnlyHub();
    error OnlyCdpOwner();
    error NotCdpManagerOwner();
    error PositionEncumbered();
    error UnsupportedIlk();
    error InvalidStablecoin();
    error InvalidAmount();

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

        // Authorize DaiJoin to move internal vat DAI from this adapter on exit
        vat.hope(_daiJoin);
    }

    function setGemJoin(bytes32 ilk, address gemJoin) external onlyOwner {
        gemJoins[ilk] = gemJoin;
        emit GemJoinConfigured(ilk, gemJoin);
    }

    // -------------------------------------------------------------------------
    // Borrower Vault Lifecycle (Custodied by MakerAdapter)
    // -------------------------------------------------------------------------

    /// @notice Opens a new Maker CDP under MakerAdapter custody so it can be protected by tap3p.
    function openCdp(bytes32 ilk) external returns (uint256 cdpId, bytes32 positionId) {
        if (gemJoins[ilk] == address(0)) revert UnsupportedIlk();
        cdpId = cdpManager.open(ilk, address(this));
        cdpOwner[cdpId] = msg.sender;
        positionId = bytes32(cdpId);
        emit CdpOpened(cdpId, msg.sender, ilk);
    }

    /// @notice Transfers custody of an existing Maker CDP into MakerAdapter so it can be protected by tap3p.
    /// @dev Caller must be the current CDP owner in CdpManager and have called
    ///      `cdpManager.cdpAllow(cdpId, address(makerAdapter), 1)` beforehand.
    function importCdp(uint256 cdpId) external returns (bytes32 positionId) {
        if (cdpManager.owns(cdpId) != msg.sender) revert NotCdpManagerOwner();
        bytes32 ilk = cdpManager.ilks(cdpId);
        if (gemJoins[ilk] == address(0)) revert UnsupportedIlk();

        cdpManager.give(cdpId, address(this));
        cdpOwner[cdpId] = msg.sender;
        positionId = bytes32(cdpId);
        emit CdpImported(cdpId, msg.sender, ilk);
    }

    /// @notice Returns CDP ownership back to the borrower once no protection is active.
    function reclaimCdp(uint256 cdpId) external onlyCdpOwner(cdpId) whenNotEncumbered(cdpId) {
        cdpOwner[cdpId] = address(0);
        cdpManager.give(cdpId, msg.sender);
        emit CdpReclaimed(cdpId, msg.sender);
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

        cdpManager.frob(cdpId, int256(amount), 0);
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

        cdpManager.frob(cdpId, -int256(amount), 0);
        cdpManager.flux(cdpId, address(this), amount);
        IGemJoin(gemJoin).exit(msg.sender, amount);
    }

    /// @notice Borrower draws DAI debt (strictly blocked while protected by tap3p).
    function borrowUserDai(uint256 cdpId, uint256 amount) external onlyCdpOwner(cdpId) whenNotEncumbered(cdpId) {
        if (amount == 0) revert InvalidAmount();
        bytes32 ilk = cdpManager.ilks(cdpId);
        uint256 rate = jug.drip(ilk);

        uint256 dart = (amount * RAY + rate - 1) / rate;
        cdpManager.frob(cdpId, 0, int256(dart));
        cdpManager.move(cdpId, address(this), amount * RAY);
        daiJoin.exit(msg.sender, amount);
    }

    /// @notice Borrower repays DAI debt directly (allowed even while protected).
    function repayUserDebt(uint256 cdpId, uint256 amount) external onlyCdpOwner(cdpId) {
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
        return _hub == hub && cdpManager.owns(cdpId) == address(this) && cdpOwner[cdpId] != address(0);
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

        // In Maker DSS:
        //   spot [ray] = oraclePrice [wad] * 1e9 / (mat [ray] / 1e27) => ink * spot / RAY = collateralValue * LLTV
        //   lltvWad    = RAY * WAD / mat
        uint256 collateralWeightedWad = (ink * spot) / RAY; // V_c * LLTV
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

        uint256 dart = (borrowed * RAY + rate - 1) / rate;
        cdpManager.frob(cdpId, 0, int256(dart));
        cdpManager.move(cdpId, address(this), borrowed * RAY);
        daiJoin.exit(recipient, borrowed);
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

        // Compute max collateral that can be freed without making remaining Maker debt unsafe
        uint256 minInkRequired = 0;
        if (art > 0 && spot > 0) {
            uint256 debtRad = art * rate;
            // Require ink * spot >= debtRad * HF_SAFE_WAD / WAD
            minInkRequired = ((debtRad * HF_SAFE_WAD) / WAD + spot - 1) / spot;
        }

        if (ink <= minInkRequired) return (collateralToken, 0);

        uint256 freeableInk = ink - minInkRequired;
        seized = maxCollateralAmount < freeableInk ? maxCollateralAmount : freeableInk;
        if (seized == 0) return (collateralToken, 0);

        cdpManager.frob(cdpId, -int256(seized), 0);
        cdpManager.flux(cdpId, address(this), seized);
        IGemJoin(gemJoin).exit(recipient, seized);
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
        cdpManager.frob(cdpId, 0, -int256(dart));
    }
}
