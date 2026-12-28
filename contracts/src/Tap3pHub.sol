// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "./interfaces/IERC20.sol";
import {ILendingAdapter} from "./interfaces/ILendingAdapter.sol";
import {ISwapRouter} from "./interfaces/ISwapRouter.sol";
import {UnderwriterPool} from "./UnderwriterPool.sol";
import {WadMath} from "./libraries/WadMath.sol";

/// @title Tap3pHub
/// @notice Protocol-agnostic liquidation protection coordinator supporting:
///         1) Fill-or-Kill (FOK) intent-based syndicated underwriting
///         2) Instant underwriting via configurable UnderwriterPools
///         3) Deterministic two-stage expiry settlement (re-borrow first, fallback collateral sale second)
contract Tap3pHub {
    using WadMath for uint256;

    enum FundingModel {
        FILL_OR_KILL,
        INSTANT_POOL
    }

    enum ProtectionStatus {
        NONE,
        PENDING_FOK,
        ACTIVE,
        KILLED_REFUNDED,
        SETTLED_REBORROW,
        SETTLED_FALLBACK,
        SETTLED_EARLY
    }

    struct Protection {
        uint256 id;
        address borrower;
        address adapter;
        bytes32 positionId;
        address stablecoin;
        FundingModel model;
        ProtectionStatus status;
        address pool; // non-zero for INSTANT_POOL
        uint256 targetCoverage;
        uint256 filledAmount;
        uint256 totalFee;
        uint32 durationDays;
        uint64 fundingDeadline; // FOK deadline
        uint64 activatedAt;
        uint64 expiresAt;
        uint256 principalRecovered; // Settled principal available for FOK underwriters
    }

    address public owner;
    ISwapRouter public swapRouter;

    mapping(address => bool) public registeredAdapters;
    mapping(address => bool) public registeredPools;

    // Enforces at most one pending or active protection per (adapter, positionId) at a time (no concurrent protections)
    mapping(address => mapping(bytes32 => uint256)) public activeProtectionForPosition;
    // Full sequential history of all protection IDs ever created for (adapter, positionId)
    mapping(address => mapping(bytes32 => uint256[])) internal _positionProtections;

    uint256 public nextProtectionId = 1;
    mapping(uint256 => Protection) public protections;

    // FOK per-underwriter accounting
    mapping(uint256 => mapping(address => uint256)) public fokContributions;
    mapping(uint256 => mapping(address => bool)) public fokClaimed;

    uint256 private _locked = 1;

    event AdapterRegistered(address indexed adapter, bool allowed);
    event PoolRegistered(address indexed pool, bool allowed);
    event SwapRouterUpdated(address indexed swapRouter);

    event FokIntentCreated(
        uint256 indexed protectionId,
        address indexed borrower,
        address indexed adapter,
        bytes32 positionId,
        uint256 targetCoverage,
        uint32 durationDays,
        uint256 totalFee,
        uint64 fundingDeadline
    );
    event FokIntentFunded(
        uint256 indexed protectionId, address indexed underwriter, uint256 amount, uint256 totalFilled
    );
    event FokIntentKilled(uint256 indexed protectionId);
    event ProtectionActivated(uint256 indexed protectionId, FundingModel model, uint256 coverage, uint64 expiresAt);
    event ProtectionSettled(
        uint256 indexed protectionId,
        ProtectionStatus status,
        uint256 reborrowed,
        uint256 collateralSold,
        uint256 recoveredTotal
    );
    event EarlyRepaid(uint256 indexed protectionId, address indexed borrower, uint256 repaidAmount);
    event UnderwriterClaimed(uint256 indexed protectionId, address indexed underwriter, uint256 payout);

    error OnlyOwner();
    error Reentrancy();
    error AdapterNotRegistered();
    error PoolNotRegistered();
    error PositionAlreadyProtected();
    error NotPositionOwner();
    error PositionNotEncumbranceReady();
    error InvalidParams();
    error InvalidStatus();
    error DeadlinePassed();
    error DeadlineNotReached();
    error NotExpiredYet();
    error NothingToClaim();

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(address _owner, address _swapRouter) {
        owner = _owner;
        swapRouter = ISwapRouter(_swapRouter);
    }

    // -------------------------------------------------------------------------
    // Protocol Registry (Plug in Maker, Morpho, Euler, Aave, etc.)
    // -------------------------------------------------------------------------

    function setAdapter(address adapter, bool allowed) external onlyOwner {
        registeredAdapters[adapter] = allowed;
        emit AdapterRegistered(adapter, allowed);
    }

    function setPool(address pool, bool allowed) external onlyOwner {
        registeredPools[pool] = allowed;
        emit PoolRegistered(pool, allowed);
    }

    function setSwapRouter(address _swapRouter) external onlyOwner {
        swapRouter = ISwapRouter(_swapRouter);
        emit SwapRouterUpdated(_swapRouter);
    }

    function getPositionProtections(address adapter, bytes32 positionId) external view returns (uint256[] memory) {
        return _positionProtections[adapter][positionId];
    }

    // -------------------------------------------------------------------------
    // Model 1: Fill-or-Kill (Intent-Based) Underwriting
    // -------------------------------------------------------------------------

    function createFokIntent(
        address adapter,
        bytes32 positionId,
        uint256 coverage,
        uint32 durationDays,
        uint256 totalFee,
        uint64 fundingDeadline
    ) external nonReentrant returns (uint256 protectionId) {
        if (!registeredAdapters[adapter]) revert AdapterNotRegistered();
        if (activeProtectionForPosition[adapter][positionId] != 0) revert PositionAlreadyProtected();
        if (coverage == 0 || durationDays == 0 || fundingDeadline <= block.timestamp) revert InvalidParams();

        ILendingAdapter.PositionState memory st = ILendingAdapter(adapter).getPositionState(positionId);
        if (st.owner != msg.sender) revert NotPositionOwner();
        if (!ILendingAdapter(adapter).verifyEncumbranceReady(positionId, address(this))) {
            revert PositionNotEncumbranceReady();
        }
        if (coverage > st.debtWad) revert InvalidParams();

        // Escrow borrower's upfront fee
        if (totalFee > 0) {
            WadMath.safeTransferFrom(st.stablecoin, msg.sender, address(this), totalFee);
        }

        protectionId = nextProtectionId++;
        protections[protectionId] = Protection({
            id: protectionId,
            borrower: msg.sender,
            adapter: adapter,
            positionId: positionId,
            stablecoin: st.stablecoin,
            model: FundingModel.FILL_OR_KILL,
            status: ProtectionStatus.PENDING_FOK,
            pool: address(0),
            targetCoverage: coverage,
            filledAmount: 0,
            totalFee: totalFee,
            durationDays: durationDays,
            fundingDeadline: fundingDeadline,
            activatedAt: 0,
            expiresAt: 0,
            principalRecovered: 0
        });

        activeProtectionForPosition[adapter][positionId] = protectionId;
        _positionProtections[adapter][positionId].push(protectionId);

        emit FokIntentCreated(
            protectionId, msg.sender, adapter, positionId, coverage, durationDays, totalFee, fundingDeadline
        );
    }

    function fundFokIntent(uint256 protectionId, uint256 amount) external nonReentrant {
        Protection storage p = protections[protectionId];
        if (p.status != ProtectionStatus.PENDING_FOK) revert InvalidStatus();
        if (block.timestamp > p.fundingDeadline) revert DeadlinePassed();
        if (amount == 0) revert InvalidParams();

        uint256 remaining = p.targetCoverage - p.filledAmount;
        uint256 applied = amount > remaining ? remaining : amount;

        WadMath.safeTransferFrom(p.stablecoin, msg.sender, address(this), applied);
        fokContributions[protectionId][msg.sender] += applied;
        p.filledAmount += applied;

        emit FokIntentFunded(protectionId, msg.sender, applied, p.filledAmount);

        // Fill-or-Kill activation trigger: activates strictly at 100% fill
        if (p.filledAmount == p.targetCoverage) {
            _activateProtection(p);
        }
    }

    /// @notice Permissionlessly kills an unfilled FOK intent once its deadline passes and refunds borrower's fee.
    function killExpiredFokIntent(uint256 protectionId) external nonReentrant {
        Protection storage p = protections[protectionId];
        if (p.status != ProtectionStatus.PENDING_FOK) revert InvalidStatus();
        if (block.timestamp <= p.fundingDeadline) revert DeadlineNotReached();

        p.status = ProtectionStatus.KILLED_REFUNDED;
        activeProtectionForPosition[p.adapter][p.positionId] = 0;

        if (p.totalFee > 0) {
            WadMath.safeTransfer(p.stablecoin, p.borrower, p.totalFee);
        }

        emit FokIntentKilled(protectionId);
    }

    /// @notice Allows FOK underwriters to withdraw 100% of their deposit if an intent was killed.
    function claimFokRefund(uint256 protectionId) external nonReentrant {
        Protection storage p = protections[protectionId];
        if (p.status != ProtectionStatus.KILLED_REFUNDED) revert InvalidStatus();
        if (fokClaimed[protectionId][msg.sender]) revert NothingToClaim();

        uint256 contributed = fokContributions[protectionId][msg.sender];
        if (contributed == 0) revert NothingToClaim();

        fokClaimed[protectionId][msg.sender] = true;
        WadMath.safeTransfer(p.stablecoin, msg.sender, contributed);
        emit UnderwriterClaimed(protectionId, msg.sender, contributed);
    }

    // -------------------------------------------------------------------------
    // Model 2: Instant Protection (Underwriter Pool)
    // -------------------------------------------------------------------------

    function activateInstantProtection(
        address adapter,
        bytes32 positionId,
        address pool,
        uint256 coverage,
        uint32 durationDays
    ) external nonReentrant returns (uint256 protectionId) {
        if (!registeredAdapters[adapter]) revert AdapterNotRegistered();
        if (!registeredPools[pool]) revert PoolNotRegistered();
        if (activeProtectionForPosition[adapter][positionId] != 0) revert PositionAlreadyProtected();

        ILendingAdapter.PositionState memory st = ILendingAdapter(adapter).getPositionState(positionId);
        if (st.owner != msg.sender) revert NotPositionOwner();
        if (!ILendingAdapter(adapter).verifyEncumbranceReady(positionId, address(this))) {
            revert PositionNotEncumbranceReady();
        }

        // UnderwriterPool validates all risk parameters, computes exponential daily fee, and sends `coverage` here
        uint256 feeAmount = UnderwriterPool(pool).underwrite(adapter, positionId, coverage, durationDays);

        // Collect borrower's upfront fee directly to the UnderwriterPool
        if (feeAmount > 0) {
            WadMath.safeTransferFrom(st.stablecoin, msg.sender, pool, feeAmount);
        }

        protectionId = nextProtectionId++;
        protections[protectionId] = Protection({
            id: protectionId,
            borrower: msg.sender,
            adapter: adapter,
            positionId: positionId,
            stablecoin: st.stablecoin,
            model: FundingModel.INSTANT_POOL,
            status: ProtectionStatus.PENDING_FOK, // immediately transitioned to ACTIVE below
            pool: pool,
            targetCoverage: coverage,
            filledAmount: coverage,
            totalFee: feeAmount,
            durationDays: durationDays,
            fundingDeadline: 0,
            activatedAt: 0,
            expiresAt: 0,
            principalRecovered: 0
        });

        activeProtectionForPosition[adapter][positionId] = protectionId;
        _positionProtections[adapter][positionId].push(protectionId);
        _activateProtection(protections[protectionId]);
    }

    // -------------------------------------------------------------------------
    // Early Self-Repayment & Two-Stage Expiry Settlement
    // -------------------------------------------------------------------------

    function earlyRepay(uint256 protectionId) external nonReentrant {
        Protection storage p = protections[protectionId];
        if (p.status != ProtectionStatus.ACTIVE) revert InvalidStatus();
        if (msg.sender != p.borrower) revert NotPositionOwner();

        WadMath.safeTransferFrom(p.stablecoin, msg.sender, address(this), p.filledAmount);

        p.status = ProtectionStatus.SETTLED_EARLY;
        p.principalRecovered = p.filledAmount;
        activeProtectionForPosition[p.adapter][p.positionId] = 0;
        ILendingAdapter(p.adapter).setEncumbered(p.positionId, false);

        if (p.model == FundingModel.INSTANT_POOL) {
            WadMath.safeTransfer(p.stablecoin, p.pool, p.filledAmount);
            UnderwriterPool(p.pool).onSettlement(p.filledAmount, p.filledAmount);
        }

        emit EarlyRepaid(protectionId, msg.sender, p.filledAmount);
    }

    /// @notice Permissionless two-stage settlement at expiry:
    ///         Stage 1: If collateral supports full re-borrow, re-borrow stablecoins (0 collateral sold).
    ///         Stage 2: Otherwise, seize & swap collateral (deleveraging underlying debt if needed to unlock
    ///                  additional collateral) to recover underwriter principal.
    function settle(uint256 protectionId, uint256 minSwapOut) external nonReentrant {
        Protection storage p = protections[protectionId];
        if (p.status != ProtectionStatus.ACTIVE) revert InvalidStatus();
        if (block.timestamp < p.expiresAt) revert NotExpiredYet();

        uint256 coverage = p.filledAmount;
        ILendingAdapter.PositionState memory st = ILendingAdapter(p.adapter).getPositionState(p.positionId);

        uint256 reborrowed = 0;
        uint256 collateralSold = 0;
        uint256 recoveredTotal = 0;
        ProtectionStatus finalStatus;

        if (st.maxSafeBorrowWad >= coverage) {
            // Stage 1: Full Re-Borrow (Happy Path — zero collateral sold)
            reborrowed = ILendingAdapter(p.adapter).borrowDebt(p.positionId, p.stablecoin, coverage, address(this));
            recoveredTotal = reborrowed;
            finalStatus = ProtectionStatus.SETTLED_REBORROW;
        } else {
            // Stage 2: Fallback Collateral Recovery (bounded deleverage loop to unlock collateral safely)
            finalStatus = ProtectionStatus.SETTLED_FALLBACK;
            uint256 daiHolding = 0;

            for (uint256 iter = 0; iter < 5 && daiHolding < coverage; iter++) {
                ILendingAdapter.PositionState memory pre = ILendingAdapter(p.adapter).getPositionState(p.positionId);
                uint256 maxSeize = type(uint256).max;
                if (pre.debtWad == 0 && pre.collateralValueWad > 0) {
                    // Only seize enough collateral (+5% slippage buffer) to cover remaining shortfall
                    uint256 remShortfall = coverage - daiHolding;
                    maxSeize = ((remShortfall * pre.collateralAmount) / pre.collateralValueWad).mulWadUp(1.05e18);
                }

                (address collateralToken, uint256 seized) =
                    ILendingAdapter(p.adapter).seizeCollateral(p.positionId, maxSeize, address(this));
                if (seized == 0) break;

                collateralSold += seized;
                WadMath.safeApprove(collateralToken, address(swapRouter), seized);
                uint256 swapOut = swapRouter.swapExactIn(
                    collateralToken, p.stablecoin, seized, iter == 0 ? minSwapOut : 0, address(this)
                );
                daiHolding += swapOut;

                if (daiHolding >= coverage) break;

                // If still short and underlying debt locks remaining collateral, repay underlying debt to unlock more
                ILendingAdapter.PositionState memory cur = ILendingAdapter(p.adapter).getPositionState(p.positionId);
                if (cur.debtWad == 0 || cur.collateralAmount == 0) break;

                uint256 toRepay = daiHolding > cur.debtWad ? cur.debtWad : daiHolding;
                if (toRepay == 0) break;
                WadMath.safeApprove(p.stablecoin, p.adapter, toRepay);
                uint256 repaid = ILendingAdapter(p.adapter).repayDebt(p.positionId, p.stablecoin, toRepay);
                daiHolding -= repaid;
            }

            // If still short after seizing, draw any remaining safe borrow headroom
            if (daiHolding < coverage) {
                uint256 remNeed = coverage - daiHolding;
                reborrowed = ILendingAdapter(p.adapter).borrowDebt(p.positionId, p.stablecoin, remNeed, address(this));
                daiHolding += reborrowed;
            }

            // Refund any surplus stablecoins above coverage back to the borrower
            if (daiHolding > coverage) {
                WadMath.safeTransfer(p.stablecoin, p.borrower, daiHolding - coverage);
                recoveredTotal = coverage;
            } else {
                recoveredTotal = daiHolding;
            }
        }

        p.status = finalStatus;
        p.principalRecovered = recoveredTotal;
        activeProtectionForPosition[p.adapter][p.positionId] = 0;
        ILendingAdapter(p.adapter).setEncumbered(p.positionId, false);

        if (p.model == FundingModel.INSTANT_POOL) {
            if (recoveredTotal > 0) {
                WadMath.safeTransfer(p.stablecoin, p.pool, recoveredTotal);
            }
            UnderwriterPool(p.pool).onSettlement(coverage, recoveredTotal);
        }

        emit ProtectionSettled(protectionId, finalStatus, reborrowed, collateralSold, recoveredTotal);
    }

    /// @notice Allows FOK underwriters to claim their pro-rata principal recovery + protection fee after settlement.
    function claimUnderwriterPayout(uint256 protectionId) external nonReentrant returns (uint256 payout) {
        Protection storage p = protections[protectionId];
        if (
            p.model != FundingModel.FILL_OR_KILL
                || (
                    p.status != ProtectionStatus.SETTLED_REBORROW && p.status != ProtectionStatus.SETTLED_FALLBACK
                        && p.status != ProtectionStatus.SETTLED_EARLY
                )
        ) revert InvalidStatus();
        if (fokClaimed[protectionId][msg.sender]) revert NothingToClaim();

        uint256 contributed = fokContributions[protectionId][msg.sender];
        if (contributed == 0) revert NothingToClaim();

        fokClaimed[protectionId][msg.sender] = true;

        uint256 principalShare = (contributed * p.principalRecovered) / p.filledAmount;
        uint256 feeShare = (contributed * p.totalFee) / p.filledAmount;
        payout = principalShare + feeShare;

        WadMath.safeTransfer(p.stablecoin, msg.sender, payout);
        emit UnderwriterClaimed(protectionId, msg.sender, payout);
    }

    // -------------------------------------------------------------------------
    // Internal Helpers
    // -------------------------------------------------------------------------

    function _activateProtection(Protection storage p) internal {
        p.status = ProtectionStatus.ACTIVE;
        p.activatedAt = uint64(block.timestamp);
        p.expiresAt = uint64(block.timestamp + uint256(p.durationDays) * 1 days);

        ILendingAdapter(p.adapter).setEncumbered(p.positionId, true);

        // Approve & deploy stablecoins to repay borrower's underlying debt
        WadMath.safeApprove(p.stablecoin, p.adapter, p.filledAmount);
        uint256 repaid = ILendingAdapter(p.adapter).repayDebt(p.positionId, p.stablecoin, p.filledAmount);
        require(repaid == p.filledAmount, "Tap3pHub: PARTIAL_REPAY");

        emit ProtectionActivated(p.id, p.model, p.filledAmount, p.expiresAt);
    }
}
