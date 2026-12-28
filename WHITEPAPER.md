# tap3p: Protocol-Agnostic Liquidation Protection for Onchain Loans

**Version 0.2 — Updated Whitepaper**

---

## Abstract

Onchain collateralized lending protocols enforce solvency through hard liquidation thresholds. When collateral prices experience sharp drawdowns, borrowers face steep liquidation penalties (typically 5%–15%), adverse MEV execution, and forced realization of losses at local market bottoms. Existing mitigation tools either require borrowers to pre-commit idle capital, prematurely sell collateral to deleverage, or purchase expensive, illiquid derivatives.

**tap3p** introduces a protocol-agnostic liquidation protection mechanism powered by third-party capital across Maker/Sky, Morpho, Euler, Aave, and any compatible lending market. Borrowers open or connect a borrowing position and enable time-bounded protection (incremented in days) at any point during the loan's lifecycle—funding coverage either immediately from a configurable **Instant Underwriter Pool** (priced via a base daily fee plus an exponential daily time factor) or via a **Fill-or-Kill (FOK) Intent** syndicated by independent underwriters.

Once funded, tap3p temporarily injects stablecoins into the borrower's lending position—reducing debt and expanding the liquidation buffer—while encumbering the position to guarantee recovery. At expiry, tap3p executes a deterministic two-stage settlement: if the position supports full re-borrowing, tap3p re-borrows stablecoins to make underwriters whole with **zero collateral sold**; otherwise, tap3p executes a bounded seize-and-deleverage collateral recovery to repay underwriters while leaving residual collateral with the borrower.

By decoupling *temporary solvency liquidity* from *permanent collateral ownership*, tap3p lets borrowers buy time through volatility while stablecoin underwriters earn risk-adjusted yield.

---

## 1. Introduction & Motivation

### 1.1 The Cost of Onchain Liquidations

Decentralized lending protocols rely on over-collateralization and automated liquidations to protect lenders from bad debt. While effective for protocol solvency, this mechanism is punitive for borrowers:

1. **Direct Liquidation Penalties**: Borrowers lose a fixed liquidation bonus (often 5%–15% of liquidated collateral) plus gas and MEV slippage.
2. **Forced Capitulation at Local Bottoms**: Flash crashes and weekend liquidity crunches frequently trigger liquidations immediately before prices mean-revert, permanently impairing the borrower's upside.
3. **Capital Inefficiency of Self-Defense**: Maintaining an ultra-conservative Loan-to-Value (LTV) ratio or keeping idle stablecoins on standby drastically reduces capital efficiency.
4. **Limitations of Automated Deleveraging**: Existing protection tools (e.g., automated repay/boost keepers) defend Health Factors by *selling the borrower's collateral* as price drops—locking in losses during transient wicks.

### 1.2 The tap3p Thesis

Many borrowers do not need permanent debt reduction; they need **time-bounded third-party capital** to survive a volatility regime, an event catalyst, or a weekend drawdown without selling their collateral. Simultaneously, DeFi holds tens of billions of dollars in stablecoins seeking yield beyond baseline lending rates.

tap3p bridges these two sides through **temporary, underwritten debt relief**:
- **Borrowers** pay a transparent fee for a chosen number of days $d$ to temporarily offload a slice of their debt to third-party underwriters—offsetting underlying borrow interest during the protection window.
- **Underwriters** supply stablecoins either into configurable **Underwriter Pools** or directly into **Fill-or-Kill Intents**, earning fees backed by smart-contract-enforced position encumbrance and automated expiry settlement.
- **No Collateral Sold on the Happy Path**: If the borrower's collateral remains sufficient at expiry, tap3p re-borrows stablecoins from the underlying protocol to repay underwriters in full, leaving the borrower's collateral intact.

---

## 2. Protocol Overview & Actors

tap3p operates as a non-custodial coordination and settlement layer sitting above existing lending protocols.

```mermaid
flowchart LR
    B["Borrower"] -->|"1. Request Protection + Fee"| Hub["Tap3pHub"]
    Pool["UnderwriterPool (Instant)"] -->|"2a. Instant Liquidity"| Hub
    U["FOK Underwriters (1..N)"] -->|"2b. 100% Fill-or-Kill"| Hub
    Hub -->|"3. Repay / Lock Encumbrance"| Ad["ILendingAdapter (Maker, Morpho, Euler, Aave)"]
    Ad <-->|"Underlying Vault"| LP["Lending Protocol"]
    K["Keepers"] -->|"4. Trigger Expiry Settle"| Hub
    Ad -->|"5a. Stage 1 Re-borrow"| Hub
    Ad -->|"5b. Stage 2 Seize Collateral"| Swap["ISwapRouter (Uniswap v3 / Auction)"]
    Swap --> Hub
    Hub -->|"6. Return Principal + Fees"| Pool
    Hub -->|"6. Pro-Rata Claim"| U
```

