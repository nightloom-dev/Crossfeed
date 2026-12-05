# 0013. Close all from the command line: one step at a time, read from the chain

- Status: accepted (the reads it asks the SDK to take over are proposed to part B)
- Date: 2026-12-05

## Context

"Close all works without our server" is a guarantee of the product (`ballast.md` 7.1, 7; `ballast-tech.md` 5.9, invariant 8), and the CLI in the repository is its proof. Plan section 10 gives the CLI to part A; the web's close-all and the SDK's packing of steps are part B's. Facts that shape it:

- **Close all is a sequence, not an instruction** (ADR 0008, "What is not an instruction"): `cancel_orders` and `reduce_position` per market; `withdraw_margin`; the crank and `claim_margin` if the withdrawal queued; `repay(ALL)`; `withdraw_collateral(ALL)`; `withdraw_tokens` per mint; `close_token_account`; `withdraw_lamports`. Each step leaves the account safe and can be repeated. Owner instructions run in every mode, and the last three read neither the mode nor the venues.
- **The autopilot's withdrawal comes first** (ADR 0009, "The owner's exit"). While its record is set, the owner's `withdraw_margin` refuses (`WithdrawalPending`). Anyone may crank the request and run `finish_withdrawal`, which works after the obligation is closed. A missed payout clears after 150 slots. The guard admits only Compute Budget, the crank and `CreateIdempotent` beside it.
- **Phoenix, on the fork** (journal 2026-12-04, «Phoenix: адаптер на форке»; `docs/research/phoenix.md` 3.3):
  - a reduce-only order larger than the position closes it to zero and never flips it;
  - an order whose limit the book does not reach succeeds and fills nothing;
  - a reduce-only order on an empty market, or on the wrong side, fails (`OrderReduceOnlyIncreaseExposure`);
  - without positions, the collateral is all withdrawable;
  - a withdrawal beyond the withdrawable amount fails and does not queue;
  - an immediate withdrawal is free;
  - a queued one is paid by the crank once the budget covers the amount and the enqueueing fee, which the crank takes from the collateral;
  - a crank with nothing to pay succeeds.
