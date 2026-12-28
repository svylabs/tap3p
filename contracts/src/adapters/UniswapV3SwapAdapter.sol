// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ISwapRouter} from "../interfaces/ISwapRouter.sol";
import {WadMath} from "../libraries/WadMath.sol";

interface IUniswapV3Router {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/// @title UniswapV3SwapAdapter
/// @notice Implements tap3p's ISwapRouter using Ethereum Mainnet Uniswap v3 SwapRouter
///         for Stage 2 fallback collateral liquidation.
contract UniswapV3SwapAdapter is ISwapRouter {
    IUniswapV3Router public immutable uniRouter;
    uint24 public immutable defaultPoolFee; // e.g., 500 (0.05%) for WETH/DAI

    constructor(address _uniRouter, uint24 _defaultPoolFee) {
        uniRouter = IUniswapV3Router(_uniRouter);
        defaultPoolFee = _defaultPoolFee;
    }

    function swapExactIn(
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 minAmountOut,
        address recipient
    ) external override returns (uint256 amountOut) {
        WadMath.safeTransferFrom(tokenIn, msg.sender, address(this), amountIn);
        WadMath.safeApprove(tokenIn, address(uniRouter), amountIn);

        amountOut = uniRouter.exactInputSingle(
            IUniswapV3Router.ExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: tokenOut,
                fee: defaultPoolFee,
                recipient: recipient,
                deadline: block.timestamp,
                amountIn: amountIn,
                amountOutMinimum: minAmountOut,
                sqrtPriceLimitX96: 0
            })
        );
    }
}