### Core Participants

| Actor | Role | Incentive |
| :--- | :--- | :--- |
| **Borrower** | Holds a collateralized loan via a tap3p adapter and enables protection for $d$ days whenever needed. | Avoids liquidation penalties and forced collateral sales during volatility; retains collateral upside; offsets underlying borrow APR. |
| **Underwriter Pool (LP / Curator)** | Share-based stablecoin vault with configurable risk parameters and exponential daily pricing for instant protection. | Earns automated upfront protection fees across vetted protocols and risk bounds. |
| **FOK Underwriter** | Independent stablecoin lender funding Fill-or-Kill intents pro-rata. | Earns proportional protection fees on custom-priced, isolated-risk intents. |
| **Settlement Keeper** | Permissionless actor who triggers expiry settlement at $t \ge t_{\text{exp}}$ or kills expired unfilled FOK intents. | Ensures timely settlement and liquidity return (optionally earning a keeper bounty). |

---

## 3. Mechanism Design & Lifecycle

A tap3p protection progresses through four deterministic phases: **Position Onboarding**, **Funding (Instant Pool or Fill-or-Kill)**, **Active Protection**, and **Expiry Settlement**.

```mermaid
sequenceDiagram
    autonumber
    participant B as Borrower
    participant H as Tap3pHub
    participant U as Underwriter Pool / FOK LPs
    participant L as Lending Protocol (via Adapter)

    B->>L: Open or connect loan via ILendingAdapter
    B->>H: Request Protection (Coverage C, Duration d days) + Fee
    U->>H: Fund C stablecoins (Instant Pool or 100% FOK fill)
    H->>L: Lock encumbrance and repay C of borrower debt
    Note over B,L: Protection Window [t_0, t_exp] — Lower Liquidation Price, Collateral Locked
    alt Happy Path (maxSafeBorrow >= C)
        H->>L: Stage 1: Re-borrow full C stablecoins
        H->>L: Release encumbrance, zero collateral sold
        H->>U: Return 100% principal (plus fees)
    else Shortfall Path (maxSafeBorrow < C)
        H->>L: Stage 2: Seize freeable collateral first
        H->>L: Swap collateral to stablecoins (deleverage debt if needed)
        H->>L: Release encumbrance, residual collateral stays with borrower
        H->>U: Return recovered principal pro-rata
    end
```

### 3.1 Phase 1: Position Onboarding, Encumbrance & Sequential Protection

To guarantee that underwriters can be repaid at expiry, tap3p holds enforceable authority over the borrower's underlying lending position through a protocol-specific `ILendingAdapter` (such as `MakerAdapter` holding CDP custody via Maker's `CdpManager`).

- **Encumbrance Invariant**: While a protection is active ($t \in [t_0, t_{\text{exp}})$), the borrower **cannot** withdraw collateral, draw additional debt, or reclaim vault custody unless they first repay underwriters in full (early settlement). The borrower *may*, however, add more collateral or repay additional debt at any time to rebalance before expiry.
- **No Concurrent Protections (Sequential Only)**: At most **one** pending or active protection may exist on a given `(adapter, positionId)` at any time (`activeProtectionForPosition != 0` reverts). Once the current protection settles, is repaid early, or expires unfilled, encumbrance is cleared and the borrower can enable protection again sequentially as many times as needed over the loan's lifecycle.

### 3.2 Phase 2: Dual Funding Models

Borrowers specify a target stablecoin coverage $C \le D_0$ and a protection duration $d \in \mathbb{Z}^+$ incremented in whole **days** ($t_{\text{exp}} = t_0 + d \cdot 86400$), choosing between two funding models:

#### Model A: Instant Underwriter Pool (`UnderwriterPool`)
Borrowers receive immediate, single-transaction funding from a registered `UnderwriterPool` if the loan satisfies all pool-configured risk gates:
- `allowedAdapters` and `allowedCollaterals`
- `coverage <= maxCoveragePerLoan` and `coverage <= availableForUnderwriting` (capped by `maxUtilizationWad`)
- `durationDays` within `[minDurationDays, maxDurationDays]`
- Current LTV $\le$ `maxInitialLtvWad`
- Post-protection Health Factor $\ge$ `minProtectedHfWad`

