// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title ILendingAdapter
/// @notice Protocol-agnostic interface connecting Tap3pHub to any underlying lending protocol
///         (Maker/Sky DSS, Morpho Blue, Euler v2, Aave v3, etc.).
interface ILendingAdapter {
    struct PositionState {
        address owner; // Borrower who owns the underlying position
        address collateralToken; // Underlying collateral ERC-20 (e.g., WETH)
        address stablecoin; // Debt stablecoin ERC-20 (e.g., DAI / USDS / USDC)
        uint256 collateralAmount; // Collateral quantity in WAD (1e18)
        uint256 collateralValueWad; // USD/stablecoin value of collateral in WAD (1e18)
        uint256 debtWad; // Current debt on underlying protocol in WAD (1e18)
        uint256 lltvWad; // Underlying liquidation threshold / LLTV in WAD (e.g. 0.80e18)
        uint256 maxSafeBorrowWad; // Max additional stablecoin borrowable at HF_SAFE (1.05e18)
        bool isEncumbered; // True while Tap3pHub holds an active protection lock
    }

    /// @notice Returns the canonical human-readable protocol name (e.g., "MakerDSS").
    function protocolName() external view returns (string memory);

    /// @notice Returns live position metrics for underwriting and settlement decisions.
    function getPositionState(bytes32 positionId) external view returns (PositionState memory);

    /// @notice Locks or unlocks a borrower position during an active tap3p protection window.
    /// @dev Must only be callable by Tap3pHub.
    function setEncumbered(bytes32 positionId, bool encumbered) external;

    /// @notice Verifies that this adapter has exclusive custody/control over `positionId` for `hub`.
    function verifyEncumbranceReady(bytes32 positionId, address hub) external view returns (bool);

    /// @notice Repays `amount` of debt on the underlying protocol using stablecoins pulled from `msg.sender`.
    /// @return repaid Actual stablecoin debt repaid (WAD).
    function repayDebt(bytes32 positionId, address stablecoin, uint256 amount) external returns (uint256 repaid);

    /// @notice Re-borrows up to `amount` of stablecoins from the underlying position and sends to `recipient`.
    ///         Must never push the position below HF_SAFE.
    /// @return borrowed Actual stablecoin amount drawn (WAD).
    function borrowDebt(
        bytes32 positionId,
        address stablecoin,
        uint256 amount,
        address recipient
    ) external returns (uint256 borrowed);

    /// @notice Stage 2 fallback: seizes up to `maxCollateralAmount` from the position and transfers to `recipient`
    ///         so Tap3pHub can swap it for stablecoins to cover a settlement shortfall.
    /// @return collateralToken Address of the seized collateral ERC-20.
    /// @return seized Actual collateral units transferred (WAD).
    function seizeCollateral(
        bytes32 positionId,
        uint256 maxCollateralAmount,
        address recipient
    ) external returns (address collateralToken, uint256 seized);
}
