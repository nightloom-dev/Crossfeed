# 0009. Autopilot instructions: one per remedy, the rule as precondition

- Status: accepted. Proposed, then revised after an adversarial review (see Review); its contract was then reviewed from the SDK's side and accepted (Refinements, 2026-12-04): the instruction list and accounts, the events, the account's new field, how health is read for a decision, and which remedies run while a withdrawal is pending. Built, and on mainnet with the program since 2026-12-06 (`docs/ops/mainnet-launch.md`).
- Date: 2026-12-04

## Context

The autopilot is protection anyone may call and no one can turn into harm. A first sketch named `protect_phoenix`, `protect_kamino`, `deleverage` and `return_excess`, with the amounts computed by the program. Since then:

- **The rule exists** (`crates/ballast-math/src/decide.rs`).
  - `decide()` maps both venues' health and the settings to one action: nothing, `TopUpTrading`, `RepayLending`, `ReturnExcess`, `ReduceTrading`, `ReduceLending` or `NoRemedy`.
  - It looks at the trading venue below its minimum first, then the lending venue above its trigger, then the trading venue above its maximum.
  - Its amounts are in the unit of the health it is given. It ignores the mode.
- **The owner's instructions exist** (ADR 0008). The adapters run each venue operation by CPI, check every account, and measure what moved. The lending and trading envelopes check the owner's risky actions.
- **Phoenix may queue a withdrawal** (`docs/research/phoenix.md` 3.3; threat model T-42):
  - a permissionless crank pays it later, in Phoenix's wrapped USDC;
  - a trader has at most one request, and a new request replaces it;
  - Phoenix may also reject or drop a request at the crank, for example when the trader's margin no longer covers it;
  - the crank pays into whichever token account of the trader's wallet its caller names, not only the wallet's associated one (fork: `the_crank_pays_any_token_account_of_the_wallet`).

  The request lives in Phoenix's withdraw queue account, up to 2,048 of them, each naming its trader. Phoenix frees a request's place once it is paid or dropped, so the queue does not keep its outcome.
- **USDC is not exactly a dollar on Kamino.** Phoenix counts a unit of its collateral as a micro-dollar. Kamino values USDC debt at the reserve's oracle price, 0.99974 at the snapshot, times its borrow factor, 100%. A borrow also owes klend's origination fee, zero at the snapshot.
- **klend refuses a borrow for reasons beyond the obligation's limit** (`lending_operations.rs`, `borrow_obligation_liquidity`):
  - the reserve's free liquidity, net of its own withdrawal queue;
  - the reserve's borrow limit;
  - its utilization limit;
  - its debt withdrawal cap per interval;
  - outside an elevation group, its limit on what it lends outside them; inside one, a limit per collateral;
  - borrowing disabled on the market, a debt past its maturity.
- **The threat model leaves decisions to this record** (`docs/security/threat-model.md`):
  - the keeper fee (T-25, T-26, T-64);
  - venue availability (T-30, T-36, T-41, T-44);
  - the composition guard (T-29 to T-31, T-38);
  - price checks for the autopilot (T-24, T-36);
  - `ReduceLending` (T-50, T-51);
  - multi-step state (T-42, T-76);
  - callers under CPI (T-33);
  - what `return_excess` does (T-25, T-76).
- **Transactions are tight** (ADR 0006): every autopilot instruction reads both venues, so it carries both venues' health accounts on top of its action's.

## Decision

### One instruction per remedy

| Tag | Instruction | The rule's action | What it does |
|---|---|---|---|
| `0x41` | `top_up_trading` | `TopUpTrading { amount }` | Borrows USDC on the lending venue and deposits it as trading margin |
| `0x42` | `repay_lending` | `RepayLending { amount }` | Withdraws free trading margin and repays lending debt with it |
| `0x43` | `return_excess` | `ReturnExcess { amount }` | The same, for margin above the band's maximum |
| `0x44` | `reduce_trading` | `ReduceTrading { fraction }` | Reduce-only orders that close the fraction of every position on the pinned markets |
| `0x45` | `finish_withdrawal` | none: the second step | Repays lending debt with what Phoenix paid for the autopilot's queued withdrawal |

`apply_settings` (`0x40`) stays as it is. Names follow the rule's actions, not venues (ADR 0008 names operations by role): the instruction that tops up the trading venue is the same whichever venue holds the slot.

`ReduceLending` and `NoRemedy` have no instruction:
- no permissionless path from JLP to USDC is proven;
- `NoRemedy` is a state, not an act.

Both reach the owner as the keeper's alert. A proportional reduction, selling a share of JLP and closing the same share of the hedge, is left open.

`return_excess` only repays. USDC has no loan-to-value in the JLP market, so as collateral it would buy nothing, and the rule returns at most the debt.

### The rule is the precondition

Each remedy, in this order:

1. Refuses unless the mode in force is `Protect` (`AutopilotOff`).
2. Reads both venues' health in the instruction, and the settings in force.
3. Runs `decide()` and refuses unless the action is the instruction's own:
   - `NotTriggered` if the rule finds nothing to do;
   - `OtherRemedy` if it finds another action.
4. Refuses if a withdrawal is pending and the remedy may not run then (see below, `WithdrawalPending`).
5. Takes the amount or the fraction from the rule. The caller passes no arguments, so it cannot choose one.
6. Acts through the adapters.
7. Reads again what the action touched and checks what follows.

Two remedies in one transaction are two decisions: the second reads the state the first left.

### Health for a decision, in USDC

The SDK reads health the same way, so that anyone can predict the program's decision off-chain.

**The unit is a base unit of USDC** (F6 of the review). Both venues' health is expressed in it before `decide()` runs, so every amount the rule returns is a token amount: borrowed and deposited, withdrawn and repaid. No amount is converted after the decision, and none can miss its target by the gap between USDC and a dollar.

**Trading:**
- Phoenix counts a quote lot as a micro-dollar, and a quote lot is a base unit of USDC: its health is already in the unit.
- Hawkeye's views are read as for the owner's operations: Hawkeye's return data only, of the version the program reads, covering every position (ADR 0008, refinements).
- The instruction also reads Phoenix's withdraw queue. An active request of the trader's, whoever made it, counts as paid: the amount and the queue's enqueueing fee are taken from equity and from what may be withdrawn. Phoenix keeps the collateral until it pays.

**Lending.** The instruction refreshes both reserves and the obligation, then:

1. **An obligation klend has closed reads as no position:** zero everywhere. A withdrawal that leaves an obligation empty closes it.
2. **Prices liquidators cannot act on read as no position either.** Unless both the obligation and the USDC reserve passed the price checks klend's liquidation requires (loaded, recent, usage allowed), the lending health is zero everywhere. Nobody can liquidate on such prices, and the rule then protects the trading venue alone, instead of every remedy failing (F4).
   - The reserve's own checks count because the obligation's are those of the reserves it uses: before its first borrow, they leave the USDC reserve out.
   - A USDC price too small to weigh a unit, zero included, reads the same.
