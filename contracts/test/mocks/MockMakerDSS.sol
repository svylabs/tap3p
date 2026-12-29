// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ICdpManager, IDaiJoin, IGemJoin, IJug, ISpotter, IVat} from "../../src/interfaces/IMakerDSS.sol";
import {MockERC20} from "./MockERC20.sol";

/// @notice High-fidelity mock of Maker / Sky DSS (Vat, CdpManager, DaiJoin, GemJoin, Spotter, Jug)
///         enforcing exact Maker collateralization invariants (ink * spot >= art * rate).
contract MockVat is IVat {
    uint256 public constant RAY = 1e27;

    struct Ilk {
        uint256 Art;
        uint256 rate;
        uint256 spot;
        uint256 line;
        uint256 dust;
    }

    struct Urn {
        uint256 ink;
        uint256 art;
    }

    mapping(bytes32 => Ilk) public override ilks;
    mapping(bytes32 => mapping(address => Urn)) public override urns;
    mapping(address => uint256) public override dai;
    mapping(bytes32 => mapping(address => uint256)) public override gem;
    mapping(address => mapping(address => uint256)) public override can;

    function initIlk(bytes32 ilk, uint256 rate, uint256 spot) external {
        ilks[ilk] = Ilk({Art: 0, rate: rate, spot: spot, line: type(uint256).max, dust: 0});
    }

    function setSpot(bytes32 ilk, uint256 spot) external {
        ilks[ilk].spot = spot;
    }

    function hope(address usr) external override {
        can[msg.sender][usr] = 1;
    }

    function nope(address usr) external override {
        can[msg.sender][usr] = 0;
    }

    function _wish(address bit, address usr) internal view returns (bool) {
        return bit == usr || can[bit][usr] == 1;
    }

    function slip(bytes32 ilk, address usr, int256 wad) external {
        if (wad >= 0) gem[ilk][usr] += uint256(wad);
        else gem[ilk][usr] -= uint256(-wad);
    }

    function move(address src, address dst, uint256 rad) external {
        require(_wish(src, msg.sender), "Vat/not-allowed");
        require(dai[src] >= rad, "Vat/insufficient-dai");
        dai[src] -= rad;
        dai[dst] += rad;
    }

    function flux(bytes32 ilk, address src, address dst, uint256 wad) external {
        require(_wish(src, msg.sender), "Vat/not-allowed");
        require(gem[ilk][src] >= wad, "Vat/insufficient-gem");
        gem[ilk][src] -= wad;
        gem[ilk][dst] += wad;
    }

    function frob(bytes32 ilk, address u, address v, address w, int256 dink, int256 dart) external {
        // Enforce real Maker DSS Vat authorization rules
        require(dink >= 0 || _wish(u, msg.sender), "Vat/not-allowed-u");
        require(dart <= 0 || _wish(u, msg.sender), "Vat/not-allowed-u");
        require(dink <= 0 || _wish(v, msg.sender), "Vat/not-allowed-v");
        require(dart >= 0 || _wish(w, msg.sender), "Vat/not-allowed-w");

        Urn storage urn = urns[ilk][u];
        Ilk storage i = ilks[ilk];

        if (dink >= 0) {
            urn.ink += uint256(dink);
            gem[ilk][v] -= uint256(dink);
        } else {
            uint256 out = uint256(-dink);
            urn.ink -= out;
            gem[ilk][v] += out;
        }

        if (dart >= 0) {
            uint256 addArt = uint256(dart);
            urn.art += addArt;
            i.Art += addArt;
            dai[w] += addArt * i.rate;
        } else {
            uint256 subArt = uint256(-dart);
            urn.art -= subArt;
            i.Art -= subArt;
            uint256 rad = subArt * i.rate;
            if (dai[w] >= rad) dai[w] -= rad;
            else dai[w] = 0;
        }

        // Enforce Maker collateralization check when increasing debt or removing collateral
        if (dart > 0 || dink < 0) {
            require(urn.ink * i.spot >= urn.art * i.rate, "Vat/not-safe");
        }
    }

    function mintDaiRad(address usr, uint256 rad) external {
        dai[usr] += rad;
    }

    function burnDaiRad(address usr, uint256 rad) external {
        require(_wish(usr, msg.sender), "Vat/not-allowed");
        require(dai[usr] >= rad, "Vat/insufficient-dai");
        dai[usr] -= rad;
    }
}

