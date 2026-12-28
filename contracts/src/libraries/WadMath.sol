// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "../interfaces/IERC20.sol";

library WadMath {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant RAY = 1e27;

    function mulWad(uint256 x, uint256 y) internal pure returns (uint256) {
        return (x * y) / WAD;
    }

    function mulWadUp(uint256 x, uint256 y) internal pure returns (uint256) {
        return (x * y + WAD - 1) / WAD;
    }

    function divWad(uint256 x, uint256 y) internal pure returns (uint256) {
        return (x * WAD) / y;
    }

    function divWadUp(uint256 x, uint256 y) internal pure returns (uint256) {
        return (x * WAD + y - 1) / y;
    }

    /// @notice Computes x^n in WAD (1e18) fixed-point precision using exponentiation by squaring.
    function rpowWad(uint256 x, uint256 n) internal pure returns (uint256 z) {
        z = n % 2 != 0 ? x : WAD;
        for (n /= 2; n != 0; n /= 2) {
            x = (x * x + WAD / 2) / WAD;
            if (n % 2 != 0) {
                z = (z * x + WAD / 2) / WAD;
            }
        }
    }

    /// @notice Computes total exponential daily fee rate over `durationDays`:
    ///         sum_{t=1..d} dailyBase * (1 + timeFactor)^(t - 1)
    ///         = dailyBase * ((1 + timeFactor)^d - 1) / timeFactor
    function computeExponentialDailyFeeRate(
        uint256 dailyBaseWad,
        uint256 timeFactorWad,
        uint256 durationDays
    ) internal pure returns (uint256) {
        if (durationDays == 0 || dailyBaseWad == 0) return 0;
        if (timeFactorWad == 0) return dailyBaseWad * durationDays;

        uint256 compounded = rpowWad(WAD + timeFactorWad, durationDays);
        uint256 numerator = compounded - WAD;
        return divWad(mulWad(dailyBaseWad, numerator), timeFactorWad);
    }

    function safeTransfer(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.transfer.selector, to, amount));
        require(ok && (data.length == 0 || abi.decode(data, (bool))), "WadMath: TRANSFER_FAILED");
    }

    function safeTransferFrom(address token, address from, address to, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok, bytes memory data) =
            token.call(abi.encodeWithSelector(IERC20.transferFrom.selector, from, to, amount));
        require(ok && (data.length == 0 || abi.decode(data, (bool))), "WadMath: TRANSFER_FROM_FAILED");
    }

    function safeApprove(address token, address spender, uint256 amount) internal {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.approve.selector, spender, amount));
        require(ok && (data.length == 0 || abi.decode(data, (bool))), "WadMath: APPROVE_FAILED");
    }
}