- **Hawkeye's views are Phoenix's own account of a trader**: margin, each asset's position, a market's index price and its slot. The program reads them by CPI, and `docs/reference/venues.md` gives their accounts, data and return layouts. A simulation of the view returns the same bytes. The SDK reads positions from Phoenix's HTTP API instead (`readWallet`), and its view decoders live inside `readDecision`.
- **The SDK** builds every owner instruction and resolves both venues' accounts. It compiles and simulates a transaction, prices its priority fee and confirms it (ADR 0007, part B). Its crank lacks the wallet, the 10th of 12 accounts (journal 2026-12-05, «Keeper: для части B»).
- **No lookup table is ours to rely on.** A Kamino operation names 23 or 24 venue accounts, so a transaction without a table holds one of them and little else. The keeper's table is someone's deployment, not part of the guarantee. Without it, the crank and `finish_withdrawal` together take 1,272 bytes, more than the 1,232 a transaction holds (measured on the CLI's own transactions, 2026-12-05).

## Decision

### Shape

- **A TypeScript CLI, `scripts/close-all/` (`@ballast/close-all`)**, built into one file for Node 22 like the keeper, on `@ballast/sdk` and `@solana/kit`. It takes an RPC address the owner chooses (`--url`, or the public mainnet RPC). No Ballast service, no indexer and no Phoenix API.
- **Two commands.**
  - `plan` reads the account and prints what it holds, the steps done and left, and the next step with its simulation. It needs only the owner's address and sends nothing.
  - `run` takes the owner's keypair file and goes step by step. It asks before each transaction unless given `--yes`.

### What it reads, and how

Every round reads afresh, all from the chain:
- the Ballast account (`decodeBallastAccount`);
- the obligation and both reserves (`decodeKaminoObligation`, `decodeKaminoReserve`): collateral, debt grown by the interest since the reserve's last refresh (`kaminoOwed`);
- **Hawkeye's views, by simulating them**, with the owner as the fee payer:
  - `ViewMargin`: collateral, withdrawable, the count of markets in use;
  - `ViewMarginForAsset` per pinned market: the position in base lots, and whether it has a position or orders;
  - `ViewBbo` for a market to reduce: the index price and its slot.

  The bytes are checked as the program checks them: magic, version, length, flags, the asset asked for. Anything else stops the run, as a venue this CLI does not know.
- **Phoenix's withdraw queue**: its header for the fees and the count, then the trader's active request, walked from the head as the program walks it;
- **every SPL Token account the PDA owns** (`getTokenAccountsByOwner`), not only the associated ones, since the crank may pay into any of them;
- the owner's wallet: its SOL, and its USDC for a repayment it may top up.

### One step per transaction, the next chosen from what the chain shows

A planner, a pure function of the reading, names the next step in this order:
1. **The autopilot's withdrawal**, if recorded. Positions may close meanwhile; nothing else goes while the record is set.
   - While the request waits: the crank alone, paying into the account's associated account of wrapped USDC, sent only when its simulation pays the request there. The crank and `finish_withdrawal` do not fit in one transaction without a table (Context). The payout then waits, wrapped, until the next reading, where only the owner's `claim_margin` could take it first (review C-3). The CLI is the owner's and claims nothing while the record is set. Anyone's `finish_withdrawal` meanwhile does what the CLI's would.
   - Once a token account of the PDA's holds the payout: `finish_withdrawal` naming it, the associated one first. The token accounts it pays into, if the owner closed them, are created by a unit of their own, which goes with it where both fit and first and alone where they do not.
   - With no payout and no request: `finish_withdrawal` notes the miss, the CLI waits out the 150 slots, and `finish_withdrawal` clears the record.
2. **Positions**: per pinned market with a position, a reduce-only order for the whole position, on the side that closes it, as the autopilot's `reduce_trading` sends it. With orders and no position, `cancel_orders`, once per run: Phoenix's flag of orders may outlive a cancellation that landed. Markets go in one transaction where they fit. If Phoenix counts more markets in use than the pinned markets that have a position or orders, the run stops: the rest are in markets the account does not pin, which neither the CLI nor the program can close (`UnpinnedPosition`, as the program's trading health finds them).
3. **Margin**:
   - wrapped USDC in any of the account's token accounts: `claim_margin` from each;
   - the owner's own request, while it waits: the crank and `claim_margin` in one transaction, sent only when its simulation brings the USDC into the account;
   - a request of the owner's that the crank cannot pay, its amount and the enqueueing fee more than the collateral: Phoenix pays a request in full or drops it, so the CLI replaces it with one of the withdrawable amount less the fee. With no more than the fee left, the request stays, and the CLI says so;
   - collateral left: `withdraw_margin` of the withdrawable amount, if its simulation pays at once; otherwise that amount less the enqueueing fee, so that the crank can pay it. An amount no larger than the fee is tried at once only: queued, the fee would take it all. If Phoenix does not pay it at once, it stays, and the CLI says so.
4. **Debt**: `repay(ALL)`.
   - If the account's USDC is short of the debt plus 0.01% and one unit (interest until it lands), the owner's own USDC tops it up by a plain transfer in the same transaction. The owner chooses this with `--top-up`, or confirms it when asked.
   - Without it (`--no-top-up`, a no, or `--yes` without `--top-up`: the run never moves the owner's own USDC unasked), the CLI repays what the account holds and stops, saying how much is missing and where to send it.
   - If it holds the debt but not the allowance, `repay(ALL)` from what it holds is tried first: the interest since klend last refreshed the reserve may be less than the allowance. Only if its simulation fails does the top-up come in.
5. **Collateral**: `withdraw_collateral(ALL)` once the debt is gone. klend then closes the obligation.
6. **Tokens and SOL**:
   - `withdraw_tokens(ALL)` from each of the PDA's token accounts of the venues' mints to the owner's associated account, created in the same transaction if missing;
   - `close_token_account` for each empty one whose closing the PDA controls;
   - last, `withdraw_lamports`.

   The venues' mints are JLP, USDC and Phoenix's wrapped USDC, and the mints of the obligation's reserves. Tokens of other mints and wrapped SOL stay where they are, as do frozen accounts. An account another may close is emptied and stays open. The CLI names each.

Before a venue step it creates the PDA's associated token accounts that step pays into, if the owner closed them (`CreateIdempotent`, the owner paying the rent).

**Every transaction is simulated before it is signed.** It is not sent unless its simulation passes, and, for a crank or a withdrawal, unless it moves what it should. Simulation reads back the token accounts concerned. A step the program refuses only for now (the payout not there yet, nothing to claim yet) waits instead of failing. The compute limit and the priority fee come from the SDK (`unitLimit`, `priorityPrice`, capped by `--max-priority-price`).

**The planner lists every step that may go next; the runner sends the first that passes.** A step has its tries in order, and a try that fails does not end the look: the step's next try is another way to take it (the margin at once, then queued). After a step the planner puts only steps that are safe to send whatever became of it: positions while the autopilot's withdrawal waits, and anything after an optional step. An optional step is one close-all goes on without: margin no larger than the queue's fee, and `repay(ALL)` from what the account holds when that covers the debt but not the allowance. Its failure is said once and does not count as one of the run's. A failure for want of the wallet's SOL, for the fee or for the rent of a token account a step creates (the System program's `ResultWithNegativeLamports` inside `CreateIdempotent`), stops the run at once: every transaction would fail alike.

After each landing it reads again. The run ends in one of four ways:
- **Nothing is left**: exit 0, with what stays and why.
- **It waits on Phoenix, a fresh index price or the payout window**: it reads again for up to `--wait` seconds in a row, the last look at the limit itself, then exits 3 with what it waits for.
- **It needs the owner**: for a shortfall, a reduction the book does not fill, a position in a market the account does not pin, a wallet with too little SOL for the fees or the rent, or a no to its question. It exits 3 with what to do. Without a terminal, a question is answered no.
- **It fails**: a step whose simulation fails three times in a row, or three transactions in a row that do not land. It exits 1 with the program's last logs. A round that only waits ends a row of failures. An RPC that fails, or a venue's answer in a layout the CLI does not read, also exits 1.

Running it again resumes from what the chain shows.

### Prices and size of a reduction

The size is the whole position, from `ViewMarginForAsset`. The limit is the index price worsened by the slippage, rounded as the program's `reduce_trading` rounds it: a sell's limit up, a buy's down. The slippage is `--slippage`, or the account's own `maxSlippage`, or 100 basis points where that is zero. An index of zero, or one older than 50 slots, holds the step back (Refinements, "the index price"): the CLI waits for a fresh one, reducing the other markets meanwhile. A reduction that lands and leaves the position is tried again with a fresh price, three times at most. After that the market waits for the owner while the others close, and the CLI stops, once nothing else can go, saying the book has no liquidity within the slippage.

### What stays

No instruction closes the Ballast account, the trader account, Kamino's user metadata or its farm account yet (ADR 0008, "Later"). Their rent stays, and the CLI says how much each holds, read from the chain. Kamino's farm rewards are not claimed. Margin no larger than Phoenix's enqueueing fee stays until Phoenix pays it at once. The CLI does not change the autopilot's mode: an account with nothing in it gives the autopilot nothing to do.

### The SDK's part

The CLI builds every Ballast instruction with the SDK and every transaction with its `compile`, without a lookup table. It reads Phoenix with the SDK too: Hawkeye's view instructions and their decoders, and the walk of the withdraw queue (`venues/hawkeye`, since 2026-12-05), as it takes Phoenix's crank with its 12 accounts (`consumeWithdrawQueueInstruction`). The site's close-all runs the CLI's own run, so both read one way. The CLI keeps two things of its own:
- a simulation that reads back chosen accounts;
- its guard on the index price (`src/hawkeye.ts`; Refinements, "the index price").

Its tests of the views and the queue (`test/hawkeye.test.ts`, `test/queue.test.ts`) run the SDK's readers on data laid out from the reference's offsets, and its fake chain records return data as a simulation does, so a change in the SDK that the CLI cannot read fails them.

## Alternatives

| Option | For | Against | Verdict |
|---|---|---|---|
| **Positions from Phoenix's API** (the SDK's `readWallet`) | Already written; gives symbols and prices in dollars | A server between the owner and the exit: the proof would fail when it is down | Rejected |
| **Decode the trader account's positions** | No simulation | A layout the program never reads, so no vector or fork test vouches for it | Rejected |
| **Pack every step into as few transactions as fit** (`ballast-tech.md` 5.9, for the SDK) | Fewer signatures and fees | Without a lookup table a Kamino step fills a transaction; later steps depend on what earlier ones did (paid or queued), so packing means predicting the chain | Not now: the CLI favours steps the owner can follow and repeat; the SDK packs for the web |
| **Use the keeper's lookup table when given** | Room to pack | Someone's deployment; adds a mode to test | Later, if the number of steps is a burden |
| **Sell collateral or take a flash loan for a shortfall** (5.8) | Closes without the owner's USDC | No instruction does either yet; a swap is a venue of its own | Rejected for now: the owner tops up, or sells JLP outside Ballast and runs again |
| **Sweep every mint the PDA holds** | Nothing left behind | Anyone can send tokens to the PDA; sweeping costs the owner rent for each | Rejected: the venues' mints only, the rest named |
| **Default the keypair to the Solana CLI's path** | Shorter command | A signature with a key the owner did not name | Rejected: `--keypair` is required to send |

## Consequences

- The proof does not depend on any server: an RPC, the owner's key and this repository suffice.
- A full exit of an account on both venues takes five transactions: the positions, the margin, the debt, the collateral, then the tokens and the SOL. A queued withdrawal adds one or two. Each is safe if the run stops after it.
- The CLI reads Phoenix's views and queue, and builds its crank, with the SDK's code ("The SDK's part"), so the CLI, the site and the keeper do not each keep a copy. Its own tests pin what it relies on against the reference's layouts.
- Tests run the CLI against a fake chain that models the owner instructions, Phoenix, klend, SPL Token and the associated token program. The fake writes the reference's layouts from its own literals, not the CLI's constants, so a wrong offset in the CLI fails a test. The tests start from each intermediate state (positions, orders, a queued request, the autopilot's record, a missed payout, a shortfall, a closed obligation, closed or decoy token accounts) and check that the run ends with everything at the owner's wallet, or stops where it must. No fork test runs the CLI yet: the program's SBF build runs on the fork (`fork/tests/deployed/`), the CLI does not. Its steps do, as the owner's transactions (Refinements, "the exit on the fork").
- **For the fork**:
  - a reduce-only order beside the trader's resting orders on the same market. The CLI sends it as the autopilot's `reduce_trading` does, without cancelling first. If Phoenix refuses it, both cancel the market's orders first;
  - what Phoenix's crank does with a request the collateral cannot cover with the fee (dropped, as the fake models it, or left), and whether a new request keeps the replaced one's place;
  - Phoenix's deposit cooldown (37123 `WithdrawDepositCooldownActive`): a `withdraw_margin` soon after a deposit fails. The fork showed it, and the CLI now waits it out (Refinements, "Phoenix's deposit cooldown").
- **Known limits** (the review of 2026-12-05, journal «Закрыть всё»: CLI):
  - the allowance for interest until a repayment lands is 0.01% and one unit. A reserve klend has not refreshed for hours may owe more; `repay(ALL)` then fails in simulation and the run exits 1. Once any transaction on the reserve refreshes it, a new run reads the debt with that interest;
  - USDC in the PDA's token accounts other than the associated one does not count toward the repayment. It reaches the owner's wallet in the last phase, and the owner may top up with it.
- Revisit when the program gains instructions to close the account, the trader or a sale of collateral, and when the SDK packs steps with a lookup table.

## Refinements

- **2026-12-05, a crossed book** (T-87; ADR 0012, Refinements, "a crossed book"). On a book a fast move left crossed, a reduction pays for every crossed order it meets and can run out of compute. Reductions that each fit can also run out together, packed by size alone.
  - **How the CLI tells.** A simulation that fails with `ComputationalBudgetExceeded`, or with `ProgramFailedToComplete` and either every unit used, the runtime's line "exceeded CUs meter at BPF instruction", or the logs cut (the SDK's `ranOutOfCompute`, `tx`, since 2026-12-05; the CLI's own copy before).
  - **What it does.** A try that runs out of compute is tried lighter (`lighter` in `src/run.ts`): its first unit alone, if others were packed with it; and if that alone runs out too and is a reduction, Phoenix's uncross crank on its market in its place (the SDK's `uncrossCrankInstruction`, `venues/phoenix`, since 2026-12-05: the bytes the keeper sends and the fork pins), matching up to 32 crossed orders. The planner gives each reduction its market's crank. The crank moves nothing of the account's and goes to Eternal; the owner confirms it as any other transaction, and the run reads again after it lands. A try that must leave an account holding something is not tried lighter: its expectation is of all its units.
  - **Limits.** After 16 cranks in a row on a market, with no reduction of its position landing between them, the planner leaves that market for the owner while the others close, and the run stops (exit 3), saying the book holds more crossed orders than close-all clears in a run, or that the reduction runs out for another reason. 16 cranks match up to 512 orders. A new run counts from none. A crank Eternal refuses is a step that fails, said with its logs.
  - **Tests.** `test/run.test.ts`, "a crossed book (T-87)": the book cranked until the reduction fits, for each exhaustion signal; two reductions that fit alone and not together; one that fits, then a crank for the other; the stop after 16; the count from none after a reduction lands; a refused crank; a try with an expectation not tried lighter. `test/plan.test.ts` and `test/uncross.test.ts`. The fake chain prices each crossed order a reduction or a crank matches at 12,000 units, a crank at 100,000, and fails a transaction past its limit as the runtime does.
- **2026-12-05, the site's run** (part B's journal, 2026-12-05, "Сайт: «Закрыть всё» по-настоящему"). The site runs this run from its page (`apps/web/src/closing.ts`), with the wallet as the signer and the page as the terminal, and reads the reduction's price before opening a strategy (`apps/web/src/strategy.ts`).
  - **The contract.** What other packages import is the package's root, `src/index.ts`: `Chain`, `closeAll` with `EXIT` and the types of its arguments, `describe`, `freshIndexPrice` and `reductionLimit`. The rest of `src/` changes with the CLI. A change to the root goes to the site's side for review; `test/index.test.ts` lists the root's values, so such a change fails it first.
  - **The modules' own paths.** `package.json`'s `exports` mapped `src/*.js` to the sources too, so the site's imports of the modules themselves (`@ballast/close-all/src/run.js`) kept working until it imported the root. It does since 2026-12-05 (part B's `4312d22`), and the entry is gone: the root is all there is.