**Exponential Daily Fee Pricing**: Each pool configures a **base daily fee** $b$ (e.g., `0.05%/day`), an LTV risk spread multiplier $m$, and an **exponential daily time factor** $\tau \ge 0$ (e.g., `+3.0%/day` compounding). Let $b_{\text{adj}} = b + \max(0, \text{LTV} - 0.50) \cdot m$. Each additional day $t \in \{1, \dots, d\}$ compounds at $b_{\text{adj}} \cdot (1 + \tau)^{t - 1}$, yielding total period fee rate:

$$\text{feeRate}(d) = \sum_{t=1}^{d} b_{\text{adj}} \cdot (1 + \tau)^{t - 1} = \begin{cases} b_{\text{adj}} \cdot d & \text{if } \tau = 0 \\ b_{\text{adj}} \cdot \dfrac{(1 + \tau)^d - 1}{\tau} & \text{if } \tau > 0 \end{cases}$$

This makes short-term protection (e.g., weekend or event coverage) highly affordable while naturally discouraging indefinite capital lockup from the pool.

#### Model B: Fill-or-Kill (FOK) Intent Underwriting
Borrowers may alternatively publish a custom `ProtectionIntent` specifying coverage $C$, duration $d$ days, upfront fee $F$, and a `fundingDeadline`:
- The borrower escrows $F$ upfront upon creation.
- Multiple underwriters $i \in \{1, \dots, n\}$ contribute portions $c_i$ toward $C$.
- **Strict Fill-or-Kill Activation**: Protection activates **only when $\sum_{i=1}^n c_i = C$ (100% filled)** before `fundingDeadline`. Each underwriter's pro-rata ownership weight is:

$$w_i = \frac{c_i}{C}, \qquad F_i = w_i \cdot F$$

- **Atomic Kill & Refund**: If `fundingDeadline` passes without reaching 100% fill, anyone may call `killExpiredFokIntent`: the intent is cancelled, the borrower's escrowed fee $F$ is refunded in full, and every partial underwriter withdraws 100% of their deposit.

### 3.3 Phase 3: Active Protection Window

Upon activation (immediately for Instant Pool, or at 100% fill for FOK):
1. `Tap3pHub` locks encumbrance on the adapter (`setEncumbered(positionId, true)`).
2. `Tap3pHub` transfers $C$ stablecoins to the adapter, which **repays** $C$ of the borrower's outstanding debt on the underlying lending market.
3. Effective underlying debt drops from $D_0$ to $D_{\text{rem}} = D_0 - C$.

**Interest Offset Benefit**: Because $C$ of debt is actually repaid on the underlying lending protocol during the $d$-day window, the borrower stops accruing underlying borrow interest $r_{\text{borrow}}$ on that slice. Net economic cost is approximately:

$$f_{\text{net}} \approx f - r_{\text{borrow}} \cdot \frac{d}{365}$$

**Rebalancing & Early Self-Repayment**: Before $t_{\text{exp}}$, the borrower may add collateral, repay remaining underlying debt, or call `earlyRepay`—supplying $C$ stablecoins directly to return principal to the pool/underwriters and immediately unlock the position (allowing them to withdraw or open a fresh protection sequentially).

### 3.4 Phase 4: Expiry & Two-Stage Settlement

At $t \ge t_{\text{exp}}$, any keeper may invoke `settle(protectionId, minSwapOut)`. `Tap3pHub` queries the adapter for `maxSafeBorrowWad` ($C_{\text{maxBorrow}}$)—the maximum additional stablecoins drawable while keeping post-unwind Health Factor at or above $HF_{\text{safe}}$ (e.g., $1.05$):

$$C_{\text{maxBorrow}} = \max\!\left(0,\; \frac{V_c(t_{\text{exp}}) \cdot \text{LT}}{HF_{\text{safe}}} - D_{\text{rem}}(t_{\text{exp}})\right)$$

#### Stage 1: Primary Unwind — Full Re-Borrow ($C_{\text{maxBorrow}} \ge C$)
If the position can safely re-borrow the full $C$:
1. The adapter draws $C$ stablecoins from the underlying protocol (`borrowDebt`).
2. `Tap3pHub` returns $C$ to the `UnderwriterPool` (or credits `principalRecovered = C` for pro-rata FOK claims) and releases encumbrance.
3. **Zero collateral is sold.**

