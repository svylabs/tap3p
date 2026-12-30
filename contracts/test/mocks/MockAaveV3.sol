// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "../../src/interfaces/IERC20.sol";
import {IAaveV3DataProvider, IAaveV3Oracle, IAaveV3Pool} from "../../src/interfaces/IAaveV3.sol";
import {WadMath} from "../../src/libraries/WadMath.sol";

/// @notice Minimal Aave v3 aToken / VariableDebtToken mock whose balances are controlled by MockAaveV3Pool.
contract MockAaveToken is IERC20 {
    string public name;
    string public symbol;
    uint8 public immutable override decimals;
    address public immutable pool;

    uint256 public override totalSupply;
    mapping(address => uint256) public override balanceOf;
    mapping(address => mapping(address => uint256)) public override allowance;

    constructor(string memory _name, string memory _symbol, uint8 _decimals, address _pool) {
        name = _name;
        symbol = _symbol;
        decimals = _decimals;
        pool = _pool;
    }

    modifier onlyPool() {
        require(msg.sender == pool, "MockAaveToken/only-pool");
        _;
    }

    function mint(address to, uint256 amount) external onlyPool {
        totalSupply += amount;
        balanceOf[to] += amount;
    }

    function burn(address from, uint256 amount) external onlyPool {
        require(balanceOf[from] >= amount, "MockAaveToken/insufficient");
        balanceOf[from] -= amount;
        totalSupply -= amount;
    }

    function approve(address spender, uint256 amount) external override returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address, uint256) external pure override returns (bool) {
        revert("MockAaveToken/non-transferable");
    }

    function transferFrom(address, address, uint256) external pure override returns (bool) {
        revert("MockAaveToken/non-transferable");
    }

    function transferUnderlying(address underlying, address to, uint256 amount) external onlyPool {
        WadMath.safeTransfer(underlying, to, amount);
    }
}

/// @notice Configurable Aave v3 Oracle mock (8-decimal USD base currency).
contract MockAaveV3Oracle is IAaveV3Oracle {
    mapping(address => uint256) public prices;

    function setAssetPrice(address asset, uint256 priceBase8) external {
        prices[asset] = priceBase8;
    }

    function getAssetPrice(address asset) external view override returns (uint256) {
        return prices[asset];
    }
}

