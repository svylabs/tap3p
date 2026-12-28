# tap3p: Protocol-Agnostic, Intent-Based Liquidation Protection for Onchain Loans

**Version 0.1 — Draft Whitepaper**

---

## Abstract

Onchain collateralized lending protocols enforce solvency through hard liquidation thresholds. When collateral prices experience sharp drawdowns, borrowers face steep liquidation penalties (typically 5%–15%), adverse MEV execution, and forced realization of losses at local market bottoms. Existing mitigation tools either require borrowers to pre-commit idle capital, prematurely sell collateral to deleverage, or purchase expensive, illiquid derivatives.

**tap3p** introduces a protocol-agnostic, intent-based liquidation protection mechanism for onchain borrowing positions across Maker/Sky, Euler, Morpho, Aave, and any compatible lending market. Borrowers publish a **Protection Intent** specifying a target stablecoin coverage amount, protection duration, and fee rate. Third-party **Underwriters** collaboratively fund the intent in exchange for a proportional share of the fee. Once funded, tap3p temporarily injects those stablecoins into the borrower's lending position—reducing debt and expanding the liquidation buffer for the protection window—while encumbering the position to guarantee recovery. At expiry, tap3p deterministically withdraws (re-borrows) stablecoins from the underlying position to make underwriters whole. If market conditions prevent full withdrawal, tap3p automatically executes a fallback collateral sale to recover underwriter principal.

By decoupling *temporary solvency liquidity* from *permanent collateral ownership*, tap3p creates an open, isolated-risk marketplace where borrowers purchase time through volatility and stablecoin holders earn risk-adjusted yield.

---

## 1. Introduction & Motivation

### 1.1 The Cost of Onchain Liquidations

Decentralized lending protocols rely on over-collateralization and automated liquidations to protect lenders from bad debt. While effective for protocol solvency, this mechanism is punitive for borrowers:

1. **Direct Liquidation Penalties**: Borrowers lose a fixed liquidation bonus (often 5%–15% of liquidated collateral) plus gas and MEV slippage.
2. **Forced Capitulation at Local Bottoms**: Flash crashes and weekend liquidity crunches frequently trigger liquidations immediately before prices mean-revert, permanently impairing the borrower's upside.
3. **Capital Inefficiency of Self-Defense**: Maintaining an ultra-conservative Loan-to-Value (LTV) ratio or keeping idle stablecoins on standby drastically reduces capital efficiency.
4. **Limitations of Automated Deleveraging**: Existing protection tools (e.g., automated repay/boost keepers) defend Health Factors by *selling the borrower's collateral* as price drops—locking in losses during transient wicks.

### 1.2 The tap3p Thesis

Many borrowers do not need permanent debt reduction; they need **time-bounded liquidity** to survive a volatility regime, an event catalyst, or a temporary drawdown without selling their collateral. Simultaneously, DeFi holds tens of billions of dollars in stablecoins seeking yield beyond baseline lending rates.

tap3p bridges these two sides through **temporary, underwritten debt relief**:
- **Borrowers** pay a transparent fee to temporarily offload a slice of their debt burden to third-party underwriters for a fixed duration $T$.
- **Underwriters** supply stablecoins to fund specific protection intents, earning a proportional share of the fee while holding a senior, smart-contract-enforced recovery claim over the borrower's position at expiry.
- **No Collateral Sold on the Happy Path**: If the borrower's collateral remains sufficient at the end of the protection period, tap3p re-borrows stablecoins from the underlying protocol to repay underwriters in full, leaving the borrower's collateral intact.

---

## 2. Protocol Overview & Actors

tap3p operates as a non-custodial coordination and settlement layer sitting above existing lending protocols.