- **2026-12-05, the index price** (ADR 0009, Refinements, "the index price from Phoenix's perp asset map"). The program's `reduce_trading` no longer reads `ViewBbo`: it forms the index from Phoenix's perp asset map and waits while fewer of a market's oracle prices are fresh than Phoenix's quorum. The CLI's reduction is the owner's `reduce_position`, which checks no index; the CLI keeps reading `ViewBbo` for its limit, and waits only for an index of zero or one older than 50 slots. Where too few oracle prices are fresh, `ViewBbo` takes the median of every price written, stale ones included, so the CLI can reduce on an index the autopilot would not act on. The slippage bounds the fill around that index; the owner who wants a tighter bound passes a smaller `--slippage`.
- **2026-12-05, Phoenix's deposit cooldown** (Consequences, "For the fork"). On the snapshot of 2026-12-03, Phoenix's deposit cooldown is zero slots, so a withdrawal right after a deposit goes through. Phoenix can set one. With 150 slots set on the fork, the program's `withdraw_margin` soon after a deposit fails with Phoenix's 37123 (`WithdrawDepositCooldownActive`), which the program passes on, and nothing moves; once the cooldown is over, it succeeds (`fork/tests/deployed/trading.rs` `a_withdrawal_inside_phoenixs_deposit_cooldown_succeeds_after_it`). So the CLI waits out the cooldown and tries again; it does not count the error as a failure.
  - **How.** A try of the plan may name venue errors that mean "not yet" (`venueNotYet` in `src/plan.ts`). A simulation that fails with one of them, passed on by the program as a custom error, is no failure: the CLI tries the step's next way, and with none left it waits and reads again, as for a price or the payout window, within `--wait`. Both ways out of the margin, at once and queued, name 37123 (`PHOENIX_DEPOSIT_COOLDOWN`), and so does the replacement of a request the crank cannot pay. A cooldown longer than `--wait` stops the run for the owner (exit 3), with the reason; running again later resumes.
  - **Tests.** `test/run.test.ts`, "Phoenix's queue": the cooldown waited out, then the margin withdrawn; the stop when it outlasts the wait, with nothing counted as failed; the cooldown waited out before a request is replaced. The fake chain refuses `withdraw_margin` with 37123 until its cooldown's slot.