3. **Otherwise the obligation's values are divided by what a unit of USDC debt weighs:** the USDC reserve's price times the borrow factor klend applies to the obligation, which is at least one, and one in an elevation group. Collateral and limits are rounded down, debt up.
4. **A borrow needs every price check,** and klend refuses one without them. Unless every check passed on both accounts, the allowed debt is cut to the debt: no capacity. `decide()` then goes to its next branch, a reduction, instead of a top-up that cannot land (T-36).
5. **The capacity counts what klend would really lend.** The allowed debt becomes the debt plus the largest borrow that fits all of:
   - the rule's capacity under the band in force: the obligation's limit, the owner's borrow cap, the trigger;
   - the reserve's free liquidity, net of its withdrawal queue, whose claim is rounded up;
   - the reserve's borrow limit and its debt withdrawal cap;
   - its utilization limit, less a margin that covers klend's rounding of the utilization;
   - outside an elevation group, the reserve's limit on what it lends outside them;
   - the origination fee, which the debt owes on top of what is received.

   The rule's top-up is then always one klend accepts on these limits, and its debt, fee included, stays within the cap and the trigger. Property tests check both against a model of klend 1.28.0's arithmetic (`venues/kamino/decision.rs`).

   klend refuses a borrow of one unit that owes a fee as too small. With a fee, the capacity is never one unit, so a top-up of one unit borrows two instead.

Step 5 depends on the band, so the lending adapter reads it with the settings in force. With no fee and a reserve far from its limits, it changes nothing.

**Nothing to come is counted.** A payout still in the queue is never counted as repaid on the lending side. Counting it would let a top-up borrow against a repayment that may never arrive. What the rule would do with a queued repayment is handled by which remedies may run while it is pending (below), not by the health.

**The same instruction:** every read happens inside it. No caller can place anything between a read and the action except what the composition guard allows.

### What is checked after

After the action, from the venues it touched read again:

- **Nothing left the account.** Tokens moved only between the account's token accounts and its venue positions. The adapters check the destinations and measure the amounts. In `top_up_trading`, the USDC borrowed is the USDC deposited, through one token account.
- **The protected venue's health rose:**
  - after `top_up_trading` and `reduce_trading`, trading equity over maintenance margin;
  - after `repay_lending` and `return_excess` paid at once, the lending venue's debt over liquidation debt.
- **The other venue stayed inside its band:**
  - after a borrow, the lending envelope: the borrow cap and the trigger;
  - after a margin withdrawal, the trading envelope: the band's minimum, with a queued request counted as paid.
- **No position grew.** After `reduce_trading`, no position is larger than before or on the other side. The margin remedies send no orders.

A venue the action did not touch is not read again: its health after is its health before.

A first step whose withdrawal queued cannot raise the lending venue's health. Its check is narrower (T-42): the queue holds the trader's request for the amount asked, and the trading envelope holds with it counted as paid.

`finish_withdrawal` only repays, which takes risk away, so it checks nothing after, as the owner's `repay` does.

### A withdrawal that queues

**The record.** The account records the autopilot's request in its reserved bytes: the amount, the slot it was asked in, the slot its payout was first not found, and the remedy that asked. All zero means none, so accounts created earlier read as having none.

**Step one.** `repay_lending` or `return_excess` requests the withdrawal into the account's associated token account for Phoenix's wrapped USDC.
- If Phoenix pays at once, the same instruction unwraps the payout and repays.
- If it queues, the instruction records the request and stops there.

**Who cranks.** Anyone, with Phoenix's own instruction. The caller of the crank chooses where the payout lands, among the token accounts of the account's PDA. An account anyone can create for the PDA receives it as well as the associated one (F2). So the program never assumes where the payout is: whoever finishes names the account that holds it.

**`finish_withdrawal`**, by anyone, in every mode, since it completes a decision taken under `Protect`:
1. Refuses without a recorded request (`NoPendingWithdrawal`).
2. Refuses while the trader has an active request in the queue (`WithdrawalNotPaid`).
3. Reads the account the caller names: any token account of Phoenix's wrapped USDC that the PDA owns.
4. **If it holds at least the amount requested,** Phoenix paid: the instruction unwraps the amount requested into the account's USDC, repays the debt with it, and clears the record. It does not repay if klend has closed the obligation or the obligation has no debt: the USDC then stays in the account. klend repays at most the debt; the rest stays too.
5. **If not, and the payout was not missed before,** the instruction notes the slot (`WithdrawalUnpaid`). Phoenix may have dropped the request, or paid it into another account.
6. **If not, and it was missed at least 150 slots ago** (about a minute), the instruction clears the record without repaying. Otherwise it refuses (`PayoutNotFound`).

The window lets a keeper find a payout sent to another account (it reads the crank's transaction, or lists the PDA's token accounts) before anyone can clear the record. A dropped request costs lending protection at most the window.

Phoenix pays a request in full or not at all, so an account holding less than the amount holds no payout. Wrapped USDC the account held before, from an unclaimed payout of the owner's, can still complete the repayment in its place: the owner's idle money repays debt the rule meant to repay.

**While a withdrawal is pending** — the record is set, or the trader has an active request, whoever made it:
- `repay_lending` and `return_excess` refuse (`WithdrawalPending`). A new request would replace the pending one and its place in the queue (T-42), or lose track of a payout not yet repaid.
- `reduce_trading` refuses (`WithdrawalPending`) unless the trading venue is below its minimum. Above it, the rule reduces the hedge only to free margin for lending, and that margin cannot leave Phoenix until the pending request is paid: the reduction would cost slippage and neutrality for nothing (F1).
- `top_up_trading` runs, and so does `reduce_trading` for a trading venue below its minimum. The rule looks at that first, and its capacity counts nothing to come.

The keeper sees a lending remedy the rule names but cannot run, and waits; it alerts the owner after a configured time. While the owner's own request is pending, lending can only wait too.

**The owner's exit.** While the record is set, the owner's `withdraw_margin` refuses (`WithdrawalPending`): a request of the owner's would replace the autopilot's, and its payout could be taken for the autopilot's. The owner is not locked in:
- the request is already bringing margin to the account;
- anyone can crank it and then run `finish_withdrawal`, which works even after close-all has emptied and closed the obligation. A wallet that adds Lighthouse's assertions, as Phantom and Solflare do, passes the guard beside `finish_withdrawal` (Refinements, 2026-12-05). A wallet that adds any other instruction fails it, so the owner finishes from a client that sends the transaction as built, or waits for a keeper (Refinements, the review from the SDK's side);
- a dropped request clears after the window.

The owner's own requests stay the owner's: `withdraw_margin` may replace them, as before. `claim_margin` may unwrap a payout before `finish_withdrawal` does: the owner then takes over, and the record clears after the window.

**If a step hangs.** A request Phoenix has not paid stays in the queue, and nothing else is lost. Phoenix has a cancelled state for requests, but no one has tested how to reach it: until then, there is no cancellation.

**Reading the queue** costs a walk over its requests: nothing when it is empty, as at the snapshot, and up to 2,048 entries under stress. It is to be measured on the SBF build.

### The keeper is paid nothing yet

- No fee in this version.
- The caller signs and pays the transaction fee, and nothing leaves the account to it.
- The event records the caller.

A fee needs a decision on a protocol share, which touches invariant 2 (`docs/security/audit-package.md`, "Invariants"). It would be computed by the program, so it adds no argument. Without a fee only our keeper runs: the hackathon's case.

### Who may call

**Top level only** (`CalledByProgram`). The instructions sysvar names the transaction's current instruction. It must be this program's, with this instruction's tag. Otherwise another program called this one, and could run code around it that the guard cannot see (T-33).

This holds because:
- the runtime refuses a program that calls back into a program already running, except itself;
- this program calls itself only to emit events, which never run a remedy.

The check reads the sysvar the guard reads, and needs no unsafe call for the stack height.

**A composition guard** (`ForeignInstruction`). Every top-level instruction of the transaction must be one of:
- Compute Budget's;
- this program's permissionless ones: `apply_settings`, the remedies and `finish_withdrawal`, for any account;
- klend's refreshes: `refresh_reserve`, `refresh_obligation`, and `refresh_reserves_batch` only when it updates prices (its `skip_price_updates` is false: what it does otherwise is unverified);
- Scope's, which only refresh prices to anyone;
- Phoenix's `ConsumeWithdrawQueue`;
- the associated token program's `CreateIdempotent`;
- the System program's `Transfer` (tips).

