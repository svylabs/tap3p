// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IMorpho, IMorphoFlashLoanCallback, IMorphoOracle, MarketParams} from "../../src/interfaces/IMorpho.sol";
import {IERC20} from "../../src/interfaces/IERC20.sol";
import {WadMath} from "../../src/libraries/WadMath.sol";

/// @notice Configurable Morpho Blue price oracle (1e36 price scale).
contract MockMorphoOracle is IMorphoOracle {
    uint256 public override price;

    constructor(uint256 _price) {
        price = _price;
    }

    function setPrice(uint256 _price) external {
        price = _price;
    }
}

/// @notice High-fidelity Morpho Blue mock enforcing:
///         - Exact share math (VIRTUAL_SHARES = 1e6, VIRTUAL_ASSETS = 1)
///         - Authorization checks (`msg.sender == onBehalf || isAuthorized[onBehalf][msg.sender]`)
///         - Solvency checks (`collateral * oracle.price() / 1e36 * lltv / 1e18 >= debt`)
///         - Market liquidity checks (`totalBorrowAssets <= totalSupplyAssets`)
///         - Zero-fee flash loans (`flashLoan` -> `onMorphoFlashLoan`)
contract MockMorpho is IMorpho {
    uint256 public constant WAD = 1e18;
    uint256 public constant ORACLE_PRICE_SCALE = 1e36;
    uint256 internal constant VIRTUAL_SHARES = 1e6;
    uint256 internal constant VIRTUAL_ASSETS = 1;

    struct MarketState {
        uint128 totalSupplyAssets;
        uint128 totalSupplyShares;
        uint128 totalBorrowAssets;
        uint128 totalBorrowShares;
        uint128 lastUpdate;
        uint128 fee;
    }

    struct PositionState {
        uint256 supplyShares;
        uint128 borrowShares;
        uint128 collateral;
    }

    mapping(bytes32 => MarketState) internal _markets;
    mapping(bytes32 => MarketParams) internal _idToMarketParams;
    mapping(bytes32 => mapping(address => PositionState)) internal _positions;
    mapping(address => mapping(address => bool)) public override isAuthorized;

    function id(MarketParams memory mp) public pure returns (bytes32) {
        return keccak256(abi.encode(mp));
    }

    function _isSenderAuthorized(address onBehalf) internal view returns (bool) {
        return msg.sender == onBehalf || isAuthorized[onBehalf][msg.sender];
    }

    function setAuthorization(address authorized, bool newIsAuthorized) external override {
        isAuthorized[msg.sender][authorized] = newIsAuthorized;
    }

    function createMarket(MarketParams memory mp) external override {
        bytes32 marketId = id(mp);
        require(_markets[marketId].lastUpdate == 0, "Morpho/market-exists");
        _markets[marketId].lastUpdate = uint128(block.timestamp);
        _idToMarketParams[marketId] = mp;
    }

    function accrueInterest(MarketParams memory mp) public override {
        bytes32 marketId = id(mp);
        require(_markets[marketId].lastUpdate != 0, "Morpho/market-not-created");
        _markets[marketId].lastUpdate = uint128(block.timestamp);
    }

    function supply(
        MarketParams memory mp,
        uint256 assets,
        uint256 shares,
        address onBehalf,
        bytes memory
    ) external override returns (uint256 assetsSupplied, uint256 sharesSupplied) {
        bytes32 marketId = id(mp);
        accrueInterest(mp);
        require(onBehalf != address(0), "Morpho/zero-address");
        require((assets == 0) != (shares == 0), "Morpho/inconsistent-input");

        MarketState storage m = _markets[marketId];
        if (assets > 0) {
            assetsSupplied = assets;
            sharesSupplied = _toSharesDown(assets, m.totalSupplyAssets, m.totalSupplyShares);
        } else {
            sharesSupplied = shares;
            assetsSupplied = _toAssetsUp(shares, m.totalSupplyAssets, m.totalSupplyShares);
        }

        _positions[marketId][onBehalf].supplyShares += sharesSupplied;
        m.totalSupplyShares += uint128(sharesSupplied);
        m.totalSupplyAssets += uint128(assetsSupplied);

        WadMath.safeTransferFrom(mp.loanToken, msg.sender, address(this), assetsSupplied);
    }

    function withdraw(
        MarketParams memory mp,
        uint256 assets,
        uint256 shares,
        address onBehalf,
        address receiver
    ) external override returns (uint256 assetsWithdrawn, uint256 sharesWithdrawn) {
        bytes32 marketId = id(mp);
        accrueInterest(mp);
        require(_isSenderAuthorized(onBehalf), "Morpho/unauthorized");
        require((assets == 0) != (shares == 0), "Morpho/inconsistent-input");

        MarketState storage m = _markets[marketId];
        if (assets > 0) {
            assetsWithdrawn = assets;
            sharesWithdrawn = _toSharesUp(assets, m.totalSupplyAssets, m.totalSupplyShares);
        } else {
            sharesWithdrawn = shares;
            assetsWithdrawn = _toAssetsDown(shares, m.totalSupplyAssets, m.totalSupplyShares);
        }

        _positions[marketId][onBehalf].supplyShares -= sharesWithdrawn;
        m.totalSupplyShares -= uint128(sharesWithdrawn);
        m.totalSupplyAssets -= uint128(assetsWithdrawn);
        require(m.totalBorrowAssets <= m.totalSupplyAssets, "Morpho/insufficient-liquidity");

        WadMath.safeTransfer(mp.loanToken, receiver, assetsWithdrawn);
    }

    function borrow(
        MarketParams memory mp,
        uint256 assets,
        uint256 shares,
        address onBehalf,
        address receiver
    ) external override returns (uint256 assetsBorrowed, uint256 sharesBorrowed) {
        bytes32 marketId = id(mp);
        accrueInterest(mp);
        require(_isSenderAuthorized(onBehalf), "Morpho/unauthorized");
        require((assets == 0) != (shares == 0), "Morpho/inconsistent-input");

        MarketState storage m = _markets[marketId];
        if (assets > 0) {
            assetsBorrowed = assets;
            sharesBorrowed = _toSharesUp(assets, m.totalBorrowAssets, m.totalBorrowShares);
        } else {
            sharesBorrowed = shares;
            assetsBorrowed = _toAssetsDown(shares, m.totalBorrowAssets, m.totalBorrowShares);
        }

        _positions[marketId][onBehalf].borrowShares += uint128(sharesBorrowed);
        m.totalBorrowShares += uint128(sharesBorrowed);
        m.totalBorrowAssets += uint128(assetsBorrowed);

        require(_isHealthy(mp, marketId, onBehalf), "Morpho/insufficient-collateral");
        require(m.totalBorrowAssets <= m.totalSupplyAssets, "Morpho/insufficient-liquidity");

        WadMath.safeTransfer(mp.loanToken, receiver, assetsBorrowed);
    }

    function repay(
        MarketParams memory mp,
        uint256 assets,
        uint256 shares,
        address onBehalf,
        bytes memory
    ) external override returns (uint256 assetsRepaid, uint256 sharesRepaid) {
        bytes32 marketId = id(mp);
        accrueInterest(mp);
        require(onBehalf != address(0), "Morpho/zero-address");
        require((assets == 0) != (shares == 0), "Morpho/inconsistent-input");

        MarketState storage m = _markets[marketId];
        if (assets > 0) {
            assetsRepaid = assets;
            sharesRepaid = _toSharesDown(assets, m.totalBorrowAssets, m.totalBorrowShares);
        } else {
            sharesRepaid = shares;
            assetsRepaid = _toAssetsUp(shares, m.totalBorrowAssets, m.totalBorrowShares);
        }

        _positions[marketId][onBehalf].borrowShares -= uint128(sharesRepaid);
        m.totalBorrowShares -= uint128(sharesRepaid);
        m.totalBorrowAssets =
            m.totalBorrowAssets > assetsRepaid ? m.totalBorrowAssets - uint128(assetsRepaid) : 0;

        WadMath.safeTransferFrom(mp.loanToken, msg.sender, address(this), assetsRepaid);
    }

    function supplyCollateral(
        MarketParams memory mp,
        uint256 assets,
        address onBehalf,
        bytes memory
    ) external override {
        bytes32 marketId = id(mp);
        require(_markets[marketId].lastUpdate != 0, "Morpho/market-not-created");
        require(assets > 0, "Morpho/zero-assets");
        require(onBehalf != address(0), "Morpho/zero-address");

        _positions[marketId][onBehalf].collateral += uint128(assets);
        WadMath.safeTransferFrom(mp.collateralToken, msg.sender, address(this), assets);
    }

    function withdrawCollateral(
        MarketParams memory mp,
        uint256 assets,
        address onBehalf,
        address receiver
    ) external override {
        bytes32 marketId = id(mp);
        accrueInterest(mp);
        require(_isSenderAuthorized(onBehalf), "Morpho/unauthorized");
        require(assets > 0, "Morpho/zero-assets");

        _positions[marketId][onBehalf].collateral -= uint128(assets);
        require(_isHealthy(mp, marketId, onBehalf), "Morpho/insufficient-collateral");

        WadMath.safeTransfer(mp.collateralToken, receiver, assets);
    }

    function flashLoan(address token, uint256 assets, bytes calldata data) external override {
        require(assets > 0, "Morpho/zero-assets");
        WadMath.safeTransfer(token, msg.sender, assets);
        IMorphoFlashLoanCallback(msg.sender).onMorphoFlashLoan(assets, data);
        WadMath.safeTransferFrom(token, msg.sender, address(this), assets);
    }

    function position(bytes32 marketId, address user)
        external
        view
        override
        returns (uint256 supplyShares, uint128 borrowShares, uint128 collateral)
    {
        PositionState storage p = _positions[marketId][user];
        return (p.supplyShares, p.borrowShares, p.collateral);
    }

    function market(bytes32 marketId)
        external
        view
        override
        returns (
            uint128 totalSupplyAssets,
            uint128 totalSupplyShares,
            uint128 totalBorrowAssets,
            uint128 totalBorrowShares,
            uint128 lastUpdate,
            uint128 fee
        )
    {
        MarketState storage m = _markets[marketId];
        return (m.totalSupplyAssets, m.totalSupplyShares, m.totalBorrowAssets, m.totalBorrowShares, m.lastUpdate, m.fee);
    }

    function idToMarketParams(bytes32 marketId) external view override returns (MarketParams memory) {
        return _idToMarketParams[marketId];
    }

    // -------------------------------------------------------------------------
    // Internal Solvency & Share Math (Matching Morpho Blue)
    // -------------------------------------------------------------------------

    function _isHealthy(MarketParams memory mp, bytes32 marketId, address user) internal view returns (bool) {
        PositionState storage p = _positions[marketId][user];
        if (p.borrowShares == 0) return true;
        MarketState storage m = _markets[marketId];

        uint256 borrowed = _toAssetsUp(p.borrowShares, m.totalBorrowAssets, m.totalBorrowShares);
        uint256 collateralPrice = IMorphoOracle(mp.oracle).price();
        uint256 maxBorrow = ((uint256(p.collateral) * collateralPrice) / ORACLE_PRICE_SCALE) * mp.lltv / WAD;
        return maxBorrow >= borrowed;
    }

    function _toSharesDown(uint256 assets, uint256 totalAssets, uint256 totalShares) internal pure returns (uint256) {
        return (assets * (totalShares + VIRTUAL_SHARES)) / (totalAssets + VIRTUAL_ASSETS);
    }

    function _toSharesUp(uint256 assets, uint256 totalAssets, uint256 totalShares) internal pure returns (uint256) {
        return (assets * (totalShares + VIRTUAL_SHARES) + (totalAssets + VIRTUAL_ASSETS) - 1)
            / (totalAssets + VIRTUAL_ASSETS);
    }

    function _toAssetsDown(uint256 shares, uint256 totalAssets, uint256 totalShares) internal pure returns (uint256) {
        return (shares * (totalAssets + VIRTUAL_ASSETS)) / (totalShares + VIRTUAL_SHARES);
    }

    function _toAssetsUp(uint256 shares, uint256 totalAssets, uint256 totalShares) internal pure returns (uint256) {
        return (shares * (totalAssets + VIRTUAL_ASSETS) + (totalShares + VIRTUAL_SHARES) - 1)
            / (totalShares + VIRTUAL_SHARES);
    }
}