```mermaid
flowchart LR
    B["Borrower"] -->|"1. Create Protection Intent + Fee"| Hub["tap3p Hub"]
    U["Underwriters (1..N)"] -->|"2. Fund Stablecoins (Pro-Rata)"| Hub
    Hub -->|"3. Distribute Fee Shares"| U
    Hub -->|"4. Deploy Stablecoin Buffer"| PC["Position Controller"]
    PC <-->|"5. Repay / Re-borrow / Seize"| Ad["Protocol Adapter (Maker, Euler, Morpho, Aave)"]
    Ad <-->|"Underlying Position"| LP["Lending Protocol"]
    K["Keepers / Solvers"] -->|"6. Trigger Expiry Settlement"| SE["Settlement Engine"]
    SE --> PC
    SE -->|"7. Return Principal (or Fallback Swap)"| U
```

### Core Participants

| Actor | Role | Incentive |
| :--- | :--- | :--- |
| **Borrower** | Holds a collateralized loan on an underlying protocol and creates a Protection Intent for duration $T$. | Avoids liquidation penalties and forced collateral sales during volatility; retains collateral upside. |
| **Underwriter** | Supplies stablecoins (fully or partially) to fund one or more Protection Intents. | Earns proportional protection fees on top of senior, contract-enforced principal recovery. |
| **tap3p Position Controller** | Smart contract proxy or authorized operator managing the borrower's underlying position during active protection. | Enforces encumbrance invariants so the borrower cannot extract collateral or increase debt while protected. |
| **Settlement Keeper** | Permissionless actor who triggers unwind/settlement at expiry $t_{\text{exp}}$. | Earns a small keeper execution bounty (funded from intent fee or settlement gas reserve). |

---

## 3. Mechanism Design & Lifecycle

A tap3p protection contract progresses through four deterministic phases: **Position Onboarding**, **Intent Creation & Funding**, **Active Protection**, and **Expiry Settlement**.

```mermaid
sequenceDiagram
    autonumber
    participant B as Borrower
    participant G as tap3p Core
    participant U as Underwriters
    participant L as Lending Protocol (via Adapter)

    B->>G: Delegate / wrap borrowing position
    B->>G: Open ProtectionIntent (Amount C, Duration T, Fee f) + Escrow Fee
    U->>G: Fund stablecoins c_i (partial or full up to C)
    G->>L: Repay C_filled of borrower's debt (Position Encumbered)
    G->>U: Credit proportional fee shares w_i * F
    Note over B,L: Protection Window [t_0, t_exp] — Higher Health Factor, Collateral Locked
    alt Happy Path (Collateral supports re-borrow)
        G->>L: Re-borrow C_filled stablecoins at t_exp
        G->>U: Repay 100% principal pro-rata
        G->>B: Release encumbrance, collateral intact
    else Shortfall Path (Unable to re-borrow full C_filled)
        G->>L: Re-borrow max safe amount C_reborrow
        G->>L: Withdraw required collateral and sell via DEX/Auction
        G->>U: Distribute recovered stablecoins pro-rata
        G->>B: Return remaining collateral and release position
    end
```

### 3.1 Phase 1: Position Onboarding & Encumbrance

To guarantee that underwriters can be repaid at expiry, tap3p must hold enforceable authority over the borrower's underlying lending position for the duration of the protection window. Depending on the underlying protocol, this is achieved via:
- **Native Operator / Manager Delegation** (e.g., Morpho Blue `setAuthorization`, Euler v2 EVC operator, Maker `Urn` proxy), where the borrower's position is held in an isolated tap3p **Position Vault** that restricts direct borrower actions while an intent is active; or
- **Smart Account Wrapping**, where the borrower transfers or migrates their CDP into a tap3p-controlled non-custodial vault owned by the borrower but encumbered during active protection.

**Encumbrance Invariant**: While a Protection Intent is active ($t \in [t_0, t_{\text{exp}})$), the borrower **cannot** withdraw collateral or draw additional debt unless they first repay the underwriters in full (early settlement). The borrower *may*, however, add more collateral or repay additional debt at any time.

### 3.2 Phase 2: Protection Intent Creation & Crowdfunded Underwriting