#### Stage 2: Fallback Recovery — Collateral Seize & Deleverage ($C_{\text{maxBorrow}} < C$)
If the position cannot safely re-borrow the full $C$, tap3p does **not** max out borrow capacity first (which would lock all collateral inside the underlying vault). Instead, it executes a bounded **seize-swap-deleverage** loop:
1. **Seize Freeable Collateral**: Calls `adapter.seizeCollateral` to withdraw unlocked collateral above the underlying protocol's safety floor (capped to the estimated collateral needed + slippage buffer once underlying debt reaches zero, avoiding unnecessary overselling).
2. **Swap to Stablecoins**: Converts seized collateral to stablecoin $S$ via `ISwapRouter` (e.g., Uniswap v3 or oracle-bounded auction).
3. **Deleverage If Needed**: If swap proceeds are still below $C$ and remaining underlying debt $D_{\text{rem}} > 0$ locks additional collateral, tap3p uses intermediate proceeds to repay underlying debt—unlocking more collateral in the next iteration—and draws any residual safe borrow headroom if needed.
4. **Settlement & Surplus Refund**: Underwriter principal recovery is capped at $C$; any excess stablecoins above $C$ are refunded directly to the borrower, any unsold collateral remains in the borrower's vault, and encumbrance is released.

---

## 4. Mathematical Analysis

### 4.1 Liquidation Buffer & Health Factor Expansion

Consider a borrower with collateral quantity $Q_c$ at price $P_c(t)$ (so $V_c(t) = Q_c \cdot P_c(t)$), initial debt $D_0$, and underlying liquidation threshold $\text{LT} \in (0, 1)$.

Before protection, Health Factor and liquidation price are:

$$HF_0 = \frac{Q_c \cdot P_c(t_0) \cdot \text{LT}}{D_0}, \qquad P_{\text{liq, before}} = \frac{D_0}{Q_c \cdot \text{LT}}$$

Once tap3p repays $C \le D_0$ of debt, remaining debt is $D_{\text{rem}} = D_0 - C$. Neglecting small interest accrual over $d$ days, the protected Health Factor and new liquidation price become:

$$HF_{\text{prot}}(t) = \frac{Q_c \cdot P_c(t) \cdot \text{LT}}{D_0 - C}, \qquad P_{\text{liq, during}} = \frac{D_0 - C}{Q_c \cdot \text{LT}}$$

Covering a fraction $\alpha = C / D_0$ of the loan lowers the liquidation price by the same factor $\alpha$:

$$P_{\text{liq, during}} = (1 - \alpha) \cdot P_{\text{liq, before}}$$

For example, with \$100,000 of ETH collateral ($\text{LT} = 0.80$) and \$60,000 of DAI/USDC debt ($P_{\text{liq}}$ at a 25% ETH drop), funding \$30,000 of tap3p protection ($\alpha = 0.50$) halves the liquidation price—allowing the position to survive up to a **62.5% drawdown** during the protection window without being liquidated by the underlying protocol.

### 4.2 Underwriter Payoff & Pricing Regimes

At expiry $t_{\text{exp}}$, let $s \in [0, 1)$ denote effective swap/liquidation slippage during a Stage 2 fallback sale (assuming $\text{LT} / HF_{\text{safe}} < 1 - s$). The net liquidation value of the collateral after satisfying remaining underlying debt is:

$$E_{\text{net}} = (1 - s) \cdot V_c(t_{\text{exp}}) - D_{\text{rem}}(t_{\text{exp}})$$

Aggregate underwriter payoff (fee + recovered principal) is:

$$\Pi_{\text{UW}} = F + \min\!\left(C,\; \max(0, E_{\text{net}})\right)$$

