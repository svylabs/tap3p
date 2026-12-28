// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "./interfaces/IERC20.sol";
import {ILendingAdapter} from "./interfaces/ILendingAdapter.sol";
import {WadMath} from "./libraries/WadMath.sol";

/// @title UnderwriterPool
/// @notice Configurable stablecoin underwriting pool powering tap3p's Instant Protection model.
///         Charges a configurable base daily protection fee compounded by an exponential daily time factor.
contract UnderwriterPool {
    using WadMath for uint256;

    struct PoolParams {
        uint256 baseDailyFeeWad; // e.g., 0.0005e18 = 0.05% per day
        uint256 timeFactorWad; // e.g., 0.03e18 = +3.0% compounding per additional day
        uint256 riskSpreadMultiplierWad; // extra daily fee per 100% LTV above 50%
        uint256 maxCoveragePerLoan; // max stablecoin coverage per position
        uint256 maxUtilizationWad; // e.g., 0.85e18 = 85% cap
        uint32 minDurationDays; // min protection duration (days)
        uint32 maxDurationDays; // max protection duration (days)
        uint256 maxInitialLtvWad; // e.g., 0.78e18 = 78%
        uint256 minProtectedHfWad; // e.g., 1.50e18 = 1.50x
    }

    address public immutable hub;
    address public immutable asset; // Stablecoin (e.g., DAI / USDS / USDC)
    address public owner;

    PoolParams public params;

    mapping(address => bool) public allowedAdapters;
    mapping(address => bool) public allowedCollaterals;

    // Share-based LP accounting
    uint256 public totalShares;
    mapping(address => uint256) public sharesOf;

    uint256 public deployedLiquidity;
    uint256 public earnedFees;
    uint256 public realizedLoss;

    uint256 private _locked = 1;

    event Deposited(address indexed lp, uint256 assets, uint256 shares);
    event Withdrawn(address indexed lp, uint256 assets, uint256 shares);
    event ParamsUpdated(PoolParams newParams);
    event AdapterAllowanceUpdated(address indexed adapter, bool allowed);
    event CollateralAllowanceUpdated(address indexed collateral, bool allowed);
    event Underwritten(address indexed adapter, bytes32 indexed positionId, uint256 coverage, uint256 feeAmount);
    event Settled(uint256 principalDeployed, uint256 principalRecovered, uint256 badDebt);

    error OnlyOwner();
    error OnlyHub();
    error Reentrancy();
    error ZeroAmount();
    error InsufficientIdleLiquidity();
    error Ineligible(string reason);

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    modifier onlyHub() {
        if (msg.sender != hub) revert OnlyHub();
        _;
    }

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(address _hub, address _asset, address _owner, PoolParams memory _params) {
        hub = _hub;
        asset = _asset;
        owner = _owner;
        params = _params;
    }

    // -------------------------------------------------------------------------
    // Admin Configuration
    // -------------------------------------------------------------------------

    function setParams(PoolParams calldata _params) external onlyOwner {
        params = _params;
        emit ParamsUpdated(_params);
    }

    function setAllowedAdapter(address adapter, bool allowed) external onlyOwner {
        allowedAdapters[adapter] = allowed;
        emit AdapterAllowanceUpdated(adapter, allowed);
    }

    function setAllowedCollateral(address collateral, bool allowed) external onlyOwner {
        allowedCollaterals[collateral] = allowed;
        emit CollateralAllowanceUpdated(collateral, allowed);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "ZERO_OWNER");
        owner = newOwner;
    }

    // -------------------------------------------------------------------------
    // LP Deposit & Withdraw
    // -------------------------------------------------------------------------

    function idleLiquidity() public view returns (uint256) {
        return IERC20(asset).balanceOf(address(this));
    }

    function totalAssets() public view returns (uint256) {
        return idleLiquidity() + deployedLiquidity;
    }

    function availableForUnderwriting() public view returns (uint256) {
        uint256 maxDeployable = totalAssets().mulWad(params.maxUtilizationWad);
        if (deployedLiquidity >= maxDeployable) return 0;
        uint256 capRemaining = maxDeployable - deployedLiquidity;
        uint256 idle = idleLiquidity();
        return capRemaining < idle ? capRemaining : idle;
    }

    function deposit(uint256 assets) external nonReentrant returns (uint256 shares) {
        if (assets == 0) revert ZeroAmount();
        uint256 currentAssets = totalAssets();
        shares = (totalShares == 0 || currentAssets == 0) ? assets : (assets * totalShares) / currentAssets;
        if (shares == 0) revert ZeroAmount();

        totalShares += shares;
        sharesOf[msg.sender] += shares;

        WadMath.safeTransferFrom(asset, msg.sender, address(this), assets);
        emit Deposited(msg.sender, assets, shares);
    }

    function withdraw(uint256 shares) external nonReentrant returns (uint256 assets) {
        if (shares == 0 || shares > sharesOf[msg.sender]) revert ZeroAmount();
        assets = (shares * totalAssets()) / totalShares;
        if (assets > idleLiquidity()) revert InsufficientIdleLiquidity();

        totalShares -= shares;
        sharesOf[msg.sender] -= shares;

        WadMath.safeTransfer(asset, msg.sender, assets);
        emit Withdrawn(msg.sender, assets, shares);
    }

    // -------------------------------------------------------------------------
    // Quoting & Underwriting (Called by Tap3pHub)
    // -------------------------------------------------------------------------

    function quote(
        address adapter,
        bytes32 positionId,
        uint256 coverage,
        uint32 durationDays
    ) public view returns (bool eligible, uint256 feeRateWad, uint256 feeAmount, string memory reason) {
        if (!allowedAdapters[adapter]) return (false, 0, 0, "ADAPTER_NOT_ALLOWED");
        if (coverage == 0 || coverage > params.maxCoveragePerLoan) return (false, 0, 0, "COVERAGE_OUT_OF_BOUNDS");
        if (durationDays < params.minDurationDays || durationDays > params.maxDurationDays) {
            return (false, 0, 0, "DURATION_OUT_OF_BOUNDS");
        }
        if (coverage > availableForUnderwriting()) return (false, 0, 0, "INSUFFICIENT_POOL_LIQUIDITY");

        ILendingAdapter.PositionState memory st = ILendingAdapter(adapter).getPositionState(positionId);
        if (st.stablecoin != asset) return (false, 0, 0, "STABLECOIN_MISMATCH");
        if (!allowedCollaterals[st.collateralToken]) return (false, 0, 0, "COLLATERAL_NOT_ALLOWED");
        if (st.collateralValueWad == 0 || st.debtWad == 0) return (false, 0, 0, "EMPTY_POSITION");
        if (coverage > st.debtWad) return (false, 0, 0, "COVERAGE_EXCEEDS_DEBT");

        uint256 initialLtvWad = st.debtWad.divWad(st.collateralValueWad);
        if (initialLtvWad > params.maxInitialLtvWad) return (false, 0, 0, "INITIAL_LTV_TOO_HIGH");

        uint256 protectedDebt = st.debtWad - coverage;
        if (protectedDebt > 0) {
            uint256 protectedHfWad = st.collateralValueWad.mulWad(st.lltvWad).divWad(protectedDebt);
            if (protectedHfWad < params.minProtectedHfWad) return (false, 0, 0, "PROTECTED_HF_TOO_LOW");
        }

        // Exponential daily fee pricing:
        // dailyBaseWithRisk = baseDailyFeeWad + max(0, initialLtv - 0.50) * riskSpreadMultiplierWad
        // totalRate = sum_{t=1..d} dailyBaseWithRisk * (1 + timeFactor)^(t - 1)
        uint256 ltvExcess = initialLtvWad > 0.5e18 ? initialLtvWad - 0.5e18 : 0;
        uint256 dailyBaseWithRisk = params.baseDailyFeeWad + ltvExcess.mulWad(params.riskSpreadMultiplierWad);

        feeRateWad = WadMath.computeExponentialDailyFeeRate(dailyBaseWithRisk, params.timeFactorWad, durationDays);
        feeAmount = coverage.mulWadUp(feeRateWad);

        return (true, feeRateWad, feeAmount, "");
    }

    function underwrite(
        address adapter,
        bytes32 positionId,
        uint256 coverage,
        uint32 durationDays
    ) external onlyHub nonReentrant returns (uint256 feeAmount) {
        (bool eligible,, uint256 quotedFee, string memory reason) = quote(adapter, positionId, coverage, durationDays);
        if (!eligible) revert Ineligible(reason);

        deployedLiquidity += coverage;
        earnedFees += quotedFee;

        WadMath.safeTransfer(asset, hub, coverage);
        emit Underwritten(adapter, positionId, coverage, quotedFee);
        return quotedFee;
    }

    /// @notice Called by Tap3pHub after transferring recovered principal back to this pool.
    function onSettlement(uint256 principalDeployed, uint256 principalRecovered) external onlyHub nonReentrant {
        deployedLiquidity = deployedLiquidity > principalDeployed ? deployedLiquidity - principalDeployed : 0;
        uint256 badDebt = principalDeployed > principalRecovered ? principalDeployed - principalRecovered : 0;
        if (badDebt > 0) {
            realizedLoss += badDebt;
        }
        emit Settled(principalDeployed, principalRecovered, badDebt);
    }
}