To request protection, the borrower submits a `ProtectionIntent` with the following parameters:

- `adapter`: Target lending protocol adapter (Maker, Euler, Morpho, Aave, etc.).
- `positionId`: Identifier of the borrower's encumbered vault/position.
- `stablecoin`: The debt asset $S$ (e.g., USDC, DAI, USDS) to be funded.
- `targetCoverage`: Maximum stablecoin coverage $C$ requested.
- `minCoverage`: Minimum acceptable fill $C_{\min} \le C$ required to activate protection.
- `duration`: Protection duration $T$ (setting expiry $t_{\text{exp}} = t_0 + T$).
- `feeRate`: Fee percentage $f$ offered for the protection period (or annualized rate scaled by $T$).
- `fundingDeadline`: Timestamp by which $C_{\min}$ must be filled before the intent expires unfilled.

**Upfront Fee Escrow**: When creating the intent, the borrower escrows the maximum fee $F_{\max} = C \cdot f$ (either directly from their wallet or via an atomic flash-borrow if sufficient headroom exists). Any unused fee corresponding to unfilled coverage $(C - C_{\text{filled}}) \cdot f$ is refunded to the borrower once funding closes.

**Proportional Underwriting**: Multiple underwriters $i \in \{1, \dots, n\}$ may fund arbitrary portions $c_i$ of the intent such that:

$$C_{\text{filled}} = \sum_{i=1}^{n} c_i \le C$$

Each underwriter receives a non-fungible or semi-fungible claim receipt (e.g., ERC-1155 intent share token) representing their proportional ownership weight:

$$w_i = \frac{c_i}{C_{\text{filled}}}$$

Each underwriter's fee entitlement is strictly proportional to their capital contribution:

$$F_i = w_i \cdot \left(C_{\text{filled}} \cdot f\right) = c_i \cdot f$$

Fees can be claimed immediately upon activation or streamed linearly over $[t_0, t_{\text{exp}}]$ to align incentives with early-repayment mechanics.

### 3.3 Phase 3: Active Protection Window

Once funding reaches $C$ (or reaches $\ge C_{\min}$ at `fundingDeadline` / borrower activation):

1. tap3p transfers $C_{\text{filled}}$ stablecoins from the intent escrow to the lending protocol adapter.
2. The adapter **repays** $C_{\text{filled}}$ of the borrower's outstanding debt on the underlying lending market (or, in protocols with isolated margin buffers, deposits it into the position's repayable stablecoin buffer).
3. The borrower's effective debt drops from $D_0$ to $D_{\text{prot}} = \max(0,\, D_0 - C_{\text{filled}})$.

**Interest Offset Benefit**: Because $C_{\text{filled}}$ of debt is actually repaid on the underlying lending protocol during $[t_0, t_{\text{exp}}]$, the borrower stops accruing underlying borrow interest $r_{\text{borrow}}$ on that principal for duration $T$. Consequently, the borrower's *net economic cost* of protection is approximately:

$$f_{\text{net}} \approx f - r_{\text{borrow}} \cdot \frac{T}{365}$$

This makes tap3p significantly cheaper than off-position hedging (such as buying put options), where the borrower continues paying full borrowing interest on the underlying loan while paying an option premium on top.

**Early Settlement & Rollover**: Before $t_{\text{exp}}$, the borrower may:
- **Self-Repay Early**: Supply $C_{\text{filled}}$ stablecoins directly to make underwriters whole and immediately unlock the position (underwriters keep the full agreed fee, or a pre-specified minimum fee).
- **Roll Over**: Open a successor Protection Intent whose proceeds atomically settle the expiring intent.

### 3.4 Phase 4: Expiry & Two-Stage Settlement

At $t \ge t_{\text{exp}}$ (optionally after a brief grace window $t_{\text{grace}}$ allowing the borrower to repay manually), any keeper may invoke `settle(intentId)`. The **Settlement Engine** executes a deterministic two-stage waterfall to make underwriters whole:

#### Stage 1: Primary Unwind (Stablecoin Withdrawal / Re-Borrow)
The Settlement Engine queries the underlying protocol adapter for the maximum safe stablecoin amount $C_{\text{reborrow}}$ that can be drawn from the borrower's position while keeping the post-unwind Health Factor above a safety buffer $HF_{\text{safe}} > 1$ (e.g., $1.02$–$1.05$):

$$C_{\text{reborrow}} = \min\!\left(C_{\text{filled}},\; \max\!\left(0,\; \frac{V_c(t_{\text{exp}}) \cdot \text{LT}}{HF_{\text{safe}}} - D_{\text{rem}}(t_{\text{exp}})\right)\right)$$

where $V_c(t_{\text{exp}})$ is the collateral value at expiry, $\text{LT}$ is the underlying protocol's liquidation threshold (or LLTV), and $D_{\text{rem}}(t_{\text{exp}})$ is any remaining debt on the position.

- **If $C_{\text{reborrow}} = C_{\text{filled}}$ (Happy Path)**: The adapter re-borrows $C_{\text{filled}}$ stablecoins, transfers them to the tap3p Settlement Pool for underwriters to withdraw pro-rata, and releases the position encumbrance. **Zero collateral is sold.**

#### Stage 2: Fallback Recovery (Collateral Sale)
If $C_{\text{reborrow}} < C_{\text{filled}}$, there is a recovery shortfall:

$$\Delta = C_{\text{filled}} - C_{\text{reborrow}} > 0$$

tap3p automatically initiates collateral recovery to cover $\Delta$:
1. The adapter withdraws collateral from the position (using a flash-loan-assisted atomic deleverage if remaining debt $D_{\text{rem}} > 0$ restricts direct withdrawal).
2. The seized collateral is converted into stablecoin $S$ via an MEV-resistant liquidation venue (Dutch auction, intent-based solver auction, or oracle-bounded DEX router) up to the amount needed to recover $\Delta$ plus keeper execution costs.
3. Let $R_{\text{collat}}$ denote the net stablecoins recovered from selling collateral. Total principal returned to underwriters is:

$$R_{\text{total}} = \min\!\left(C_{\text{filled}},\; C_{\text{reborrow}} + R_{\text{collat}}\right)$$

4. Each underwriter $i$ is entitled to claim:

$$P_i = w_i \cdot R_{\text{total}}$$

5. Any collateral remaining after both the underlying debt and underwriter principal $C_{\text{filled}}$ are satisfied remains in the borrower's position and is immediately unlocked.

---

## 4. Mathematical Analysis

### 4.1 Liquidation Buffer & Health Factor Expansion

Consider a borrower with collateral quantity $Q_c$ at price $P_c(t)$ (so $V_c(t) = Q_c \cdot P_c(t)$), initial debt $D_0$, and underlying liquidation threshold $\text{LT} \in (0, 1)$.

Before protection, the position's Health Factor and liquidation price are:

$$HF_0 = \frac{Q_c \cdot P_c(t_0) \cdot \text{LT}}{D_0}, \qquad P_{\text{liq, before}} = \frac{D_0}{Q_c \cdot \text{LT}}$$

Once tap3p injects $C_{\text{filled}} \le D_0$ of stablecoins, the remaining debt is $D_{\text{rem}} = D_0 - C_{\text{filled}}$. Neglecting small interest accrual over $T$, the protected Health Factor and new liquidation price become:

$$HF_{\text{prot}}(t) = \frac{Q_c \cdot P_c(t) \cdot \text{LT}}{D_0 - C_{\text{filled}}}, \qquad P_{\text{liq, during}} = \frac{D_0 - C_{\text{filled}}}{Q_c \cdot \text{LT}}$$

Thus, covering a fraction $\alpha = C_{\text{filled}} / D_0$ of the loan lowers the borrower's liquidation price by the same factor $\alpha$:

$$P_{\text{liq, during}} = (1 - \alpha) \cdot P_{\text{liq, before}}$$

For example, if a borrower has \$100,000 of ETH collateral ($\text{LT} = 0.80$) and \$60,000 of USDC debt ($P_{\text{liq}}$ at a 25% ETH drop), funding a \$30,000 tap3p protection intent ($\alpha = 0.50$) halves the liquidation price—allowing the position to survive up to a **62.5% drawdown** during the protection window without being liquidated by the underlying protocol.

### 4.2 Underwriter Payoff & Pricing Dynamics

At expiry $t_{\text{exp}}$, underwriter recovery depends on the terminal collateral value $V_c(t_{\text{exp}})$ relative to total obligations $D_{\text{rem}}(t_{\text{exp}}) + C_{\text{filled}}$.

Let $s \in [0, 1)$ denote liquidation/swap slippage during a fallback sale. The total net liquidation value of the collateral after repaying remaining underlying debt is:

$$E_{\text{net}} = (1 - s) \cdot V_c(t_{\text{exp}}) - D_{\text{rem}}(t_{\text{exp}})$$

Underwriter aggregate payoff (principal + fee) is therefore:

$$\Pi_{\text{UW}} = F + \min\!\left(C_{\text{filled}},\; \max(0, E_{\text{net}})\right)$$

This payoff profile has a clean financial interpretation:
- **Regime 1 — Full Re-Borrow** ($V_c(t_{\text{exp}}) \cdot \text{LT} \ge HF_{\text{safe}} \cdot (D_{\text{rem}} + C_{\text{filled}})$): Underwriters receive $100\%$ of principal via re-borrowing + fee $F$.
- **Regime 2 — Partial/Full Collateral Sale, Full Recovery** ($E_{\text{net}} \ge C_{\text{filled}}$): Underwriters still receive $100\%$ of principal (recovered via collateral sale) + fee $F$.
- **Regime 3 — Tail Insolvency / Bad Debt** ($E_{\text{net}} < C_{\text{filled}}$): Underwriters absorb a pro-rata principal loss of $C_{\text{filled}} - \max(0, E_{\text{net}})$, partially offset by fee $F$.

Consequently, rational underwriters price the protection fee rate $f$ as:

$$f \ge r_{\text{opp}} \cdot \frac{T}{365} + \frac{\mathbb{E}\!\left[\max\!\left(0,\; C_{\text{filled}} - E_{\text{net}}\right)\right]}{C_{\text{filled}}} + \rho$$