This keeps flash loans, and every other way to move a venue without capital, out of a remedy's transaction (T-29 to T-31, T-38). Owner instructions are left out too: a keeper needs none. A keeper may batch several accounts. The guard applies to `finish_withdrawal` as to the remedies, with one program more beside it alone: Lighthouse, whose assertions wallets add (Refinements, 2026-12-05).

The guard sees one transaction. A bundle of transactions still lets someone trade around a remedy with their own capital, as can a remedy on an account they set up to trigger. Prices then bound it (below), not the guard.

**Token accounts.** The account's USDC token account, and the wrapped USDC account Phoenix pays an immediate withdrawal into, must be the PDA's associated token accounts in every permissionless instruction. Only `finish_withdrawal`'s source may be any wrapped USDC account the PDA owns, since the crank chooses it.

### Prices a caller can influence (F5)

- **The reduction's limit comes from Phoenix's index price:** the oracle price of the asset, which only Phoenix's oracle authority updates. `reduce_trading` sends each order with a limit of the index price worsened by the settings' maximum slippage, and the post-check confirms no position grew. Phoenix's mark price takes the median with the book, which a trade earlier in the bundle can move; the index cannot be moved by trading. The program forms the index from the oracles' prices in Phoenix's perp asset map (Refinements, 2026-12-05).
- **Scope chooses among sources.** Kamino's JLP price is the most recent of several sources that agree within 500 bps. A caller who refreshes only one source can pick JLP's price within that band, even through a bundle. The same price drives klend's liquidations; the guard cannot narrow it. The band and the trigger's distance from liquidation must absorb it: a residual risk the keeper watches by comparing the sources.

### What the rule still cannot know

