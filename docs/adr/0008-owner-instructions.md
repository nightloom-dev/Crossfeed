# 0008. Owner instructions: where tokens go, which accounts, what is checked

- Status: accepted
- Date: 2026-12-04

## Context

The program needs the owner's instructions: open each venue, move money between the owner's wallet, the account and the venues, borrow and repay, trade, and close everything. The SDK is written in parallel with the program, so each instruction's interface is fixed here before it is implemented. The vectors and references generated from the code stay the final word; this record is what they are generated toward.

What constrains the design:

- **Withdrawals reach only the owner** (invariant 2; the invariants are numbered as in `docs/security/audit-package.md`, "Invariants"). The fewer instructions send value out of the account, the fewer places can break that.
- **Accounts are the tight limit**, not compute (ADR 0006). An operation on Kamino needs 28 accounts with the refreshes; one on Phoenix up to 30 with the health views.
- **Venues are pinned once**, by the owner's signature (invariant 6, ADR 0006).
- **klend** runs an operation only on reserves and an obligation refreshed in the same slot, and marks them stale after it. A withdrawal that leaves no position closes the obligation and sends its rent to its owner, the Ballast account. The obligation can be created again at the same address, and the farm accounts survive (`fork/tests/program_kamino.rs` `an_obligation_closed_by_its_last_withdrawal_opens_again`). Anyone may create an obligation's account in a reserve's new farm.
- **Phoenix** registers a trader account for any authority without its signature. Activation needs Phoenix's onboarder to co-sign (`docs/research/phoenix.md`, 2.2). A withdrawal is paid at once or queued for a permissionless crank, and the payout is Phoenix's wrapped USDC (3.3).
- **The decision rule's bands are the owner's risk envelope.** Loosening them waits for the settings delay (invariant 7).

## Decision

### Where tokens are

Tokens are in one of three places: the owner's wallet, the account's own token accounts (idle), or a venue.

- **Wallet → account.** A plain SPL Token transfer, signed by the owner. No Ballast instruction is involved: tokens anyone sends to the account's token accounts become the account's.
- **Account ↔ venue.** The owner instructions below. Their tokens move only between a venue and the account's token accounts.
- **Account → wallet.** `withdraw_tokens` and `withdraw_lamports`, and the rent that `close_token_account` returns. They are the only instructions that send value out of the account, and the only destination is the owner (invariant 2).

**The account's token accounts are created by the client**, as associated token accounts of the Ballast account (idempotent). Instructions accept any SPL Token account owned by the Ballast account with the expected mint. Only SPL Token is supported, not Token-2022.

### Instructions

Operations are named by role: `borrow` is the lending venue's borrow, whatever venue the slot holds. Each handler dispatches on the slot's kind (ADR 0006). Today each role has one venue, so each instruction has one account list. A second venue of a role will add a list per kind.

Opening differs by venue in what it creates and what it pins, so there is one opening instruction per venue.

**Account lists.** Every list is:
1. `owner` (signer);
2. `account` (writable);
3. the venue's groups, in the adapter's documented order;
4. `event_authority` and `program` (ADR 0005).

Where something is created, the owner pays the rent and is writable. Where something is closed, the rent goes to the owner.

**Group sizes:**
- Kamino (`venues/kamino/accounts.rs`): `Programs` 4, `Refresh` 12, `Collateral` 8, `Debt` 7, `Open` 12.
- Phoenix (`venues/phoenix/accounts.rs`): `Ember` 8, `Deposit` 9, `Withdraw` 11, `Market` 9, `Views` 7.

**Arguments** follow the tag byte, packed little-endian, as in the existing instructions. Amounts are in the base units of the token named. `u64::MAX` means "all" where the row says so.

