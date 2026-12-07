# 0015. The closed beta: limits on deposits, invitations, the canary

- Status: proposed, not built, and deferred. The program went to mainnet on 2026-12-06 without the limits and without the invitation gate (`docs/ops/mainnet-launch.md`), with one team key as its upgrade authority (ADR 0014). The launch runbook leaves the limits for later, with the multisig. Of this record, only the canary's probe is built (`apps/keeper/src/canary.ts`; runbook `docs/ops/canary.md`); no record shows the canary account created yet. The values (both limits, the number of invitations, the beta's length) and whether to hold an invitation key are still the team's to decide. The program's part changes the contract (one instruction's accounts, two errors, a counter in the account) and is reviewed with the SDK before it is built.
- Revised after an adversarial review: the margin limit counts the owner's deposits instead of reading Hawkeye; the limits bound what owners deposit, not the total; the owner still signs `create_account`; the canary probes each operation alone.
- Date: 2026-12-05

## Context

- **What the beta asks.** Limits on an account's size and on the total, invited users only, and the team's canary account with the autopilot under constant watch. The team raises the limits on metrics and after a period without incidents. The beta is over when it ran its period with no incident that lost money, each autopilot action in it was reviewed, and the runbooks were drilled.
- **"Limits only reduce risk."** Read here as: a limit refuses only an owner's deposit beyond it.
  - It never refuses an exit, a withdrawal, a repayment, a reduction, a cancellation, a claim, a remedy or a settings change.
  - It never forces an action.
  - It reads no price, so a failing oracle cannot make it refuse.
  - One way to a safer account does close at a limit: depositing more ("At a limit").
- **What a bug could lose.** Whatever the program controls: the account's collateral on Kamino, its margin on Phoenix, and its token accounts. The beta bounds what owners deposit into the first two, and the number of accounts.
- **Where money enters** (ADR 0008, ADR 0009).
  - The owner's tokens reach the account by a plain SPL transfer, which no instruction of ours sees.
  - They reach the venues only through `deposit_collateral` and `deposit_margin`, and through `top_up_trading`, which moves borrowed USDC to Phoenix.
  - `top_up_trading` deposits through the same venue code as `deposit_margin` (`venues::phoenix::ops::deposit`).
  - What the account borrows is bounded by its collateral (the lending envelope, klend's own limits). What it trades is bounded by its margin (the trading envelope, Phoenix's initial margin).
- **What a deposit reads after it today: nothing**, since it only takes risk away (ADR 0008).
  - On Kamino, klend's deposit adds the reserve's collateral receipts to the obligation at once. `Refresh::positions` reads them without another refresh, with no price and no CPI.
  - On Phoenix, the trader's collateral comes only from Hawkeye's `ViewMargin`, which `withdraw_margin` calls and a deposit does not. The view needs Phoenix's prices: for a trader with a position, it fails with `OracleMarkPriceUnavailable` once the oracle prices are 50 slots old, about 20 seconds (`docs/research/phoenix.md` §4.2). Hawkeye has its own upgrade authority, and the program refuses a version of its answer it does not know.
- **How settings move.** A change toward safety applies at once (`is_risk_increase_to`): raising the trading band, which has no ceiling, and switching the mode to `Protect`.
- **No global account** (T-64). Without one the program cannot count a total. A shared counter written by every deposit would be global state and a target anyone could fill.
- **Anyone can open an account.** `create_account` takes the owner alone, who signs and pays the rent, and the program and its SDK are public. Phoenix's activation (T-46) is no gate of ours: its no-referral onboarding API co-signs for an authority it validates, PDAs included, with no call to us (`docs/research/phoenix.md` §2.2).
- **JLP's receipts.** The JLP reserve has a borrow limit of 0 and nothing borrowed (`docs/research/kamino-jupiter.md` §7, "Reserves"). So its receipts earn no interest, and their rate to JLP stays put while that holds (inferred). The rate itself is not measured: the research names the reserve's collateral mint, not its supply against the reserve's liquidity.

## Decision

### Limits on deposits

- **Two limits for each account**, constants of the program:
  - `COLLATERAL_LIMIT`: the collateral receipts the obligation may hold after `deposit_collateral`, read from the obligation (`Refresh::positions`). No refresh, no price and no CPI are added.
  - `MARGIN_LIMIT`: the owner's net margin deposits, in USDC base units, as the account counts them.
- **The margin counter.**
  - A u64 in the account's reserved bytes, zero by default, as the layout requires of a field taken from there (T-62).
  - `deposit_margin` adds what it moves. It cannot tell the owner's own USDC from borrowed USDC, so the deposit half of a `transfer_margin` (`borrow`, then `deposit_margin`; ADR 0008) counts too.
  - The owner's `withdraw_margin` subtracts what it moves when Phoenix pays at once. When Phoenix queues the request, nothing moves then: `claim_margin` subtracts what it unwraps once the crank has paid. It unwraps all the account holds of Phoenix's collateral token, whoever's payout it was ("What the limits bound").
  - The counter never goes below zero.
  - The autopilot's moves leave it unchanged: `top_up_trading`, `repay_lending`, `return_excess`, `finish_withdrawal`.
  - So `deposit_margin` keeps its 19 accounts and reads no view and no price. A stale oracle at Phoenix, or a new version of Hawkeye, cannot block a deposit.
- **Refusal.** A deposit that would take the account above a limit fails with `AboveDepositLimit`, a postcondition error (`0xBA11_06xx`). The transaction fails, so nothing moves.
- **Where the checks sit.** In the owner instructions' own handlers (`instructions/`), never in the venue adapters' shared deposit (`venues::phoenix::ops::deposit`), which `top_up_trading` runs too. A test names it: a top-up of an account above its margin limit passes.
- **Only these two instructions read a limit.**
  - The envelopes bound withdrawals, borrowing and orders.
  - These never read a limit: repayments, reductions, cancellations, claims, the remedies (`top_up_trading`'s deposit of borrowed USDC among them), `finish_withdrawal`, the settings and close-all's steps.
- **`None` means no limit.** The upgrade that ends the beta raises the limits or removes them (ADR 0014).
- **Tokens, not dollars.** No oracle takes part, so none can make a deposit pass or fail. The values may be chosen in dollars: the value is converted at the day's price when it is set, and its dollar worth then moves with JLP's price.

### At a limit

- **An account at or above a limit can do everything but deposit more.** It gets there by deposits, or by a limit lowered under it. Nothing is forced.
- **Depositing is itself a way to a safer account** (ADR 0008 counts deposits as taking risk away), and that way closes at a limit.
  - JLP falls: an owner at `COLLATERAL_LIMIT` cannot add JLP.
  - A short loses: an owner at `MARGIN_LIMIT` cannot add margin. The counter does not fall as equity falls, so the room never opens by itself.
- **The routes left:**
  - repay on Kamino, with USDC transferred into the account by a plain SPL transfer, which no limit reads;
  - reduce or cancel on Phoenix;
  - in `Protect`, the autopilot's top-up, which no limit reads;
  - switching to `Protect`, which applies at once.
- The web shows them to an owner at a limit (asked of the web).

### What the limits bound

- **Bounded: what owners deposit.** Per account, at most `COLLATERAL_LIMIT` of receipts and `MARGIN_LIMIT` of net USDC deposits.
- **Not bounded:**
  - the autopilot's top-ups of borrowed USDC: up to the borrow cap, and beyond it when the owner repays with USDC from outside and lets the autopilot borrow again, for example after raising the trading band;
  - profits;
  - the autopilot's queued withdrawal, when the owner's `claim_margin` unwraps its payout before `finish_withdrawal` does: the counter falls by what the autopilot withdrew, and the owner may deposit as much again. `finish_withdrawal` then finds no payout and, after its window, clears the record without repaying (ADR 0009);
  - tokens left in the account's token accounts: a transfer cannot be refused. The web never leaves more there than the next step needs;
  - the receipts' rate, if Kamino lets JLP be borrowed: the collateral limit in JLP then grows with the interest. Revisit if the reserve's borrow limit is raised.
- **Watched instead.** The indexer computes each account's total under the program and alerts above a threshold the team sets (asked of the indexer). The team can lower the limits by an upgrade, which waits the beta's 24-hour time lock (ADR 0014).

### Invitations

- **The invitation pays the rent.** `create_account` takes a payer, a signer and writable, beside the owner: from 5 accounts to 6.
  - While the program's constant `INVITATION` names a key, the payer must be that key. Otherwise `NotInvited` (`0xBA11_01xx`).
  - When it is `None`, anyone may pay, the owner included, as today.
  - The account stays in the instruction for good: someone paying an owner's rent is useful after the beta too.
- **The owner still signs**, as today; an unsigned owner fails with `MissingSignature`. Otherwise anyone could create `[SEED, owner, index]` with settings of their choosing, and no instruction closes a Ballast account.
- **The owner may be the payer.** That is an explicit exception to the common attack C4, "one key in two account slots" (threat model §9.1), tested under `None` and with a key.
- **The team's invitation service builds the whole message** for an invited wallet, as Phoenix's onboarding API does for its own key (`docs/research/phoenix.md` §2.2):
  - the owner is the fee payer;
  - one `create_account`, for the invited owner and index;
  - nothing else touches the key, which only co-signs;
  - one account for each invitation, up to the number decided.
  A signature covers the whole message: a key that signed what others built could pay their fees, send its lamports or open several accounts.
- **What the key can do.**
  - It moves no money. It pays rent and admits new accounts, nothing else.
  - Stolen: anyone can open accounts, as if there were no gate, until an upgrade names another key: at least the time lock, 24 hours in the beta (ADR 0014). The limits on each account still hold, and the key's few lamports are lost.
  - Lost: no account opens until an upgrade names another key. Existing accounts are untouched.
  - It lives in a secrets manager with a small balance.
- **Watched:** the indexer alerts when the accounts opened exceed the invitations signed (asked of the indexer).

### The canary

- **The team's own account, with real money within the limits**, opened by the invitation path before anyone else's (ADR 0014). It is not one of the invitations counted.
- **Its autopilot acts first.** Its mode is `Protect`, and its bands sit inside the defaults (`docs/research/yield-backtest-results.md`, "Default settings"), so in a move the autopilot acts on the canary before it acts on an owner who kept the defaults.
- **Its shape exercises every path**: collateral and debt on Kamino; margin and a hedge on Phoenix; a little JLP and USDC left in its token accounts.
- **Under constant watch.**
  - The keepers follow it as any account, with the same alerts.
  - One of the team's keepers also simulates each of the canary's owner operations alone, a small amount each, and sends nothing:
    - a deposit and a withdrawal on each venue;
    - a repayment and a borrow on Kamino;
    - an order on each pinned market;
    - a withdrawal of tokens to the owner.
  - Each is its own transaction, as an owner sends it, with no lookup table. When a venue's change breaks an owner's path, it shows on the canary first (T-39's residual).
  - A failure the canary's own state does not explain:
    - a step of the way out failing two rounds in a row pages;
    - another operation failing two rounds in a row opens a ticket;
    - an operation not probed for an hour opens a ticket (`apps/keeper/README.md`, "Canary").
  - It keeps room of at least `canary.amount` under each limit. Once the limits exist, `AboveDepositLimit` is an expected refusal of its deposits.
  - A reduction needs the position's side, so the probe leaves it out. `close-all plan` on the canary simulates it every week.
  - Every autopilot action on it is reviewed, as every action in the beta.
- **The runbook:** `docs/ops/canary.md`.

### Values proposed for the first wave (the team decides)

- `COLLATERAL_LIMIT`: about $10,000 of JLP when set, about 2,880 JLP at the snapshot's virtual price of $3.4720 (`docs/research/kamino-jupiter.md` §10, "Snapshot").
  - In receipts, at the reserve's rate when set. That rate is not measured yet: measure it on the fork.
  - The constant is written in base units.
- `MARGIN_LIMIT`: 5,000 USDC of net deposits. That is what a 50% borrow cap, the 1× JLP strategies' in the yield backtest, lets such an account borrow and move to Phoenix at setup with `transfer_margin`. Later margin arrives through the autopilot's top-up, which the limit does not read.
- 20 invitations: at most about $300,000 deposited by owners, about $200,000 of their own JLP and up to $100,000 of USDC, their own or borrowed. Profits and what the autopilot borrows come beside it.
- The beta lasts at least four weeks. The limits rise only on the beta's metrics, after a period without incidents.

### Tests (when built)

- The counter:
  - a deposit adds what it moved;
  - the owner's paid withdrawal and claim subtract what they moved;
  - it never goes below zero;
  - the autopilot's flows leave it unchanged.
- Each deposit at its limit passes; one base unit above fails with `AboveDepositLimit`; with `None` nothing is refused.
- A deposit passes while Hawkeye's view would fail: it reads none.
- A top-up of an account above its margin limit passes.
- A fuzzed property: with the limits below every account's holdings, each instruction but the two deposits behaves as without limits.
- `create_account`:
  - the owner as payer passes;
  - an unsigned owner fails with `MissingSignature`;
  - a payer other than the key fails with `NotInvited`;
  - an unsigned payer fails with `MissingSignature`;
  - with `None`, any payer passes;
  - the common attacks run on the new account (threat model §9.1), C4 with its exception.

## Alternatives

- **The margin limit read from `ViewMargin`** (this ADR's first draft): the trader's collateral after `deposit_margin`, as `withdraw_margin` reads it, with Hawkeye and the perp asset map added to the deposit's accounts. Rejected after the review:
  - the deposit would read Phoenix's prices and Hawkeye. In a rally with Phoenix's oracle 20 seconds behind, the view fails. The autopilot's top-up already fails then, since it reads the same view, and the owner's deposit, the last route to add margin, would fail too;
  - a new version of Hawkeye would block every deposit until our upgrade lands, at least 24 hours later.
- **A ceiling on the trading band during the beta**, to bound the autopilot's top-ups. It bounds nothing: the margin the band asks for grows with the position, and the position grows with the margin.
- **The top-up held at the margin limit**, the rule treating margin above it as at target. It withholds protection from an account at the limit in a rally, against the reading above.
- **No gate on-chain: invitations in the web and the SDK only.** No key and no change to `create_account`. But the program stays open to anyone who calls it, and nothing bounds the number of accounts: the team learns it from the indexer and can only lower the limits by an upgrade, a day later. Acceptable if the team wants no key at all; then the beta is "invited" only for those who use our web.
- **A total counted on-chain**: a global account written by every deposit. That is global state (T-64), it serializes deposits, and one depositor could fill it for everyone.
- **Phoenix's activation as the gate.** It is not ours: Phoenix's API activates any trader. A Flight builder's onboarding key (T-46) gates only the trading leg.
- **Limits in dollars.** Every deposit would need a refreshed price, and a failed oracle would refuse a deposit, against the reading above.
- **Limits on borrowing or positions.** The envelopes already bound both from the collateral and the margin. Capping them adds checks to the instructions that change risk, which an owner may need in a crash.
- **Limits kept in each account, set by the owner**: they would bound nothing.
- **Limits as an invariant of the venue configuration**, pinned when a venue opens. Raising a limit would then mean a new configuration and a migration of every account, not one constant.

## Consequences

- **Easier.** What owners deposit is bounded for each account, and the invitations bound the number of accounts. The canary meets a broken path before an owner does.
- **Harder.**
  - A counter in the account's reserved bytes: the layout's version and its reserved-zero rule (T-62).
  - `create_account` takes a payer: a contract change for the SDK.
  - An owner at a limit sees deposits refused and must be told why, and which routes are left.
  - An invitation service is one more thing to run.
- **Not bounded:** the autopilot's borrowed margin, profits, the owner's claim of the autopilot's payout, tokens left in token accounts and the receipts' rate ("What the limits bound"). The indexer watches the total instead.
- **Amends, when accepted:**
  - ADR 0008: the payer, not the owner, pays `create_account`'s rent; deposits check a limit after them; the deposit half of `transfer_margin` counts toward the margin limit.
  - ADR 0014: the time lock's "while amounts are capped" reads "while deposits are capped"; "Nothing else is privileged" gains the invitation key, privileged over admission only.
  - Threat model: §9.2's deposits, taken "whatever the health", gain the limit; C4 gains its exception for the owner as payer.
- **Asks of the SDK, the web and the services** (requests, not changes to the contract):
  - SDK: `createAccountInstruction` takes a payer, the owner by default, and the owner still signs; the two new errors. `depositMarginInstruction` does not change.
  - Web: each limit and the room left, before a deposit; a deposit over it is not offered; at a limit, the routes left.
  - An invitation service: it checks an invitation, builds the message and co-signs `create_account` as the payer.
  - Indexer and dashboards: each account's total under the program against a threshold, and the accounts opened against the invitations signed.
- **Waiting.**
  - A review of the contract changes with the SDK, then the program's part with its tests.
  - The team's values, and the key.
  - The receipts' rate, measured on the fork.
  - The program on mainnet, for the beta itself: there since 2026-12-06, without this record's part (Status).
- **Revisit** with the beta's metrics, and remove the gate and the limits at the public launch.