/// @notice High-fidelity Aave v3 Pool + ProtocolDataProvider mock enforcing:
///         - Per-user aToken & variableDebtToken balances
///         - Strict msg.sender == onBehalfOf on borrow & withdraw (no credit delegation)
///         - Exact Aave v3 Health Factor >= 1.0 check on borrow & withdraw
///         - Reserve idle liquidity check on borrow & withdraw
contract MockAaveV3Pool is IAaveV3Pool, IAaveV3DataProvider {
    uint256 public constant WAD = 1e18;

    struct Reserve {
        address aToken;
        address varDebtToken;
        uint8 decimals;
        uint256 ltvBps;
        uint256 liqThresholdBps;
        bool active;
    }

    MockAaveV3Oracle public immutable oracle;
    address[] public reserveList;
    mapping(address => Reserve) public reserves;

    constructor(address _oracle) {
        oracle = MockAaveV3Oracle(_oracle);
    }

    function initReserve(address asset, uint8 dec, uint256 ltvBps, uint256 liqThresholdBps)
        external
        returns (address aToken, address varDebtToken)
    {
        require(!reserves[asset].active, "Aave/reserve-exists");
        aToken = address(new MockAaveToken("aToken", "aTKN", dec, address(this)));
        varDebtToken = address(new MockAaveToken("varDebt", "vDEBT", dec, address(this)));
        reserves[asset] = Reserve({
            aToken: aToken,
            varDebtToken: varDebtToken,
            decimals: dec,
            ltvBps: ltvBps,
            liqThresholdBps: liqThresholdBps,
            active: true
        });
        reserveList.push(asset);
    }

    function supply(address asset, uint256 amount, address onBehalfOf, uint16) external override {
        Reserve storage r = reserves[asset];
        require(r.active && amount > 0, "Aave/invalid-supply");
        WadMath.safeTransferFrom(asset, msg.sender, r.aToken, amount);
        MockAaveToken(r.aToken).mint(onBehalfOf, amount);
    }

    function withdraw(address asset, uint256 amount, address to) external override returns (uint256) {
        Reserve storage r = reserves[asset];
        require(r.active && amount > 0, "Aave/invalid-withdraw");
        MockAaveToken(r.aToken).burn(msg.sender, amount);
        require(_isHealthy(msg.sender), "Aave/health-factor-lower-than-liquidation-threshold");
        MockAaveToken(r.aToken).transferUnderlying(asset, to, amount);
        return amount;
    }

    function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16, address onBehalfOf)
        external
        override
    {
        Reserve storage r = reserves[asset];
        require(r.active && amount > 0 && interestRateMode == 2, "Aave/invalid-borrow");
        require(msg.sender == onBehalfOf, "Aave/no-credit-delegation");
        require(IERC20(asset).balanceOf(r.aToken) >= amount, "Aave/insufficient-liquidity");

        MockAaveToken(r.varDebtToken).mint(onBehalfOf, amount);
        require(_isHealthy(onBehalfOf), "Aave/collateral-cannot-cover-new-borrow");
        MockAaveToken(r.aToken).transferUnderlying(asset, msg.sender, amount);
    }

    function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf)
        external
        override
        returns (uint256 repaid)
    {
        Reserve storage r = reserves[asset];
        require(r.active && interestRateMode == 2, "Aave/invalid-repay");
        uint256 debt = MockAaveToken(r.varDebtToken).balanceOf(onBehalfOf);
        repaid = amount > debt ? debt : amount;
        if (repaid == 0) return 0;

        WadMath.safeTransferFrom(asset, msg.sender, r.aToken, repaid);
        MockAaveToken(r.varDebtToken).burn(onBehalfOf, repaid);
    }

    function setUserUseReserveAsCollateral(address, bool) external override {}

    function getUserAccountData(address user)
        external
        view
        override
        returns (
            uint256 totalCollateralBase,
            uint256 totalDebtBase,
            uint256 availableBorrowsBase,
            uint256 currentLiquidationThreshold,
            uint256 ltv,
            uint256 healthFactor
        )
    {
        uint256 weightedLiq = 0;
        uint256 weightedLtv = 0;
        for (uint256 i = 0; i < reserveList.length; i++) {
            address asset = reserveList[i];
            Reserve storage r = reserves[asset];
            uint256 price = oracle.getAssetPrice(asset);
            uint256 unit = 10 ** uint256(r.decimals);

            uint256 coll = MockAaveToken(r.aToken).balanceOf(user);
            if (coll > 0) {
                uint256 val = (coll * price) / unit;
                totalCollateralBase += val;
                weightedLiq += val * r.liqThresholdBps;
                weightedLtv += val * r.ltvBps;
            }
            uint256 debt = MockAaveToken(r.varDebtToken).balanceOf(user);
            if (debt > 0) {
                totalDebtBase += (debt * price) / unit;
            }
        }
        currentLiquidationThreshold = totalCollateralBase > 0 ? weightedLiq / totalCollateralBase : 0;
        ltv = totalCollateralBase > 0 ? weightedLtv / totalCollateralBase : 0;
        uint256 maxBorrow = (totalCollateralBase * ltv) / 10_000;
        availableBorrowsBase = maxBorrow > totalDebtBase ? maxBorrow - totalDebtBase : 0;
        healthFactor = totalDebtBase > 0
            ? ((totalCollateralBase * currentLiquidationThreshold) / 10_000) * WAD / totalDebtBase
            : type(uint256).max;
    }

    function getReserveTokensAddresses(address asset)
        external
        view
        override
        returns (address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress)
    {
        Reserve storage r = reserves[asset];
        return (r.aToken, address(0), r.varDebtToken);
    }

    function getReserveConfigurationData(address asset)
        external
        view
        override
        returns (
            uint256 decimals,
            uint256 ltv,
            uint256 liquidationThreshold,
            uint256 liquidationBonus,
            uint256 reserveFactor,
            bool usageAsCollateralEnabled,
            bool borrowingEnabled,
            bool stableBorrowRateEnabled,
            bool isActive,
            bool isFrozen
        )
    {
        Reserve storage r = reserves[asset];
        return (r.decimals, r.ltvBps, r.liqThresholdBps, 10500, 1000, true, true, false, r.active, false);
    }

    function _isHealthy(address user) internal view returns (bool) {
        (uint256 totalCollateralBase, uint256 totalDebtBase,, uint256 liqThreshold,,) =
            this.getUserAccountData(user);
        if (totalDebtBase == 0) return true;
        return (totalCollateralBase * liqThreshold) / 10_000 >= totalDebtBase;
    }
}
