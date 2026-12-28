// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title ISwapRouter
/// @notice Minimal swap router interface used by Tap3pHub during Stage 2 fallback collateral liquidation.
interface ISwapRouter {
    function swapExactIn(
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 minAmountOut,
        address recipient
    ) external returns (uint256 amountOut);
}