The lending health now carries the price checks, the reserve's liquidity and limits, and the fee. `decide()` still cannot see:
- inside an elevation group, its limit on debt against each collateral (the JLP market's obligations use none);
- borrowing disabled on the market, a debt past its maturity;
- the market's minimum net value left in an obligation after a borrow;
- a frozen trader (T-41).

A refused action fails whole, nothing happens, and the keeper alerts. A reserve drained in an earlier transaction of a bundle now reads as no capacity, so the rule reduces instead of stalling; the attacker pays for the borrow that drains it, and the reduction is bounded by its limit price.

### Events

**`Protected`**, emitted by each remedy (`0x41` to `0x44`):
- the remedy;
- the caller;
- the amount in USDC base units:
  - deposited for a top-up;
  - repaid for a withdrawal paid at once;
  - requested for a queued one;
  - zero for a reduction;
- the fraction for a reduction, in basis points;
- whether Phoenix queued the withdrawal;
- both venues' health before, as the decision read it, in USDC base units;
- both venues' health after, read the same way.

With the settings in force, a reader can run `decide()` on the health before and get the action that ran. Owner events carry the lending health in dollars as the venue reports it; only `Protected` carries the decision's units.

**`OrderSent`**, reduced, emitted by `reduce_trading` for each order it sent, before `Protected`. Its layout is the owner's: no new layout for orders.

`Protected` is the last event of its instruction. A reader groups a transaction's events by instruction, and tells the autopilot's orders from the owner's by the `Protected` that ends the group.

**`WithdrawalFinished`**, emitted by `finish_withdrawal` when it clears the record:
- the caller;
- the remedy that requested;
- the amount requested;
- what was unwrapped: the amount requested, or zero when the window passed without a payout;
- what was repaid.

**`WithdrawalUnpaid`**, emitted by `finish_withdrawal` when it first misses the payout:
- the caller;
- the remedy that requested;
- the amount requested;
- the slot from which the record may be cleared.

Owner events carry no health from before; `Protected` carries both, because the autopilot reads both to decide (ADR 0008).

### Accounts

Every remedy takes:
1. the caller (signer);
2. the account (writable);
3. the lending venue's programs and refresh group, which include the instructions sysvar the guard reads;
4. its action's lending group, if any;
5. the trading venue's views and Phoenix's withdraw queue;
6. its action's trading groups;
7. the event accounts.

Each account is listed once, at its first place, across both venues (ADR 0008, refinements). The account's USDC associated token account is one account for both venues: the destination of a borrow is the source of a deposit, and the destination of an unwrap the source of a repayment.

`reduce_trading` takes every pinned market's order book and splines, in the configuration's order. A place without a pinned market takes this program's address, as `open_phoenix` does. Reducing one market per call would let a caller reduce the same hedge again and again, and leave the account unhedged on one asset.

`finish_withdrawal` takes the caller, the account, the lending venue's programs, refresh and debt groups, the wrapped USDC account that holds the payout, Ember's accounts, the withdraw queue and the event accounts.

The exact lists are fixed with the vectors; the fork measures them (`docs/reference/compute.md`).

## Alternatives

| Option | For | Against | Verdict |
|---|---|---|---|
| **One `autopilot` instruction that runs whatever the rule returns** | One entry point | It must take every action's accounts at once, too many for a transaction | Rejected |
| **The caller passes the amount, capped by the program** (`ballast-tech.md` 5.3) | The keeper can split a large action | A second source of truth for the amount; dust and repeated calls (T-25) | Rejected: the rule's amount |
| **Per-venue names** (`protect_phoenix`, `protect_kamino`) | Matches the first sketch | Ties the instruction to a venue, against ADR 0006 and ADR 0008's naming by role | Rejected |
| **`reduce_trading` per market** | Fewer accounts per call | A caller could reduce one hedge repeatedly and unbalance the account | Rejected |
| **A fee now** | Third-party keepers from the start | The protocol share is a decision of its own; zero is safe and enough for the hackathon | Deferred |
| **No composition guard** | Composable with anything | Leaves the decision open to same-transaction manipulation and flash loans | Rejected |
| **Stack height for "top level only"** | The runtime's own measure | Needs an unsafe syscall the crate denies; the sysvar check is equivalent here | Rejected |
| **Resend a queued withdrawal** | Simpler state | Replaces the pending request and may lose its place in the queue | Rejected |
| **Only the account's own record, no queue read** | No walk over Phoenix's queue | The owner's request would be invisible to the rule and replaced | Rejected |
| **Refuse `top_up_trading` while a withdrawal is queued** | Avoids borrowing while a repayment is on its way | The payout leaves Phoenix later: refusing the top-up can leave it short until liquidation | Rejected |
| **Credit the queued repayment to the lending debt** (F1's first fix) | The rule sees the state after the payout | The rule looks at the trading venue first, so the credit changes no remedy that may run while pending; it adds a formula to the SDK, and credits a dropped request until someone notices | Rejected: the pending refusals |
| **Lending health in dollars, converted to USDC for the borrow only** (the first version of this record) | One unit for lending health everywhere | Repayments and returns miss their target by the gap between USDC and a dollar; the next call cuts the hedge (F6) | Rejected: USDC units |
| **`finish_withdrawal` reads only the associated token account and always clears** | Simple | The crank's caller can pay elsewhere and void the repayment, again and again (F2, confirmed on the fork) | Rejected: the named account and the window |
| **Clear an unpaid record only by the owner** | No window | A request Phoenix drops in a crash would stop lending protection until the owner acts | Rejected |
| **Repay from idle USDC and wrapped USDC first** (F2's last fix) | Uses money already in the account | The rule would need idle funds as an input to choose well; the owner's money would move without a decision about it | Deferred |

## Consequences

- **Easier:**
  - each remedy has one precondition anyone can check off-chain: the rule's action on the state as read;
  - the keeper only has to find which instruction the rule names, and a wrong guess fails harmlessly;
  - every amount comes from one function, the same one the SDK and the web run, and is already a token amount;
  - in a crash or a rally that fails a borrow's price checks, or drains the USDC reserve, the rule reduces instead of trying a top-up that cannot land;
  - when the lending venue's prices cannot be acted on, the trading venue stays protected.
- **Harder:**
  - every remedy reads both venues and the withdraw queue, so it pays two health reads and a walk in compute and accounts;
  - the lending adapter reads the USDC reserve's price, liquidity, limits and fee, and the SDK must read them the same way;
  - the guard refuses a keeper's bundle with a tip by a program not on the list;
  - the owner's `withdraw_margin` waits while the autopilot's withdrawal is pending;
  - the keeper must find a payout the crank sent elsewhere within the window;
  - the SDK must read health as the program does, capacity and queued requests included, to predict a decision.
- **Open:**
  - `ReduceLending`;
  - the fee;
  - an elevation group's limits per collateral, and a frozen trader;
  - cancelling a queued withdrawal;
  - repaying from idle funds;
  - klend's own rounding of a full-capacity borrow: no fork test checks a borrow of the whole capacity yet. How klend's and Phoenix's instructions behave under CPI from this program, the fork shows on the SBF build (Refinements, "the remedies on the SBF build").
- **Revisit when:**
  - a second venue of a role is added;
  - Phoenix documents a way to cancel a withdrawal, or records a request's outcome;
  - a fee is decided;
  - the fork shows a CPI refresh fails (the top-level refresh fallback is already on the guard's list).

## Review

An adversarial review of the first version (2026-12-04) found six problems. What changed:

| Finding | Severity | Change |
|---|---|---|
| F1: a queued repayment made the rule cut the hedge for margin that could not leave | High | `reduce_trading` refuses while a withdrawal is pending, unless the trading venue is below its minimum |
| F2: a decoy token account voided the second step | High | Confirmed on the fork: the crank pays any token account of the wallet. `finish_withdrawal` reads the account the caller names, and clears an unpaid record only after a window |
| F3: the record could trap the owner's exit | Medium | `finish_withdrawal` works on a closed obligation or one with no debt; a dropped request clears after the window |
| F4: unreadable lending stopped trading protection; a dry reserve stalled it | Medium | Unpriced or closed lending reads as no position; the capacity counts the reserve's liquidity and limits |
| F5: the reduction's limit and Scope's sources | Medium | The limit comes from the index price; `refresh_reserves_batch` only with price updates; Scope's band is a recorded residual |
| F6: amounts converted to tokens for the borrow only | Low to medium | Health for a decision is in USDC base units |

It confirmed as sound: top level only, no flash loans next to a remedy, no amounts from the caller, no path that moves value out, the repay-only `return_excess`, and the price checks on the lending health.

## Refinements

Made while implementing, with the vectors that fix them:

- **2026-12-04, `top_up_trading`.**
  - **Arguments first.** A remedy takes none. Any byte after the tag is `InvalidInstructionData`, before an account is read.
  - **The shared frame's order.** It checks, in this order:
    1. the caller, the account and the event accounts;
    2. the token accounts;
    3. both venues' accounts for the decision;
    4. the composition guard;
    5. the mode.

    A remedy's own groups are checked as it runs, before anything is sent to them.
  - **Token accounts.** The frame checks that `usdc_account` and `phoenix_usdc_account` are the account's associated token accounts (`WrongAddress`). Their descriptions in the reference say so.
  - **The debt group in a remedy:**
    - its token account is `usdc_account`;
    - its liquidity mint is `usdc_mint`, which Phoenix's groups pin.

    klend still checks both against the debt reserve, so the reserve must lend the USDC Phoenix takes (`WrongReserveAccount`).
  - **`top_up_trading` takes 42 accounts.** Their keys alone take 42 × 32 bytes, more than a transaction's 1,232. A keeper sends a v0 transaction with an address lookup table of the fixed addresses: the programs, Phoenix's globals, the market's and the reserves' accounts. Its compute is measured on the fork (below).
  - **Healthier trading** compares equity over maintenance margin before and after as a cross-product in 128 bits. With no requirement after, any equity is healthier.
  - **`Protected`** records the amount the deposit measured.
  - **Not shown on the host.** Off-chain a CPI does nothing. These wait for the fork once the program builds for SBF:
    - the amounts borrowed and deposited;
    - the lending envelope after a real borrow;
    - `UnexpectedBalance`.
- **2026-12-04, `repay_lending`, `return_excess` and `finish_withdrawal`.**
  - **One handler for both repayments** (`instructions/repayment.rs`). After the frame, each:
    1. refuses unless the rule's action is its own (`NotTriggered`, `OtherRemedy`);
    2. refuses while a withdrawal is pending (`WithdrawalPending`);
    3. checks the lending venue's accounts of the repayment, before anything is sent: a debt reserve that lends another dollar is refused before the withdrawal (`WrongReserveAccount`).
  - **42 accounts each, the same list:** the frame, both venues' accounts for the decision, the debt group, Phoenix's accounts of the withdrawal with `phoenix_usdc_account` the associated one, the event accounts. A keeper sends them with an address lookup table, as `top_up_trading`.
  - **A withdrawal Phoenix neither paid nor queued** is refused (`WithdrawalNotQueued`, T-42): the account's wrapped USDC did not rise, and the queue does not hold the trader's one request for the amount.
  - **Paid at once.** The same instruction unwraps the payout, repays what reached the account's USDC, and the lending venue's debt over liquidation debt must have fallen (`NotHealthier`), compared as a cross product in 128 bits. Debt repaid to nothing counts as fallen. `Protected` records the amount repaid.
  - **Queued.** The instruction records the request and stops. `Protected` records the amount requested, `queued` set, and the lending health after is the one before.
  - **`finish_withdrawal` takes 33 accounts:** the caller, the account, the lending venue's accounts and its accounts of a repayment, Ember's accounts with `payout_account` in place of the associated token account, Phoenix's withdraw queue, read-only, and the event accounts. It reads no margin, so it takes none of Hawkeye's accounts.
  - **`payout_account`** is any token account of Phoenix's wrapped USDC the account owns (`WrongTokenAccount` otherwise). The fork showed why: Phoenix's crank pays any token account of the wallet its caller names.
  - **Its order:** the accounts, the composition guard, the record (`NoPendingWithdrawal`), the queue (`WithdrawalNotPaid`), the payout account. The guard applies to it as to a remedy, and the guard's list allows it beside the remedies.
  - **A payout found** unwraps the amount requested and repays the smaller of what reached the account and the amount requested. The record clears even if less reached the account. `WithdrawalFinished` records the amount requested, unwrapped and repaid.
  - **A payout missed** the first time: the slot goes into `unpaid_since`, and `WithdrawalUnpaid` gives `clearable_from`, the slot plus `PAYOUT_WINDOW_SLOTS` (150). From that slot the record clears without repaying, with `WithdrawalFinished` of nothing unwrapped and nothing repaid. Before it, `PayoutNotFound`. A payout found after a miss still repays.
  - **The shared `caller` and `account`** read "whoever sends the instruction: anyone, a keeper" and "the Ballast account the autopilot protects", since `finish_withdrawal` is not a remedy.
  - **The attacks on every instruction** now know how each valid call ends on the host. The two repayments end at `WithdrawalNotQueued`, so an attack on them must be refused with another error.
  - **Not shown on the host.** These wait for the fork once the program builds for SBF:
    - a withdrawal Phoenix pays at once, or queues;
    - the trading envelope after it;
    - the repayment, and `NotHealthier` after a real one;
    - the unwrap and the repayment in `finish_withdrawal`.
- **2026-12-04, the review from the SDK's side.** The contract was accepted, and the SDK reads it. The remarks, B1 to B6:
  - **Wallets that add instructions (B1).** Phantom and Solflare may add Lighthouse's assertion instructions to a transaction they sign. The guard refuses such a transaction (`ForeignInstruction`), so an owner cannot run `finish_withdrawal` or a remedy from those wallets. Kept: the guard trusts no program it does not list, and Lighthouse's upgrade authority would be one more. Nothing is locked:
    - a keeper finishes, since the record stops its next lending remedy;
    - the payout is the owner's to claim (`claim_margin`, then `withdraw_tokens`);
    - any client that sends the transaction as built can finish.

    What waits for the record is the owner's next `withdraw_margin`. Allowing Lighthouse's assertions beside `finish_withdrawal` alone is an open decision: it would trust Lighthouse's upgrade authority, which no one has checked yet. Decided on 2026-12-05, below.
  - **`Protected` last (B4).** The rule is under Events. Remedies until now emit `Protected` alone; `reduce_trading`'s tests check it after its `OrderSent` events.
  - **The venues' data (B3).** `docs/reference/venues.md` gives the offsets of Phoenix's withdraw queue and the layouts of Hawkeye's return data, generated from the program's source, with the accounts and data of the views.
  - **Reserves as mainnet has them (B6).** A vector case of `top_up_trading` passes the klend program, read-only, in place of the reserves' absent oracles and debt farm, and one Scope account for both reserves. Each vector account now carries its own flags: a placeholder program is read-only where the account would be writable.
  - **The decision's health (B2)** gets vectors of its own: the venues' bytes, settings and time in, `DecisionHealth` and `decide()`'s action out.
- **2026-12-04, `reduce_trading`.**
  - **35 accounts:**
    1. the caller and the account;
    2. both venues' accounts for the decision;
    3. Phoenix's accounts of an order on every pinned market (`Markets`): the exchange's accounts and the trader account once each, then each market's order book and splines, in the configuration's order;
    4. the event accounts.

    It takes no lending accounts of an action. A keeper sends it with an address lookup table, as the other remedies.
  - **A place without a market** takes this program's address, as in `open_phoenix`. It is checked by address alone: the runtime passes a program the transaction calls read-only, whatever the transaction asks. The vectors show it read-only, a placeholder as in B6. The fork confirms the runtime's part once the program builds for SBF.
  - **The decision reads the positions** with the health, from the same views: one `ViewMarginForAsset` per pinned market. The reduction closes its fraction of what the decision read.
  - **Its order, after the frame:**
    1. the rule's action must be `ReduceTrading` (`NotTriggered`, `OtherRemedy`). A trader below its minimum without a position gets `NoRemedy`, refused as `OtherRemedy`;
    2. `WithdrawalPending`, unless the trading venue is below its minimum;
    3. the markets' accounts (`UnknownMarket`, `NotWritable`);
    4. for each market with a position, `ViewBbo` and its index price (`IndexPriceUnavailable`). Replaced on 2026-12-05, below: the program reads the oracles' prices from Phoenix's perp asset map;
    5. the orders, once every limit is set;
    6. the venue read again: `PositionGrew`, then `NotHealthier`;
    7. the events.
  - **A fresh index price** was last updated at most `INDEX_PRICE_MAX_AGE_SLOTS` (50) slots before: the threshold Phoenix's oracles keep to. An index of zero is none. Either way, `IndexPriceUnavailable` (`0xBA11_0513`). Replaced on 2026-12-05, below: each of the oracles' prices must be fresh, and enough of them for Phoenix's quorum.
  - **Rounding.** The size rounds up and never passes the position. A sell's limit rounds up and a buy's down. With the fixtures' slippage of 0.5%, a long of 1,000 lots at an index of 16,000 sells 451 lots for a fraction of 45.08%, at no less than 15,920.
  - **No position grew** (`PositionGrew`, `0xBA11_0605`): none larger than before, none on the other side, none where there was none.
  - **Events.** An `OrderSent`, reduced, for each order, in the configuration's order, then `Protected` with the fraction and no amount. Its lending health after is the decision's: the reduction does not touch the lending venue.
  - **`UnknownMarket`** now also covers an instruction that takes every pinned market: a market not at its place, or something else than this program's address where none is.
  - **`ViewBbo`** joins the views in `docs/reference/venues.md`: its accounts as Phoenix's builder lists them, its data, its layout, and the rule of a reduction's limits. Replaced on 2026-12-05, below: the reference gives the perp asset map instead.
  - **Not shown on the host.** These wait for the fork once the program builds for SBF:
    - what Phoenix fills, and the slippage it costs;
    - the runtime's read-only program address in a place without a market.
    - the compute of three orders and their views. Measured on 2026-12-05, below.
- **2026-12-04, the decision's vectors (B2).** For the SDK's review: the SDK's reader of the decision must match every vector.
  - **`programs/ballast/vectors/decisions.json`:** 33 cases, each run through the program's own `Autopilot::begin` on the host.
    - In: the obligation and its debt reserve as klend's refresh leaves them in the slot (`null` for an obligation klend closed), Phoenix's withdraw queue, Hawkeye's return data in the order the program reads it, the pinned markets, the settings in force and the moment.
    - Out: `DecisionHealth`, the positions, the queued withdrawals and `decide()`'s action; or the name of the error the program returns.
    - Account data is its length and its runs of 8-byte words that are not all zero.
  - **The cases:**
    - the lending health's unit and rounding: a price off the dollar, a borrow factor, an elevation group;
    - each limit on the room to borrow: the borrow limit, free liquidity net of the withdrawal queue, utilization, the limit outside elevation groups, the debt withdrawal cap within and after its interval, the origination fee;
    - lending that reads as no position: prices liquidation could not use, a closed obligation, a price of zero;
    - the refusals: an obligation or reserve not fresh, a weight of $256 a token, a margin of another version, a position outside the pinned markets;
    - the queue: the trader's request behind another's, another's alone, one paid;
    - positions in three markets and in two, and none;
    - each action of the rule.
  - **`docs/reference/venues.md`** gains Kamino's section and "A decision's read":
    - the fields the decision reads, at `klend-interface`'s offsets, each with the program's doc;
    - the price checks;
    - the arithmetic, function by function;
    - the order of the read, and the vectors' format.
  - **Off-chain**, as B2 said, the data comes from simulations: of klend's refresh instructions, which return the accounts as the refresh leaves them, and of Hawkeye's views.
  - **Links between the references** are now checked: each must name a page the generator writes and a heading of it.
- **2026-12-05, Lighthouse beside `finish_withdrawal` (decided).** B1 left open whether Lighthouse's assertions may run beside `finish_withdrawal`, since that would trust Lighthouse's upgrade authority. They are allowed there, now that the authority is checked. The remedies keep refusing them.
  - **The program** is `L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95`, read in two independent sources that agree:
    1. the chain: transaction `hBhELSupZVkAa9xS1kJ8hwk7RLwEGJr1N3Eyq8AZVA9PoYaGhDUntW1mksJrwvJdzK74VfqJKR4667KKhgSgdc1` (slot 476,706,611), as `https://api.mainnet-beta.solana.com` returns it in base64, calls it for a clock assertion: static key 9 of its message;
    2. Lighthouse's public source repository, `github.com/Jac0xb/lighthouse`: the program's `declare_id!` and its IDL, at the merge that released 2.0.0 (`90ac9750d362a2eabb983a6b238c5bf287640d18`, 2024-10-07).

    The deployed program's security.txt names the same repository, and so does a verification record under OtterSec's verify program, which gives no commit.
  - **Who can upgrade it: nobody.** Read on mainnet on 2026-12-05, about 06:52 UTC, finalized:
    - the program account, at slot 477,682,569: the upgradeable loader's, executable, its program data at `CJ5WEjifs4d77pEA9DpewppByFjHcAkNv3YYSuSoDk7c`;
    - the program data's header, at slot 477,682,570: deployed at slot 294,179,293 (2024-10-07, 05:28 UTC), upgrade authority none. The 32 bytes after the empty option still hold the last authority, which the loader no longer reads.

    Every transaction that names the program data, from its creation:
    1. slot 294,179,293: the deployment, by a plain key, `W1ckNjLqZ2UoijogQj9rMCacdFtn6KJm3Caxs1oPgdx`, its first authority;
    2. slot 294,180,434, at 05:36 UTC the same day: the authority moved to `6KKmhi4EiCqSxcVGVcM6ag9qiceNq8qCy3w6eP4WQUjG`, vault 0 of the Squads v4 multisig `DgM4MNDhhe2aZ419YoCrfdPnvThwgRPk6r49qSvZCtNt`, an address only that program signs for;
    3. slot 302,855,061 (2024-11-22, 03:21 UTC): the multisig set the authority to none (transaction `5RYNNNRSTecEjf7xUSevbfVC7cmV32xdH4wZsxxFsvCTnE1ryTRqJ44hWh9Tfj9hZD7NfVrRCvj73StqxhV2UbXq`);
    4. since: only Lighthouse's own instructions, which read it. No instruction of the loader.

    With no authority, the loader refuses an upgrade, a new authority and a close (`Immutable`). The code deployed at slot 294,179,293 runs for good.
  - **What its instructions do**, read in its source at that merge (the program's crate is the same on `main` today). Eighteen instructions, each named by its first byte, 0 to 17:
    - `MemoryWrite` copies part of an account into a memory account of Lighthouse's, at an address derived from the payer, an index and a bump. It creates or grows that account through the System program, paid by the payer, who signs, and refuses to run under another program. `MemoryClose` closes it and returns its lamports to the payer;
    - the other sixteen only read, and fail the transaction when an account is not as asserted: an account's data or info, its change since memory (`AssertAccountDelta`), a mint, a token account, a stake account, an upgradeable program, the clock, a Merkle tree, Bubblegum's tree config;
    - the programs it calls, each at its fixed address: the System program, for its memory; SPL Account Compression, to verify a leaf; Noop, to log. It passes the last two nothing writable or signing, so whatever their code, the runtime lets them change nothing through it.

    It moves no venue and no token: what makes the guard refuse a program (T-29 to T-31, T-38) does not hold for it.
  - **Allowed: every instruction of Lighthouse's, whatever its data, beside `finish_withdrawal` alone.**
    - Every one, not a list: the risk was the upgrade authority, not today's code, and a wallet may write an account to memory before and assert a change against it after. The guard reads only the program's address; data Lighthouse does not know fails in Lighthouse.
    - Beside `finish_withdrawal` alone: it is the step an owner may need to take from a wallet, since the record holds back the owner's next `withdraw_margin`. Keepers send the remedies and add nothing to them, and a remedy moves a venue on the rule's word: its list stays as it was (`ForeignInstruction`). A transaction with a finish and a remedy fails on the remedy.
    - By its exact address: a program at an address one bit or one character away is foreign.
    - `CalledByProgram` is unchanged: Lighthouse may not call `finish_withdrawal` or a remedy.
    - In the code: `guard::allowed` and `guard::require_allowed` take the instruction running, and `LIGHTHOUSE_ID` is public. Wire formats, accounts, errors and vectors are unchanged.
  - **What trusting its upgrade authority means now:** trusting that there is none. What is still trusted:
    - the deployed code. This decision read the source, not the binary: no one here rebuilt the release and compared it, and the verification record names no commit. The deployed ELF, without its trailing zeros, is 424,233 bytes of SHA-256 `b70084e0d1de4a551c2bf9740a9b5012600edb98b56fd84065f0e8f47762529a`, for a rebuild to match;
    - the runtime, as for every program: the loader's rule above, and that a program gets no signature and no writable account the transaction did not give it.

    The keepers watch Lighthouse's program as a venue's (`apps/keeper/src/watch.ts`): a new deployment or authority, which nobody can make today, raises `programChanged`, and Prometheus `VenueProgramChanged` or `VenueUpgradeAuthorityChanged`. The keeper's README then asks for an upgrade that takes Lighthouse off the guard's list, unless the code is still the one reviewed and nobody can change it.
  - **Tests.** In `guard.rs`: `lighthouse_is_the_program_on_mainnet`, the constant against the bytes of the transaction above; `lighthouse_passes_beside_finish_withdrawal`; `lighthouse_is_foreign_beside_a_remedy`; `a_program_like_lighthouse_is_foreign`; `a_finish_called_by_lighthouse_is_refused`. On a whole account: `a_finish_runs_beside_lighthouses_assertions`, `a_remedy_refuses_lighthouses_assertions`, `a_reduction_refuses_lighthouses_assertions`. In the sequences (ADR 0011), no remedy runs after Lighthouse's instruction. A mutant lets Lighthouse beside every remedy (`guard-lighthouse-beside-remedies`). Threat model: T-86.
  - **Revisit when** the keepers tell of a change to Lighthouse's program; a rebuild of its release differs from the deployed binary; wallets add another program's instructions, or move to another program of Lighthouse's.
- **2026-12-05, the index price from Phoenix's perp asset map.** The fork ran `reduce_trading` on the SBF build: `ViewBbo` cost 297,000 to 311,000 compute units a market, two markets took 1,180,000 of the transaction's 1,400,000, and three ran out. A reduction must cut every hedge in one transaction (the order above), so the program now reads what `ViewBbo` reads and forms the index itself.
  - **Where the prices are.** Phoenix's perp asset map keeps, in each market's entry, the last price each of its five oracles wrote, with the slot it wrote it in; each oracle's divergence score; the oracles' stale threshold; and how many fresh prices Phoenix needs, its quorum. Only Eternal writes the account, and only its oracle authority's updates write the prices: no trade moves them. The offsets are `phoenix-rise-accounts` 0.15.0's, and `docs/reference/venues.md` gives them (`venues::phoenix::asset_map`).
  - **Hawkeye's rule, measured on the fork.** `ViewBbo`'s index is the median of the prices that count: not zero, from an oracle whose divergence score is zero, and at most the stale threshold old, a price stamped after the clock's slot counting as fresh. Of an even number, it is the mean of the middle two, rounded down. Where fewer than the quorum count, the view takes the median of every price written, stale ones included.
  - **The program's rule** (`reduce::index_price`) is Hawkeye's, with two differences, both stricter:
    - a price counts only if it is at most `INDEX_PRICE_MAX_AGE_SLOTS` (50) slots old, even if Phoenix raises its threshold above it;
    - fewer prices than the quorum, or none, is no index (`IndexPriceUnavailable`), where Hawkeye falls back to stale prices.
  - **What the program checks before it reads:**
    1. the map is at Phoenix's address (`Markets`, as before) and Eternal owns it (`WrongExchangeAccount`);
    2. its size is 1,622,064 bytes, it starts with its discriminant, and it has no more entries in use than room for them (`WrongExchangeAccount`);
    3. each market's entry is one in use, not a tombstone, a perp market's, with the order book and asset id the configuration pins. No such entry is no index (`IndexPriceUnavailable`).

    The scan reads 32 bytes of each entry before it: 116 entries on the snapshot of 2026-12-03. The data is borrowed to compute every limit and let go before the first order, which writes the map.
  - **Measured.** Three markets now take 757,192 compute units on the fork, the decision's views and the orders included. Every order's limit was Hawkeye's index worsened by the slippage.
  - **No contract change.** The accounts, data, errors and events are as before: the reduction already took the map, writable, among Phoenix's accounts. Only two errors' descriptions changed, `WrongExchangeAccount` and `IndexPriceUnavailable`, in `docs/reference/errors.md`, `vectors/errors.json` and the SDK's generated errors. `docs/reference/venues.md` gives the map's layout in place of `ViewBbo`'s. For the SDK: to predict a reduction's limits, the SDK forms the index from the map as the program does. `ViewBbo` gives the same index wherever the program accepts one, but still answers where it refuses.
  - **Residual: the map has no version** (T-40). `ViewBbo`'s return data carried a magic number and a version, and Hawkeye follows Phoenix's layout; the map carries neither. A Phoenix upgrade could move fields:
    - fields that find the market (its order book, asset id, variant, tombstone): no entry is found, and every reduction refuses. That fails closed. It stops reductions, not the owner's exit (INV-8);
    - only the price fields: the program reads wrong numbers, and an order's limit is wrong. The post-checks still hold: no position grows, and the venue must be healthier. A reduction loses what the book fills within the wrong limit, on the fraction the rule gives.

    The nightly fork run, on a fresh snapshot, compares the program's index with `ViewBbo` on every pinned market, and the keepers report a new deployment of Phoenix's programs (`VenueProgramChanged`): a layout change is caught within a day, once the nightly run's failure and the keepers' tickets are routed to someone, which neither was yet. Following it takes an upgrade of this program, with the authority and delay of ADR 0014. Accepted: the alternative is a reduction that cannot cut three hedges at all.
  - **Tests.**
    - `venues/phoenix/asset_map.rs`: `the_layout_is_phoenixs`, every offset against `phoenix-rise-accounts`; `an_entry_reads_as_phoenix_reads_it`.
    - `venues/phoenix/reduce.rs`: `the_index_is_a_median_of_the_prices_that_count`, `a_price_counts_up_to_the_threshold`, `too_few_prices_for_phoenixs_quorum_are_refused`.
    - On a whole account, `tests/reduce_trading.rs`: `every_limit_comes_from_a_fresh_index_price`, `the_index_prices_come_from_phoenixs_map_alone`.
    - On the fork, `fork/tests/program_index.rs`: `the_index_is_hawkeyes_on_every_pinned_market`; `the_index_counts_the_prices_hawkeye_counts`, which writes oracles into the map and asks both; `the_program_refuses_where_hawkeye_falls_back_to_stale_prices`.
    - The SBF build, `fork/tests/deployed/autopilot.rs`: `a_rally_at_the_borrow_cap_reduces_the_hedge`.

    Threat model: T-27, T-37, T-38, T-40.
  - **Revisit when** Phoenix publishes a version of the map, or a view of the index that costs less; the nightly fork finds the program's index and `ViewBbo`'s apart.
- **2026-12-05, the remedies on the SBF build.** `fork/tests/deployed/autopilot.rs` runs each remedy through the program's SBF build, deployed beside the venues' mainnet binaries, as a keeper calls it: signed by the keeper alone, with the accounts the account's configuration names. An owner sets the account up through the owner's instructions: 10,000 JLP on Kamino, USDC borrowed against it, part of it as margin on Phoenix, shorts on Phoenix's markets. Then the fork moves prices: Kamino's JLP price, and Phoenix's price states, the oracles' prices among them. Each remedy's test checks the event against the rule run on the health the event records (`decide()`), and what moved on both venues. With the settings the backtest chose:

  | Test | Move | Remedy | Compute units | Result |
  |---|---|---|---|---|
  | `a_rally_tops_up_the_hedge_with_a_borrow` | SOL up 10% | `top_up_trading` | 360,611 | Phoenix 454% → 900% of maintenance margin; Kamino lent the $980 Phoenix took, and none of the owner's own moved |
  | `a_rally_at_the_borrow_cap_reduces_the_hedge` | every market up 15%, the debt near the borrow cap | `reduce_trading`, three markets | 757,192 | three buys, each closing at most the fraction (76.25%); 234% → 3,248% |
  | `a_crash_repays_kamino_from_the_hedges_profit` | JLP and SOL down 30% | `repay_lending`, paid at once | 375,903 | Kamino 82.0% → 64.5% of the liquidation debt, $3,738 repaid |
  | `excess_margin_repays_kamino` | none: margin at 2,499% | `return_excess`, paid at once | 370,371 | Phoenix back to 900%, $3,197 repaid |
  | `a_queued_return_is_finished_once_phoenix_pays` | Phoenix's withdrawal budget spent | `return_excess`, queued; then `finish_withdrawal` | 255,008; 138,493 | the request recorded; the payout unwrapped and repaid, the record cleared |

  - **Shown, of what waited for the fork:**
    - the amounts borrowed and deposited, and the lending envelope after a real borrow (`top_up_trading`);
    - a withdrawal Phoenix pays at once, and one it queues, and the trading envelope after each;
    - the unwrap and the repayment, in a repayment and in `finish_withdrawal`;
    - what Phoenix fills: no more than the fraction of each position, by orders limited at Hawkeye's index worsened by the slippage;
    - the compute of three orders and the decision's views;
    - the composition guard on the real instructions sysvar: a remedy beside an owner's instruction is refused (`ForeignInstruction`, `a_remedy_refuses_a_transaction_with_anything_a_keeper_does_not_need`).
  - **The refusals on the way, on real state:** every remedy inside both bands (`NotTriggered`); the remedy the rule did not choose (`OtherRemedy`); `finish_withdrawal` before the crank paid (`WithdrawalNotPaid`) and after the record cleared (`NoPendingWithdrawal`).
  - **A queued request counts as paid.** Right after the queued `return_excess`, the rule sees the margin in the band, and another return is `NotTriggered`, not `WithdrawalPending`. Once the owner deposits enough to lift it above the band, the next return is `WithdrawalPending`. Both hold the rule's order above: the action first, then the pending record.
  - **Not shown yet:**
    - `UnexpectedBalance`;
    - `NotHealthier` after a real repayment;
    - the runtime's read-only program address in a place without a market.
- **2026-12-05, every instruction's cost.** `fork/tests/deployed/budget.rs` `every_instruction_runs_within_its_budget` runs the fork tests of the owner's instructions and of the remedies, and measures each instruction as its sender sends it: a remedy as a keeper does, with the keepers' lookup table (ADR 0012, Refinements, "the sizes on the SBF build"). It holds each to a ceiling about a third above what it used and its transaction to a packet, and writes `docs/reference/compute.md`. On the snapshot of 2026-12-03:
  - `top_up_trading`, `repay_lending` and `return_excess`: 360,677 to 376,610 compute units; 520 bytes, and 1,354 without the table, too large for a packet;
  - `reduce_trading` on three markets: 757,314 compute units; 413 bytes;
  - `finish_withdrawal`: 142,958 compute units, in the keeper's largest transaction, which also creates both token accounts and runs the crank: 206,008 for the whole, 617 bytes, 1,420 without the table.

  So the size with a lookup table, the last of "Not shown yet" above, is shown; the rest of that list stays open. The withdraw queue's walk is measured on the snapshot's queue and the account's own request. A walk of 2,048 entries under stress ("Reading the queue") is not.
- **2026-12-05, a trader Phoenix stopped (T-41).** `fork/tests/deployed/capabilities.rs` runs every instruction that reaches Phoenix, the owner's and the remedies, on a trader Phoenix froze and on one it made reduce-only, through the SBF build. What the rule cannot know (above) now has a measured cost:
  - **Reduce-only:** every instruction lands as for an active trader, except an order that adds risk, which Phoenix refuses (`OrderReduceOnlyViolation`, 24580).
  - **Frozen, refused:** Phoenix refuses margin in and out (`TraderCapabilityDenied`, 16385), whether the owner or a remedy moves it, and orders that add risk. Each refusal fails the whole transaction with Phoenix's error, with no event and nothing moved: a refused top-up undoes Kamino's borrow with it.
  - **Frozen, still running:** reductions, cancellations and `reduce_trading` run.
  - **The rule:** in a rally it still chooses the top-up, and `reduce_trading` answers `OtherRemedy`. So until the trading adapter reads Phoenix's capabilities, a frozen trader in a rally is protected by nothing but the keeper's alert and the owner's own reduction.
  - **A request queued before the freeze:** Phoenix's crank checks the trader's capabilities when it pays, and drops the request (`CapabilityRevoked`) with no fee. The margin stays on Phoenix, whole.
  - **`finish_withdrawal` after the drop:** it misses the payout and records the miss (`WithdrawalUnpaid`). It refuses to clear the record inside the window (`PayoutNotFound`), and no remedy withdraws meanwhile (`WithdrawalPending`). After the window it clears the record without repaying, and the rule chooses the return again, which Phoenix refuses while the freeze lasts.
  - **What a freeze costs:** a dropped request costs lending protection the window, as designed ("A withdrawal that queues", above). The freeze then costs every remedy that moves margin.

  This is the first fork run of the missed payout's path, which the host tests covered. Of "Not shown yet" above, the frozen trader is shown, and C8 for Phoenix's capability refusals; a stale price and paused deposits are not.
- **2026-12-05, stale prices and a halted exchange (C8, T-36, T-37).** `fork/tests/deployed/outages.rs` runs the owner's operations and the remedies through the SBF build with one venue unable to answer as usual: Kamino's prices an hour old, Phoenix's mark prices 51 slots old, and Phoenix's exchange halted, in maintenance or waiting to acknowledge a cluster restart (`Fork::restart_cluster`).
  - **Kamino's prices stale:** klend refuses a borrow and a withdrawal of collateral (`ReserveStale`, 6009) and takes deposits and repayments. "Health for a decision" works as designed: the obligation's prices fail the checks liquidation needs, lending reads as no position, and in a rally the rule reduces the hedge in place of the top-up it chooses on fresh prices. The `Protected` event shows the lending health it read as zeros.
  - **Phoenix's mark stale:** every remedy reads the trader's health through Hawkeye's margin view, which refuses prices older than 50 slots (`OracleMarkPriceUnavailable`, 12289): no remedy acts, and nothing moves. Once the prices are fresh, the reduction lands. Phoenix liquidates on the same 50-slot rule (`fork/tests/phoenix_trading.rs` `a_liquidation_needs_a_mark_price_at_most_50_slots_old`), so the window in which the autopilot cannot read the trader is one in which no one can liquidate it either. The owner may still deposit, reduce and cancel. An order that adds risk fails: Phoenix takes it under penalties for a soft-stale oracle, and the program's envelope check after it refuses the view.
  - **Phoenix's exchange halted:** Phoenix refuses everything but cancellations (`ExchangeStateDisallowsAction`, 8193), every remedy among them, whole, Kamino's side undone. Its views still answer, so the rule still chooses; the same remedy lands once the exchange resumes. Kamino works as usual. The crank keeps running, but drops each queued request (`ExchangeInactive`) with no fee, as it drops a frozen trader's: a return queued before the halt is missed by `finish_withdrawal`, whose record clears after the window, as for a freeze (above). A halt is the only way the fork found for Phoenix to pause deposits for everyone: `phoenix-rise-accounts` 0.15 shows no flag that pauses deposits alone.

  Of "Not shown yet" above, stale prices and paused deposits are shown. No refusal here needs a change to the program: each fails whole, and the keeper retries on its schedule (ADR 0012). The keeper's alert on repeated refusals is what answers a long halt.
- **2026-12-05, remedies batched, a dry reserve, a late payout, the fills' price (T-28, T-44, T-42, T-27).** On the SBF build:
  - **Two remedies in one transaction** (`fork/tests/deployed/batched.rs`): for one account, a top-up followed by any remedy fails whole, the second `NotTriggered` and the top-up undone with it; for two accounts, two top-ups land in one transaction, each on its own reading and money (741,037 compute units, 758 bytes). "Two remedies in one transaction are two decisions" (above) holds in a real transaction.
  - **A dry USDC reserve** (`outages.rs` `a_dry_usdc_reserve_turns_a_top_up_into_a_reduction`): another borrower takes the vault's free liquidity, and the rally the rule tops up while the reserve can lend is reduced instead. The capacity's free liquidity is what turns it: without it, the rule chose a top-up klend refused (6008).
  - **A late payout** (`fork/tests/deployed/withdrawals.rs`): Phoenix's crank checks the trader's margin again before it pays, and pays the request whole or drops it whole (`InsufficientMargin`), never part. A payout the margin still allows is finished as any other, and the rule answers the move on its next reading; a dropped one is noted (`WithdrawalUnpaid`), and the record keeps a new return waiting until the window passes, after which the rule returns what the margin now allows. Nothing here needs a change to the program.
  - **The fills' price** (`fork/tests/deployed/fills.rs`): a reduction after a 15% rally bought SOL 8 bps over the mark, the taker fee included, under a limit 49 bps over the index. A postcondition on the realized price stays unbuilt (T-27): the limit bounds it.
- **2026-12-06, klend's flags and a dust debt (T-43).** Two changes, in the program's upgrade of 2026-12-06 (`5b263e9`; `docs/ops/mainnet-launch.md`):
  - **No room to borrow while klend would refuse a borrow for a flag.** The decision now reads the lending market, which the refresh group already carried, beside the obligation and the debt reserve. The allowed debt is cut to the debt, as for missing price checks (step 4 of "Health for a decision"), when the market has disabled borrowing, the reserve is obsolete, in emergency mode or past its debt's maturity, or the obligation has borrowing disabled outside an elevation group, is marked for deleveraging or uses an obsolete reserve. The rule then reduces the hedge instead of choosing a top-up klend refuses. Of "What the rule still cannot know", borrowing disabled on the market and a debt past its maturity are now read. The SDK reads the same flags (`packages/sdk/src/decision.ts`). Tests: `venues/kamino/decision.rs` `klend_flags_that_stop_its_lending_leave_no_room`, and each flag's reader in `market.rs`, `reserve.rs` and `obligation.rs`.
  - **A repayment never leaves dust.** klend refuses a partial repayment that leaves a debt worth more than nothing but less than the market's smallest net value. A remedy's repayment repays the whole debt (`u64::MAX`) when what it would leave is below that value and the balance covers the debt, and otherwise leaves that value (`venues/kamino/protect.rs` `a_dust_debt_is_repaid_whole_where_the_balance_covers_it`, `a_dust_debt_the_balance_does_not_cover_keeps_the_floor`; on the fork, `fork/tests/deployed/withdrawals.rs`).