where:
- $r_{\text{opp}}$ is the opportunity cost of stablecoins (e.g., Aave/Morpho supply APY),
- The second term is the expected tail-loss (analogous to an out-of-the-money put option with strike at the borrower's insolvency point $D_{\text{rem}} + C_{\text{filled}}$),
- $\rho$ is a liquidity and risk premium.

Crucially, because **every intent is risk-isolated**, underwriters only take exposure to the specific collateral asset, underlying protocol, LTV, and duration they explicitly choose to fund. There is no pooled bad-debt contagion across unrelated intents.

---

## 5. Protocol-Agnostic Architecture

tap3p achieves compatibility with any onchain lending protocol through a strict separation between **Core Accounting** and **Protocol Adapters**.

### 5.1 Core Contract Modules

1. **`Tap3pHub`**:
   - Stores `ProtectionIntent` structs, manages funding inflows/refunds, mints/burns ERC-1155 underwriter receipt shares, and distributes fees.
   - Completely agnostic to the underlying lending market.
2. **`PositionController` (Factory + Minimal Proxies)**:
   - Deploys deterministic smart vaults (or binds to existing smart accounts) that hold or operate the borrower's underlying position.
   - Enforces the **Encumbrance Lock**: while `activeIntentId != 0`, only `SettlementEngine` and `Tap3pHub` can execute debt/collateral mutations.
3. **`ILendingAdapter`**:
   - Standardized stateless interface translating tap3p operations into protocol-specific calls:
     - `repay(position, asset, amount)`
     - `borrow(position, asset, amount)`
     - `withdrawCollateral(position, asset, amount, recipient)`
     - `getPositionMetrics(position) -> (collateralValue, debtValue, lltv, maxBorrowable)`
4. **`SettlementEngine`**:
   - Orchestrates expiry unwinds: attempts `borrow()` first, calculates shortfall $\Delta$, executes atomic flash-loan deleveraging or Dutch/solver auctions if $\Delta > 0$, and settles underwriter claims.

### 5.2 Protocol Integration Matrix

| Protocol | Position Custody / Auth Model | Protection Injection | Expiry Unwind |
| :--- | :--- | :--- | :--- |
| **Maker / Sky (DSS)** | `PositionController` owns `Urn` / Vault via `Vat.hope` & `CDPManager` | Repay DAI/USDS via `DaiJoin` + `Vat.frob` | Draw DAI/USDS via `Vat.frob` + `DaiJoin.exit`; fallback exits collateral via `GemJoin` |
| **Morpho Blue** | `PositionController` holds position or is sole authorized manager (`setAuthorization`) | `morpho.repay(marketParams, assets, ...)` | `morpho.borrow(marketParams, assets, ...)`; fallback `withdrawCollateral` |
| **Euler v2 (EVK)** | Ethereum Vault Connector (EVC) sub-account with `PositionController` as exclusive operator | `vault.repay(amount, subAccount)` | `vault.borrow(amount, subAccount)`; fallback `withdraw` from collateral vault |
| **Aave v3 / Spark** | Dedicated `PositionController` proxy holds aTokens & variable debt | `pool.repay(asset, amount, 2, controller)` | `pool.borrow(asset, amount, 2, 0, controller)`; fallback `pool.withdraw` |

---

## 6. Risk Analysis & Security Considerations

### 6.1 Underlying Pool Utilization & Liquidity Crunch at Expiry

**Risk**: At $t_{\text{exp}}$, the borrower's collateral may be completely healthy, yet the underlying lending pool (e.g., an isolated Morpho or Euler market) might be at 100% utilization, temporarily preventing tap3p from re-borrowing $C_{\text{filled}}$.

**Mitigations**:
1. **Grace & Penalty Window**: If `borrow()` reverts solely due to insufficient pool liquidity (verified via adapter `availableLiquidity()`), tap3p enters a short **Liquidity Deferral Window** (e.g., 6–24 hours) during which a high penalty interest rate accrues to the borrower (payable to underwriters) while keepers retry re-borrowing as liquidity returns.
2. **Cross-Protocol Refinance Fallback**: If liquidity remains unavailable after the deferral window, the Settlement Engine may optionally refinance the position onto a pre-approved backup lending market or proceed to Stage 2 collateral recovery.

### 6.2 Borrower Griefing & Out-of-Band Position Mutation

**Risk**: If a borrower retains independent control over their underlying position during $[t_0, t_{\text{exp}}]$, they could withdraw collateral or re-borrow stablecoins immediately after underwriters fund the intent, stealing underwriter capital.

**Mitigation**: tap3p **strictly requires exclusive encumbrance** before any underwriter funds are deployed. Adapters verify that no third-party operators, credit delegates, or alternate owners have active permissions on the `PositionController` vault (e.g., checking Morpho authorizations or using a dedicated, non-bypassable proxy vault).

### 6.3 MEV & Slippage During Fallback Collateral Sales

**Risk**: Naive spot market swaps on AMMs during Stage 2 fallback recovery could be sandwiched by MEV bots, harming both the borrower (excess collateral sold) and underwriters (recovered value pushed below $C_{\text{filled}}$).

**Mitigation**:
- **Oracle-Bounded Execution**: Fallback swaps enforce strict minimum output bounds derived from manipulation-resistant price feeds (e.g., Chainlink / Pyth / TWAP) minus a bounded slippage tolerance.
- **Dutch / Solver Auctions**: For large positions, Stage 2 triggers a short descending-price Dutch auction (e.g., 15–30 minutes) where competing solvers bid to supply $\Delta$ stablecoins for the minimum amount of collateral, returning surplus collateral to the borrower.

### 6.4 Flash Crashes During the Protection Window

**Risk**: Even with $C_{\text{filled}}$ repaid, if $C_{\text{filled}} < D_0$ and collateral falls below $P_{\text{liq, during}}$, the underlying lending protocol could still liquidate the remaining debt $D_{\text{rem}}$ *before* $t_{\text{exp}}$.

**Mitigation**:
- Underwriters can see the exact protected liquidation price $P_{\text{liq, during}}$ onchain before funding an intent, and demand higher fees when $C_{\text{filled}} / D_0$ is small.
- **Early Triggered Settlement (Circuit Breaker)**: Intents may optionally specify a critical Health Factor floor $HF_{\text{emergency}}$ (above $1.0$). If $HF_{\text{prot}}$ breaches $HF_{\text{emergency}}$ prior to $t_{\text{exp}}$, tap3p immediately initiates Stage 2 collateral recovery *ahead* of the underlying protocol's liquidator—preserving collateral value for underwriters and avoiding the underlying protocol's liquidation penalty.

---

## 7. Comparison with Existing Liquidation Protection Approaches

| Feature | **tap3p** | Automated Deleveraging (e.g., DeFi Saver) | Put Options / Hedging | Over-Collateralizing (Idle Capital) |
| :--- | :--- | :--- | :--- | :--- |
| **Collateral Preserved During Drawdowns** | **Yes** (unless underwater at expiry) | No (sells collateral on the way down) | Yes | Yes |
| **Upfront Capital Required from Borrower** | Only protection fee $F$ | None (uses existing collateral) | Option premium | Large idle capital |
| **Underlying Borrow Interest Offset** | **Yes** (repaid slice accrues 0% borrow APR) | Partial (shrinks position permanently) | No | Yes |
| **Protocol Agnostic** | **Yes** (adapter-based) | Limited to supported integrations | Off-position | Yes |
| **Risk Isolation** | **Per-intent isolated** | Per-position | Per-contract | N/A |

---

## 8. Future Extensions

1. **Automated Underwriting Vaults**: Curated ERC-4626 vaults (analogous to MetaMorpho vaults) where passive stablecoin LPs deposit funds and risk curators automatically allocate liquidity across vetted tap3p Protection Intents matching target LTV, collateral, and duration criteria.
2. **Contingent (Standby) Protection Intents**: A lower-fee variant where underwriter stablecoins sit in a yield-bearing escrow (e.g., sUSDS or Aave) and are only drawn into the borrower's loan if the borrower's Health Factor crosses a trigger threshold $HF_{\text{trigger}}$.
3. **Transferable Underwriter Claims**: Secondary markets for ERC-1155 underwriter positions, allowing underwriters to exit prior to $t_{\text{exp}}$ by selling their discounted claim to another liquidity provider.
4. **Multi-Collateral & Portfolio Protection**: Extending `PositionController` adapters to protect cross-margin accounts (e.g., Euler EVC sub-accounts or Aave e-mode portfolios) under a single unified intent.

---

## 9. Conclusion

tap3p reframes onchain liquidation protection as a **time-bounded liquidity market** rather than a forced deleveraging trigger. By allowing borrowers to publish transparent, fixed-duration protection intents and enabling third-party underwriters to crowdfund stablecoin buffers in exchange for proportional fees, tap3p aligns borrower survival with lender yield. Through strict position encumbrance, protocol-agnostic adapters, and a deterministic two-stage unwind (re-borrow first, fallback collateral recovery second), tap3p delivers capital-efficient, isolated-risk liquidation protection across the entire DeFi lending stack.
