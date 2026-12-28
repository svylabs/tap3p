// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ISwapRouter} from "../../src/interfaces/ISwapRouter.sol";
import {MockERC20} from "./MockERC20.sol";

/// @notice Deterministic oracle-priced swap router mock with configurable slippage (e.g., 1.5%).
contract MockSwapRouter is ISwapRouter {
    uint256 public constant WAD = 1e18;
    // price of tokenIn denominated in tokenOut (WAD)
    mapping(address => uint256) public priceWad;
    uint256 public slippageWad = 0.015e18; // 1.5%

    function setPrice(address tokenIn, uint256 _priceWad) external {
        priceWad[tokenIn] = _priceWad;
    }

    function swapExactIn(
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 minAmountOut,
        address recipient
    ) external override returns (uint256 amountOut) {
        MockERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        uint256 grossOut = (amountIn * priceWad[tokenIn]) / WAD;
        amountOut = (grossOut * (WAD - slippageWad)) / WAD;
        require(amountOut >= minAmountOut, "MockSwapRouter: SLIPPAGE");
        MockERC20(tokenOut).mint(recipient, amountOut);
    }
}