- **2026-12-05, the exit on the fork** (T-60; ADR 0014, Refinements, "the exit on the fork"). `fork/tests/deployed/exit.rs` sends this ADR's steps, packed as the CLI packs them, as the owner's transactions through the program's SBF build, from an account with debt and shorts on three markets to everything in the owner's wallet.
  - **Five transactions**, as Consequences says: the three reductions together (802 bytes, 488,000 CU); `withdraw_margin` (894 bytes); the top-up and `repay(ALL)` (914 bytes); `withdraw_collateral(ALL)` (900 bytes); then two pairs of `CreateIdempotent` and `withdraw_tokens`, three `close_token_account` and `withdraw_lamports` (700 bytes). A queued margin adds one: the crank and `claim_margin` fit together (867 bytes).
  - **`withdraw_lamports` is not optional.** When `withdraw_collateral(ALL)` empties the obligation, klend closes it and returns its rent, 0.0176 SOL, to the account, which only `withdraw_lamports` passes on to the owner. The obligation's farm accounts and the user metadata stay open, with 0.0165 SOL of rent: no instruction of the program closes them (known limit).
  - **Phoenix pays its queue in order.** Its crank pays only the request at the head. Naming a trader whose request is behind another, it lands and pays nothing, whatever the budget ("Withdraw request key does not match trader account key"). The CLI sends its crank only when the simulation pays, so it waits, as for a short budget, until someone cranks the requests ahead: Phoenix's crankers or their traders. Nothing it does now moves them.
  - **Proposed: crank the requests ahead.** When the owner's request waits behind others and the budget covers the one at the head, the CLI and the keeper crank that one, as anyone may, and read again. It needs the head's trader account and wallet from the queue: the SDK's `readWithdrawQueue` returns neither (part B's), so B is asked first (journal 2026-12-05, «Форк: худший выход владельца (T-60)»). Open: what a crank does when the head's wallet has no token account of Phoenix's USDC to pay into. Until then a request ahead that no one cranks holds the exit, and T-60 lists it among what no time lock bounds.