- **Regime 1 — Stage 1 Full Re-Borrow** ($V_c(t_{\text{exp}}) \cdot \text{LT} \ge HF_{\text{safe}} \cdot (D_{\text{rem}} + C)$): Underwriters receive $100\%$ of principal via re-borrowing + fee $F$; zero collateral is sold.
- **Regime 2 — Stage 2 Fallback Sale, Full Recovery** ($E_{\text{net}} \ge C$): Underwriters still receive $100\%$ of principal via collateral sale + fee $F$; borrower keeps residual collateral/surplus.
- **Regime 3 — Tail Insolvency / Bad Debt** ($E_{\text{net}} < C$): Underwriters absorb a principal loss of $C - \max(0, E_{\text{net}})$, partially offset by fee $F$ (recorded as `realizedLoss` on the underwriting pool, or shared pro-rata among that specific FOK intent's underwriters).

Rational FOK underwriters price $f$ to cover stablecoin opportunity cost plus expected tail-loss:

$$f \ge r_{\text{opp}} \cdot \frac{d}{365} + \frac{\mathbb{E}\!\left[\max\!\left(0,\; C - E_{\text{net}}\right)\right]}{C} + \rho$$

while `UnderwriterPool` automates pricing onchain via the exponential daily curve $\text{feeRate}(d) = b_{\text{adj}} \cdot \frac{(1 + \tau)^d - 1}{\tau}$.

---

## 5. Protocol-Agnostic Architecture

tap3p separates **Core Coordination & Underwriting** from **Protocol Adapters**, allowing new lending markets to be registered without modifying core contracts.

### 5.1 Core Contract Modules

1. **`Tap3pHub`**:
   - Maintains the adapter registry (`setAdapter`), pool registry (`setPool`), and single-active-protection lock (`activeProtectionForPosition`) plus full sequential protection history (`getPositionProtections`).
   - Orchestrates Fill-or-Kill intent creation/funding/killing/claims, Instant Pool activation, early repayment, and two-stage expiry settlement (`settle`).
2. **`UnderwriterPool`**:
   - Share-based stablecoin LP vault (`deposit` / `withdraw`) powering Instant Protection.
   - Evaluates configurable risk gates (`quote` / `underwrite`), computes WAD-precision exponential daily fees via `WadMath.computeExponentialDailyFeeRate`, and tracks `deployedLiquidity`, `earnedFees`, and `realizedLoss`.
3. **`ILendingAdapter`**:
   - Standardized interface connecting `Tap3pHub` to any lending protocol:
     - `getPositionState(positionId)`
     - `setEncumbered(positionId, encumbered)` & `verifyEncumbranceReady(positionId, hub)`
     - `repayDebt(positionId, stablecoin, amount)`
     - `borrowDebt(positionId, stablecoin, amount, recipient)`
     - `seizeCollateral(positionId, maxCollateralAmount, recipient)`
4. **`MakerAdapter` (Initial Reference Adapter)**:
   - Integrates with Maker / Sky DSS (`Vat`, `CdpManager`, `DaiJoin`, `GemJoin`, `Spotter`, `Jug`).
   - Holds borrower CDPs under custody while allowing unencumbered deposits, withdrawals, borrows, repayments, and `reclaimCdp`; strictly blocks `withdrawCollateral`, `borrowUserDai`, and `reclaimCdp` while encumbered.
5. **`ISwapRouter` / `UniswapV3SwapAdapter`**:
   - Pluggable swap interface for Stage 2 fallback collateral liquidation (supporting Uniswap v3 pools or future Dutch/solver auctions).

### 5.2 Protocol Integration Matrix

| Protocol | Custody / Auth Model | Protection Injection | Expiry Unwind |
| :--- | :--- | :--- | :--- |
| **Maker / Sky (DSS)** | `MakerAdapter` owns `CdpManager` vault; enforces `encumbered[cdpId]` lock | `DaiJoin.join` + `CdpManager.frob(0, -dart)` | `CdpManager.frob(0, +dart)` + `DaiJoin.exit`; fallback `frob(-dink, 0)` + `flux` + `GemJoin.exit` |
| **Morpho Blue** | Adapter vault or sole `setAuthorization` manager | `morpho.repay(marketParams, assets, ...)` | `morpho.borrow(...)`; fallback `withdrawCollateral` |
| **Euler v2 (EVK)** | EVC sub-account with adapter as exclusive operator | `vault.repay(amount, subAccount)` | `vault.borrow(amount, subAccount)`; fallback collateral `withdraw` |
| **Aave v3 / Spark** | Dedicated adapter proxy holding aTokens & variable debt | `pool.repay(asset, amount, 2, proxy)` | `pool.borrow(asset, amount, 2, 0, proxy)`; fallback `pool.withdraw` |

---

## 6. Risk Analysis & Security Considerations

### 6.1 Underlying Pool Utilization & Liquidity Crunch at Expiry

**Risk**: At $t_{\text{exp}}$, the borrower's collateral may be healthy, yet an isolated lending market (e.g., Morpho or Euler) might be at 100% utilization, temporarily preventing re-borrowing $C$.

**Mitigations**:
1. **Grace & Penalty Window**: If `borrowDebt()` reverts solely due to zero pool liquidity, tap3p can enter a short deferral window with penalty interest accruing to underwriters while keepers retry.
2. **Fallback Recovery / Cross-Protocol Refinance**: If liquidity remains unavailable, tap3p can refinance onto a backup lending market or proceed to Stage 2 collateral recovery.

### 6.2 Borrower Griefing & Out-of-Band Position Mutation

**Risk**: If a borrower retained independent control over their underlying vault while protected, they could withdraw collateral or re-borrow stablecoins, impairing underwriter recovery.

**Mitigation**: `Tap3pHub` calls `verifyEncumbranceReady` and `setEncumbered(positionId, true)` before deploying underwriter funds. Adapters enforce exclusive custody/operator control and block all collateral withdrawals and new debt draws while encumbered.

### 6.3 MEV & Slippage During Fallback Collateral Sales

**Risk**: Naive spot swaps during Stage 2 fallback recovery could be sandwiched by MEV bots.

**Mitigation**: `settle(protectionId, minSwapOut)` enforces caller/oracle-bounded `minSwapOut` slippage protection, caps collateral seizure once underlying debt is cleared, and supports plugging in Dutch or intent-based solver auctions via `ISwapRouter`.

### 6.4 Flash Crashes During the Protection Window

**Risk**: If $C < D_0$ and collateral falls below $P_{\text{liq, during}}$ before $t_{\text{exp}}$, the underlying protocol could still liquidate the remaining debt $D_{\text{rem}}$.

**Mitigation**: `UnderwriterPool` enforces strict `minProtectedHfWad` floors (e.g., $\ge 1.40\times$–$1.50\times$), FOK underwriters observe exact $P_{\text{liq, during}}$ onchain before funding, and optional emergency circuit-breaker thresholds can trigger Stage 2 recovery ahead of underlying liquidators.

---

## 7. Comparison with Existing Liquidation Protection Approaches

| Feature | **tap3p** | Automated Deleveraging (e.g., DeFi Saver) | Put Options / Hedging | Over-Collateralizing (Idle Capital) |
| :--- | :--- | :--- | :--- | :--- |
| **Collateral Preserved During Drawdowns** | **Yes** (unless underwater at expiry) | No (sells collateral on the way down) | Yes | Yes |
| **Upfront Capital Required from Borrower** | Only protection fee $F$ | None (uses existing collateral) | Option premium | Large idle capital |
| **Underlying Borrow Interest Offset** | **Yes** (repaid slice accrues 0% borrow APR) | Partial (shrinks position permanently) | No | Yes |
| **Protocol Agnostic** | **Yes** (adapter-based) | Limited to supported integrations | Off-position | Yes |
| **Funding Flexibility** | **Instant Pools + Fill-or-Kill Intents** | Automated keeper only | Orderbook / AMM | Self-funded |

---

## 8. Future Extensions

1. **Contingent (Standby) Protection**: A lower-fee variant where underwriter stablecoins sit in a yield-bearing escrow (e.g., sUSDS) and are drawn into the borrower's loan only if Health Factor crosses a trigger threshold $HF_{\text{trigger}}$.
2. **Transferable Underwriter Claims**: Tokenized secondary markets (ERC-1155) for FOK underwriter positions, allowing early liquidity exit before $t_{\text{exp}}$.
3. **Cross-Protocol Refinancing at Expiry**: Automatically migrating an expiring position to a lower-rate or higher-liquidity lending market if the origin market is utilization-constrained.
4. **Multi-Collateral & Portfolio Protection**: Extending `ILendingAdapter` to protect cross-margin accounts (e.g., Euler EVC sub-accounts or Aave e-mode portfolios).

---

## 9. Conclusion

tap3p reframes onchain liquidation protection as a **time-bounded third-party capital market** rather than a forced deleveraging trigger. By combining **Instant Underwriter Pools** (with configurable risk gates and exponential daily fee curves) and **Fill-or-Kill Intents** over a protocol-agnostic adapter layer, tap3p lets borrowers survive volatility without selling their assets while giving stablecoin underwriters contract-enforced, risk-adjusted yield across the DeFi lending stack.