/// @notice Minimal UrnHandler matching Maker DssCdpManager: authorizes only CdpManager in Vat.
contract MockUrnHandler {
    constructor(address vat) {
        IVat(vat).hope(msg.sender);
    }
}

contract MockCdpManager is ICdpManager {
    MockVat public immutable vat;
    uint256 public cdpi;

    mapping(uint256 => address) public override urns;
    mapping(uint256 => bytes32) public override ilks;
    mapping(uint256 => address) public override owns;
    mapping(address => mapping(uint256 => mapping(address => uint256))) public override cdpCan;

    constructor(address _vat) {
        vat = MockVat(_vat);
    }

    function open(bytes32 ilk, address usr) external override returns (uint256 cdp) {
        cdp = ++cdpi;
        owns[cdp] = usr;
        ilks[cdp] = ilk;
        urns[cdp] = address(new MockUrnHandler(address(vat)));
    }

    modifier cdpAllowed(uint256 cdp) {
        address owner = owns[cdp];
        require(msg.sender == owner || cdpCan[owner][cdp][msg.sender] == 1, "CdpManager/not-allowed");
        _;
    }

    function cdpAllow(uint256 cdp, address usr, uint256 ok) external override cdpAllowed(cdp) {
        cdpCan[owns[cdp]][cdp][usr] = ok;
    }

    function give(uint256 cdp, address dst) external override cdpAllowed(cdp) {
        require(dst != address(0), "CdpManager/dst-zero");
        owns[cdp] = dst;
    }

    function frob(uint256 cdp, int256 dink, int256 dart) external override cdpAllowed(cdp) {
        address urn = urns[cdp];
        vat.frob(ilks[cdp], urn, urn, urn, dink, dart);
    }

    function flux(uint256 cdp, address dst, uint256 wad) external override cdpAllowed(cdp) {
        vat.flux(ilks[cdp], urns[cdp], dst, wad);
    }

    function move(uint256 cdp, address dst, uint256 rad) external override cdpAllowed(cdp) {
        vat.move(urns[cdp], dst, rad);
    }
}

contract MockDaiJoin is IDaiJoin {
    uint256 public constant RAY = 1e27;
    address public immutable override vat;
    address public immutable override dai;

    constructor(address _vat, address _dai) {
        vat = _vat;
        dai = _dai;
    }

    function join(address usr, uint256 wad) external override {
        MockERC20(dai).transferFrom(msg.sender, address(this), wad);
        MockERC20(dai).burn(address(this), wad);
        MockVat(vat).mintDaiRad(usr, wad * RAY);
    }

    function exit(address usr, uint256 wad) external override {
        MockVat(vat).burnDaiRad(msg.sender, wad * RAY);
        MockERC20(dai).mint(usr, wad);
    }
}

contract MockGemJoin is IGemJoin {
    address public immutable override vat;
    bytes32 public immutable override ilk;
    address public immutable override gem;
    uint256 public immutable override dec = 18;

    constructor(address _vat, bytes32 _ilk, address _gem) {
        vat = _vat;
        ilk = _ilk;
        gem = _gem;
    }

    function join(address usr, uint256 wad) external override {
        MockERC20(gem).transferFrom(msg.sender, address(this), wad);
        MockVat(vat).slip(ilk, usr, int256(wad));
    }

    function exit(address usr, uint256 wad) external override {
        MockVat(vat).slip(ilk, msg.sender, -int256(wad));
        MockERC20(gem).transfer(usr, wad);
    }
}

contract MockSpotter is ISpotter {
    mapping(bytes32 => address) internal _pip;
    mapping(bytes32 => uint256) internal _mat;

    function setIlk(bytes32 ilk, uint256 mat) external {
        _mat[ilk] = mat;
    }

    function ilks(bytes32 ilk) external view override returns (address pip, uint256 mat) {
        return (_pip[ilk], _mat[ilk]);
    }
}

contract MockJug is IJug {
    MockVat public immutable vat;

    constructor(address _vat) {
        vat = MockVat(_vat);
    }

    function drip(bytes32 ilk) external view override returns (uint256 rate) {
        (, rate,,,) = vat.ilks(ilk);
    }
}