| Tag | Instruction | Arguments | Venue accounts | Checked after |
|---|---|---|---|---|
| `0x01` | `open_kamino` | — | `Programs`, `Open` | — |
| `0x02` | `open_phoenix` | — | trader account; then for each of three markets, its order book and splines | — |
| `0x20` | `deposit_collateral` | `amount: u64`, collateral token (JLP) | `Programs`, `Refresh`, `Collateral` | — |
| `0x21` | `withdraw_collateral` | `amount: u64`, in the reserve's collateral units; `u64::MAX` all | `Programs`, `Refresh`, `Collateral` | lending envelope |
| `0x22` | `borrow` | `amount: u64`, USDC | `Programs`, `Refresh`, `Debt` | lending envelope |
| `0x23` | `repay` | `amount: u64`, USDC; `u64::MAX` all | `Programs`, `Refresh`, `Debt` | — |
| `0x28` | `deposit_margin` | `amount: u64`, USDC | `Ember`, `Deposit` | — |
| `0x29` | `withdraw_margin` | `amount: u64`, USDC | `Withdraw`, `Ember`, `Views` | trading envelope |
| `0x2A` | `claim_margin` | — | `Ember` | — |
| `0x2B` | `place_order` | `side: u8` (0 buy, 1 sell), `base_lots: u64`, `price_limit: u64` in ticks | `Market`, `Views` | trading envelope |
| `0x2C` | `reduce_position` | as `place_order` | `Market` | — |
| `0x2D` | `cancel_orders` | — | `Market` | — |
| `0x30` | `withdraw_tokens` | `amount: u64`; `u64::MAX` all | source (the account's), destination (the owner's), SPL Token | — |
| `0x31` | `close_token_account` | — | token account (the account's, empty), SPL Token | — |
| `0x32` | `withdraw_lamports` | — | — | — |

What each instruction does beyond its row:

- **`open_kamino`.**
  - If the lending slot is empty, it creates the account's user metadata, its obligation in the JLP market and the obligation's accounts in both reserves' farms, then pins the Kamino configuration.
  - If the slot holds Kamino and klend has closed the obligation (a withdrawal of everything), it creates the obligation again at the pinned address and nothing else. The market, the reserves and the obligation it is given must be the pinned ones (`WrongLendingMarket`, `WrongReserve`, `WrongObligation`).
  - Otherwise: `VenueAlreadyOpen`.
- **`open_phoenix`.**
  - Ballast does not register the trader account. Phoenix registers and activates it, with its onboarder's co-signature, in its own instructions.
  - `open_phoenix` pins a trader account that exists and passes these checks: owned by Phoenix, with the trader discriminant and this account as authority, PDA index 0, subaccount 0, and room for at least as many positions as there are markets pinned. Anyone may register an account for this authority, so one registered by someone else is accepted if it passes the checks.
  - It pins 1 to 3 markets. Each market's order book must be Phoenix's and must carry an order-book discriminant. Its splines must be Phoenix's address of `["spline", order book]`; otherwise `NotAMarket`. Its asset id is read from the order book, never taken from the client. A market or an asset given twice: `InvalidMarkets`.
  - An unused market slot is passed as this program's address, for both of its accounts. Markets fill the slots from the first: no market, or a market after an unused slot, is `InvalidMarkets`. A slot with only one of its accounts at this program's address is read as a market.
  - A trader account with room for fewer positions than the markets pinned: `TooFewPositions`. Another authority, PDA index or subaccount: `NotTheTrader`.
- **Kamino operations.**
  - Before the operation they refresh both reserves and the obligation, so the client sends no refresh of its own.
  - `withdraw_collateral` and `borrow` read the health for the envelope, so after the operation they refresh the reserve operated on and the obligation again. `deposit_collateral` and `repay` read nothing after it and refresh nothing.
  - What moved is measured: the balance of the account's token account before and after klend's instruction. A fee, rounding, or an amount of "all" is what klend did, not what the instruction asked.
  - After a withdrawal closes the obligation, operations fail (`ObligationClosed`) until `open_kamino` creates it again.
- **`withdraw_margin`.**
  - When Phoenix pays at once, the instruction unwraps the payout into the account's USDC.
  - When the request is queued, nothing more happens until a permissionless `ConsumeWithdrawQueue` pays it; the client sends that to Phoenix directly. `claim_margin` then unwraps what the account holds of Phoenix's wrapped USDC.
  - A new request replaces a pending one (Phoenix's rule).
- **`place_order` and `reduce_position`.**
  - Both send immediate-or-cancel orders with a price limit and no minimum fill: the worst price for a buy, the lowest for a sell.
  - `reduce_position` is reduce-only, so Phoenix refuses it if it would add to a position.
  - Resting limit orders are a later instruction, added when a strategy needs them.

### What is checked after an action that can add risk

The owner's own actions stay inside the envelope the settings describe, in every mode:

- **Lending envelope.** After `withdraw_collateral` and `borrow`, the debt is at most the borrow cap times the collateral, and debt over liquidation debt is not above the trigger. Both are read from the obligation after the refresh, which must be in the current slot (`ObligationStale`).
  - With debt, the obligation is read only if its prices passed every check klend makes (`PriceChecksMissing`), as klend itself requires to borrow or to withdraw with debt.
  - Without debt, the envelope holds at any price, so no check is required: an oracle outage does not lock the collateral in.
  - An obligation that klend closed holds nothing at risk, so it passes.
- **Trading envelope.** After `withdraw_margin` and `place_order`, equity over maintenance margin is not below the band's minimum, as Hawkeye reports it. A queued withdrawal counts as already paid, because Phoenix keeps the collateral until the payout.

Actions that only take risk away check nothing after: deposits, repayments, claims, reductions and cancellations. An owner who wants a wider envelope changes the settings; loosening them waits for the delay.

### Events

Each instruction emits one event as its last step (ADR 0005):
- `VenueOpened`: the venue, and whether this was a reopening (0 or 1; a reader refuses another value, and keeps a venue it does not know as a number).
- `FundsMoved`: the operation, the mint, the amount moved as the account's token account measured it, the withdrawal's outcome (paid or queued), and the health the instruction read for its check, if it read one. Deposits and repayments read none, and neither does a withdrawal after which klend closed the obligation.
- `OrderSent`: placed, reduced or cancelled; the market's asset; the side, size and price limit.

Owner events carry no health from before the action. The indexer has the account's state at the previous event, and reading health only for the event would cost a refresh or a Hawkeye view per action. This departs from the first design, in which every event carried the health before and after (ADR 0005's `Action`). Autopilot events carry both, because the autopilot reads both to decide.

The names and layouts are final once their vectors exist.

### What is not an instruction

- **`transfer_margin`.** It is `borrow` then `deposit_margin`, or `withdraw_margin` then `repay`, in one transaction. Each step is checked on its own.
- **Close all** (ADR 0013). It is a sequence: `cancel_orders` and `reduce_position` per market; `withdraw_margin`; the crank and `claim_margin` if the withdrawal queued; `repay(u64::MAX)`; `withdraw_collateral(u64::MAX)`; `withdraw_tokens` per mint; `close_token_account`; `withdraw_lamports`. Each step leaves the account safe and can be repeated.
- **Phoenix's `ConsumeWithdrawQueue`, and klend's `init_obligation_farms_for_reserve` after a farm change.** Both are permissionless in their programs, so the client sends them directly.
- **Closing the Phoenix trader account or the Ballast account.** Later, when a flow needs it.

The autopilot's instructions get their own record (ADR 0009).

## Alternatives

| Option | For | Against | Verdict |
|---|---|---|---|
| **The wallet leg inside each venue instruction** (deposit from the owner's token account, withdraw to it) | One instruction per user action | Every venue instruction then sends tokens out, so invariant 2 is checked in eight places instead of two; more accounts in the heaviest instructions | Rejected |
| **A Ballast instruction for wallet → account** | An event for the deposit | The owner's own transfer adds no risk and needs no check; the indexer sees the balance | Rejected |
| **`transfer_margin` as an instruction** | One call for a common flow | Duplicates two checked instructions, with more accounts than either | Rejected |
| **Ballast registers the trader account by CPI** | Opening without Phoenix's instructions | Activation needs Phoenix's onboarder anyway, so the client calls Phoenix regardless; one more CPI path to keep working | Rejected |
| **No Ballast envelope: the venue's own limits only** | The owner can do anything the venue allows | Contradicts the product's rule that a withdrawal keeps both venues above their thresholds; leaves the autopilot no room to act | Rejected |
| **The envelope is "`decide()` returns nothing to do"** | One rule for everything | Also refuses an action that leaves excess margin (not a danger), and needs both venues read in every action | Rejected |
| **Asset ids sent by the client** and compared with the order book | Shorter check | A field the client can get wrong, for nothing: the order book has it | Rejected: read it |
| **A variable number of markets in `open_phoenix`** | No placeholder accounts | The instruction would have no fixed account list for the references and the SDK | Rejected: placeholders |

## Consequences

- **Easier:**
  - invariant 2 is two instructions to audit, plus the rent of closed accounts;
  - every instruction has a fixed account list, so the references and the SDK's builders stay generated from one source;
  - the SDK composes flows, and each step is safe on its own.
- **Harder:**
  - common flows are several instructions in one or more transactions, which must fit the compute and size budget (`docs/reference/compute.md`);
  - `withdraw_collateral` takes collateral units, so the client converts from the token amount at the reserve's rate;
  - the envelope refuses some actions a venue would allow, until the owner loosens the settings.
- **Open questions that touch these instructions** (`docs/security/threat-model.md`):
  - T-07, which markets are allowed. Kamino opens only on the JLP market already. On Phoenix, a market must be Phoenix's own, which only Phoenix creates; an allow-list would add one check to `open_phoenix`.
  - T-57: a band around the mark price for owner orders would add a check to `place_order` and a setting.
  - T-42: how the autopilot's pending withdrawal and the owner's `withdraw_margin` share Phoenix's single pending request. Settled by ADR 0009 ("A withdrawal that queues").
- **Revisit when:**
  - a second venue of a role is added;
  - a strategy needs resting orders;
  - Phoenix changes how accounts are registered;
  - the open questions above are settled.

## Refinements

Made while implementing, with the vectors that fix them:

- **2026-12-04, the Kamino operations.**
  - Only the operations that read health refresh again after the operation.
  - The price checks the lending envelope requires: every one with debt, none without (T-24, T-36).
  - The amount in `FundsMoved` is measured from the token account.
  - `withdraw_collateral`'s argument is `amount`, like the others', in the reserve's collateral units.
- **2026-12-04, the Phoenix operations.**
  - **One list per instruction.** The groups share accounts: Eternal's and the exchange's, the trader account, the account of Phoenix's wrapped USDC, SPL Token. An instruction lists each account once, at its first place, so `deposit_margin` takes 19 accounts, `withdraw_margin` 22, `claim_margin` 12, `place_order` 14, `reduce_position` and `cancel_orders` 13 each: fewer than the 30 the context counted.
  - **A queued withdrawal** counts in the trading envelope as the amount requested, in dollars rounded up, taken from equity and from what may be withdrawn. The queue's fee, which the crank takes when it pays, is not counted. `FundsMoved` records the amount requested with `queued` 1; a paid withdrawal records what reached the account's USDC.
  - **`withdraw_margin`'s amount is never "all".** Phoenix refuses more than the trader may withdraw now, and the program could not count `u64::MAX` queued in dollars (`ValueOutOfRange`). The client asks for what Hawkeye reports withdrawable.
  - **`claim_margin`** with none of Phoenix's wrapped USDC to unwrap: `ZeroAmount`.
  - **An order's arguments.** A side other than 0 or 1, or a price limit of 0: `InvalidInstructionData`. A size of 0: `ZeroAmount`. `OrderSent` names the side as `OrderSide` (0 for a cancellation) and carries the health read after an order that may add to a position; none after a reduction or a cancellation.
  - **Hawkeye's views are read exactly.** The return data must be Hawkeye's (`MissingReturnData`) and of the version the program reads (`UnsupportedReturnVersion`). The views must hold every position the margin counts (`UnpinnedPosition`): a position outside the pinned markets would leave its notional out of the health.
  - **`place_order` takes Hawkeye's health as it is.** A withdrawal an earlier instruction left queued, which Phoenix still counts as collateral, is not taken off (T-42).
  - The mint in `FundsMoved` is USDC's for every margin operation.
- **2026-12-05, a withdrawal Phoenix paid nothing for (B-1 of the security review, `docs/security/review.md`).** It counts as queued only when Phoenix's queue holds the trader's one request, for the amount asked: a second request replaces the first at Phoenix, so after a queued withdrawal there is exactly one. Otherwise `withdraw_margin` refuses it (`WithdrawalNotQueued`), as the remedies do, and nothing moves. `withdraw_margin` takes the withdraw queue it already listed, now read (`programs/ballast/tests/trading.rs` `a_withdrawal_phoenix_neither_paid_nor_queued_is_refused`).
- **2026-12-04, the token operations.**
  - **`withdraw_tokens` sends to any SPL Token account the owner owns**, of the source's mint, initialized and not frozen, not only to the owner's associated token account, which is the one the client uses. Whoever created such an account, only its owner moves its tokens. SPL Token clears the delegate when an account changes owner. A close authority left on the account closes it only once empty, and never closes wrapped SOL, whose close authority the owner change clears (`fork/tests/program_tokens.rs`).
  - **What `withdraw_tokens` moves.** `u64::MAX` sends all the source holds. What moved is measured from the source, as in the venue operations.
  - **`close_token_account` checks only that the token account is the account's.** SPL Token refuses one that holds tokens, and one whose close authority someone else set. Wrapped SOL closes with its balance, all of it to the owner (fork-tested). `FundsMoved` records the lamports that left the closed account.
  - **`withdraw_lamports`** keeps exactly the rent-exempt minimum of the account's size and sends the rest. With nothing above it: `ZeroAmount`.
  - **The owner is writable in `close_token_account` and `withdraw_lamports`**, which pay it, and read-only in `withdraw_tokens`, which pays the owner's token account.
  - **None of the three reads the mode, the settings or the venues**, so the end of close-all works in every mode and with venues open.
  - **The owner may close a token account a venue pays into.** The payment then waits until someone creates the account again: anyone may, at the account's associated address. A withdrawal waiting in Phoenix's queue is paid into the account's account of Phoenix's wrapped USDC, so the client does not offer to close that account while one waits.
