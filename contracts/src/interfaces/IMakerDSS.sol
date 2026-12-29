// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Minimal Maker / Sky Multi-Collateral Dai (DSS) core interfaces.
interface IVat {
    /// @return Art Total normalized debt [wad]
    /// @return rate Accumulated stability fee rate [ray]
    /// @return spot Price with safety margin [ray]
    /// @return line Debt ceiling [rad]
    /// @return dust Debt floor [rad]
    function ilks(bytes32 ilk)
        external
        view
        returns (uint256 Art, uint256 rate, uint256 spot, uint256 line, uint256 dust);

    /// @return ink Locked collateral [wad]
    /// @return art Normalized debt [wad]
    function urns(bytes32 ilk, address urn) external view returns (uint256 ink, uint256 art);

    function dai(address usr) external view returns (uint256);
    function gem(bytes32 ilk, address usr) external view returns (uint256);
    function hope(address usr) external;
    function nope(address usr) external;
    function can(address owner, address usr) external view returns (uint256);
}

interface ICdpManager {
    function open(bytes32 ilk, address usr) external returns (uint256 cdp);
    function give(uint256 cdp, address dst) external;
    function frob(uint256 cdp, int256 dink, int256 dart) external;
    function flux(uint256 cdp, address dst, uint256 wad) external;
    function move(uint256 cdp, address dst, uint256 rad) external;
    function urns(uint256 cdp) external view returns (address);
    function ilks(uint256 cdp) external view returns (bytes32);
    function owns(uint256 cdp) external view returns (address);
    function cdpAllow(uint256 cdp, address usr, uint256 ok) external;
    function cdpCan(address owner, uint256 cdp, address usr) external view returns (uint256);
}

interface IDaiJoin {
    function vat() external view returns (address);
    function dai() external view returns (address);
    function join(address usr, uint256 wad) external;
    function exit(address usr, uint256 wad) external;
}

interface IGemJoin {
    function vat() external view returns (address);
    function ilk() external view returns (bytes32);
    function gem() external view returns (address);
    function dec() external view returns (uint256);
    function join(address usr, uint256 wad) external;
    function exit(address usr, uint256 wad) external;
}

interface ISpotter {
    /// @return pip Price feed address
    /// @return mat Liquidation ratio [ray] (e.g. 1.25e27 = 125% -> LLTV = 80%)
    function ilks(bytes32 ilk) external view returns (address pip, uint256 mat);
}

interface IJug {
    function drip(bytes32 ilk) external returns (uint256 rate);
}
