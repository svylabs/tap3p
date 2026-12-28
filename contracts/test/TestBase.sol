// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface Vm {
    function warp(uint256 newTimestamp) external;
    function prank(address msgSender) external;
    function startPrank(address msgSender) external;
    function stopPrank() external;
    function expectRevert() external;
    function expectRevert(bytes4 selector) external;
}

abstract contract TestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function assertEq(uint256 a, uint256 b, string memory err) internal pure {
        require(a == b, err);
    }

    function assertEq(address a, address b, string memory err) internal pure {
        require(a == b, err);
    }

    function assertTrue(bool cond, string memory err) internal pure {
        require(cond, err);
    }

    function assertGt(uint256 a, uint256 b, string memory err) internal pure {
        require(a > b, err);
    }

    function assertApproxEqRel(uint256 a, uint256 b, uint256 maxPctDeltaWad, string memory err) internal pure {
        if (a == b) return;
        uint256 diff = a > b ? a - b : b - a;
        uint256 denom = b > 0 ? b : 1;
        require((diff * 1e18) / denom <= maxPctDeltaWad, err);
    }
}
