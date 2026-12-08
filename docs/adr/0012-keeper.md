# 0012. The keeper: the program decides, the keeper asks it by simulation

- Status: accepted. The status endpoint is read by the notifier (`services/notifier/src/keeper.ts`).
- Date: 2026-12-04

## Context

The autopilot needs a bot that acts before the venues' liquidators and that no one has to trust: a watcher, an evaluator, an executor and a notifier; reliability across RPC providers, regions and duplicates; metrics, logs and alerts; a checked configuration; tests on the fork and chaos tests; a runbook; and a reference keeper anyone can run. Facts that shape it:

- **The program decides.** A remedy takes no arguments (ADR 0009). It reads both venues in the instruction, runs `decide()` on the settings in force, and refuses unless the action is its own. Its refusal says why:
  - `AutopilotOff`: the mode in force is not `Protect`;
  - `NotTriggered`: the rule finds nothing to do;
  - `OtherRemedy`: the rule names another action;
  - `WithdrawalPending`: a lending remedy while a withdrawal is pending.
  A wrong guess fails harmlessly (ADR 0009, "Consequences").
- **A remedy is self-contained.** It refreshes klend and reads Hawkeye's views by CPI in the same instruction, so a transaction holds the remedy alone, after Compute Budget's instructions. The composition guard also admits klend's refreshes, Scope's instructions, Phoenix's `ConsumeWithdrawQueue`, the associated token program's `CreateIdempotent`, and this program's permissionless instructions for any account (ADR 0009, ADR 0011).
- **A remedy takes up to 42 accounts.** Their keys alone exceed a transaction's 1,232 bytes, so it goes in a v0 transaction with an address lookup table (ADR 0009).
- **Some actions have no instruction.** `ReduceLending` and `NoRemedy` reach the owner as the keeper's alert. So does a lending remedy that waits on a pending withdrawal past a configured time (ADR 0009).
- **A queued withdrawal has a second step.** `finish_withdrawal` refuses while the request is still queued. Whoever runs Phoenix's crank chooses where the payout lands. A payout missed in the associated account is noted, and the record clears 150 slots later without the repayment. A keeper must show the payout before then, wherever it landed (AS-9 and T-42, after the security review's A-1).
- **The owner can close the PDA's empty associated token accounts.** Anyone may create them again in a remedy's transaction (AS-13). A keeper that does pays about 0.002 SOL of rent each time, and the owner can close them again (review A-4).
- **The keeper is paid nothing** (ADR 0009). Only our keeper has a reason to run, and AS-9 rests on it: every account checked every minute or faster.
- **The SDK is the one library for clients.** It decodes the account, resolves both venues' accounts, builds every remedy and `finish_withdrawal`, compiles a v0 plan with lookup tables, simulates, prices the priority fee and confirms (`packages/sdk`). Its `readDecision` repeats the program's decision (ADR 0009, Refinements, "the decision's vectors"), from bytes only a simulation gives: klend's refreshed accounts and Hawkeye's views.
- **Nothing runs the program on the fork yet.** It builds for SBF since 2026-12-05 (`make sbf`), but the fork does not load that build yet. So the keeper is tested against a fake RPC, and its fork tests wait for that.

## Decision

### Shape

- **A TypeScript service, `apps/keeper/` (`@ballast/keeper`)**, on `@ballast/sdk` and `@solana/kit` (ADR 0007), with the workspace's toolchain: Node 22 or later, Biome, `tsc`, Vitest. It reads and builds nothing the SDK does not; what the SDK lacks is added to the SDK rather than written here.
- **No state of its own that matters.** It learns everything from the chain at start and at every check: the accounts, their records, the outcome of a simulation. What it keeps in memory (the accounts known, a lock per account with a transaction in flight, the rent spent per account) is rebuilt or harmlessly reset by a restart.
- **Its key pays fees and rent, nothing else.** It signs only its own transactions, as fee payer and as the remedies' `caller`. It holds no user funds and sends no owner instruction.

### The program is the evaluator

The keeper never decides from its own reading. It simulates a remedy for the account, exactly the transaction it would send, and reads the program's answer:

| The simulation | What it means | What the keeper does |
|---|---|---|
| Succeeds | The rule names this remedy | Sends it |
| `NotTriggered` | Nothing to do | Nothing until the next check |
| `OtherRemedy` | The rule names another action | Simulates the next remedy |
| `OtherRemedy` from all four remedies | `ReduceLending` or `NoRemedy`: nothing the program can run | Records "no instruction"; the owner is told (below) |
| `WithdrawalPending` | A remedy that withdraws margin waits on a pending withdrawal: `repay_lending`, `return_excess`, or `reduce_trading` while the trader is above its minimum | Runs the withdrawal's second step (below) at once; after `alerts.pendingAfter`, the owner is told |
| `AutopilotOff` | The mode in force is not `Protect` | Nothing. The account's mode is read first, so this is rare |
| A postcondition fails (`NotHealthier`, `PositionGrew`, `UnexpectedBalance`), or a venue's error | A venue does what the program does not expect | Records it and alerts: a broken venue integration |
| The RPC fails | Nothing is known | Another provider; the account stays due |

- **The order of the probes** is the order of urgency: `top_up_trading` and `reduce_trading`, which keep the trader from liquidation, then `repay_lending`, then `return_excess`. The remedy an account needed last is asked first. In band, the first probe answers `NotTriggered`, so a check costs one simulation per account.
- **An account whose four probes all answer `OtherRemedy`** is asked again at the next `intervals.check`, as one in band.
- **The SDK's decision is not used in this version.** `readDecision` needs a simulation of klend's refreshes and Hawkeye's views, the same one simulation a probe costs in band. It would save probes only out of band, where an account is asked up to four times. Should mainnet show that cost, it chooses the first probe; the simulation of the remedy stays the truth.

### Ticks: the clock sets the checks, the chain is the source

- **Every tick** (`intervals.tick`, a second) reads the accounts that are due, in batches (`getMultipleAccounts`), and checks them. A check probes the remedies of an account in `Protect` with both venues open. For every account, whatever its mode, it runs the withdrawal's second step while a record is set, and applies settings that are due.
  - Prices move without any account changing, so checks come from the clock, not from subscriptions.
  - Every account is checked every `intervals.check`: 30 seconds by default, half of AS-9's minute, and never more than a minute.
  - After a remedy lands, fails or expires, the account is asked again at once: the program decides afresh.
  - After a failure that may pass (nothing sent, the RPC down, a venue's error), it is asked again after `intervals.due` (5 seconds).
- **Accounts are found** with `getProgramAccounts` filtered by the account's size and discriminator, at start and every `intervals.discover` (5 minutes). An account closed, or no longer the program's, is forgotten when it is next read.
- **The program's logs, by subscription, could only make the keeper faster**: an event about an account would move its next check to now. Not in this version. Nothing waits on a subscription: the ticks meet every deadline.
- **Several instances, in several regions, are safe.** A remedy the first one sent changes what the rule decides, so a second one fails its precondition and costs only its fee.
- **In a crash, the most urgent account goes first.** The accounts due at a tick are checked in this order, by what each needed last:
  1. a record whose payout was missed, its window running;
  2. `top_up_trading` or `reduce_trading`;
  3. `repay_lending`, or a record waiting for its payout;
  4. `return_excess`;
  5. the rest, the longest due first.
  At most `limits.maxInFlight` transactions wait to land, at most one per account, and at most `limits.maxProbes` accounts are checked at once. An account past either limit stays due for the next tick.

### The withdrawal's second step

`finish_withdrawal` runs in every mode, so this step covers every account whose record is set, `Protect` or not. At once when a record appears, after a restart too, then every `intervals.pending` (5 seconds, against a window of 150 slots), the keeper:

1. **Finds the payout.** It lists the PDA's token accounts of Phoenix's wrapped USDC (`getTokenAccountsByOwner`). The payout account is the associated one, unless another holds at least the record's amount and the associated one does not.
2. **Simulates `finish_withdrawal` naming it, and reads the answer:**
   - **Success, and it sends.** The program either repays with the payout, or notes the payout as missed, or clears a record whose window has passed.
   - **`WithdrawalNotPaid`: the request is still queued.** The keeper simulates again with Phoenix's crank before it, paying into the associated account. If that succeeds, it sends both. Without the budget for the request, the crank succeeds and pays nothing (the fork's `a_withdrawal_beyond_the_budget_waits_until_the_crank_pays_it`), so `finish_withdrawal` still answers `WithdrawalNotPaid`, and the keeper waits for the next check. A crank that fails is reported as broken. The guard allows both in one transaction, and sending them together leaves no moment in which the owner's `claim_margin` could unwrap the payout first (review C-3).
   - **`PayoutNotFound`: noted, and the window is still open.** It waits for the next check.
   - **`NoPendingWithdrawal`.** The record cleared since the account was read: nothing to do.

A miss is noted only when no token account of the PDA's holds the payout and the queue holds no request. The checks every 5 seconds within the window are what keep a payout the crank sent to another account from being cleared without the repayment (review A-1). The keeper's own list of token accounts may be a slot behind the simulation, so a miss it caused by reading early is found and repaid at the next check, inside the window.

**The crank.** Phoenix's `ConsumeWithdrawQueue` takes 12 accounts, the wallet among them: the trader's authority, the Ballast account (fork: `fork/src/phoenix/instructions.rs`, `consume_withdraw_queue`; program: `venues/phoenix/cpi.rs`). The keeper takes it from the SDK (`consumeWithdrawQueueInstruction`). Until the SDK's crank gained the twelfth account (2026-12-05), the keeper built the crank itself.

### Transactions

- **What a transaction holds:**
  - Compute Budget's limit, from the simulation's units plus a tenth (`unitLimit`);
  - its price, from `priorityPrice`, capped by `maxPriorityPrice`;
  - the associated token program's `CreateIdempotent` for a PDA's associated account that is missing;
  - the remedy.
- **The lookup table.** One shared table holds the addresses every account's remedies share:
  - the programs a remedy calls, the sysvars, the event authority;
  - klend's market, its authority, and the configured reserves with their mints, vaults, oracles and farms;
  - Phoenix's global accounts, the mints, and each configured market's order book and splines.

  The operator makes it once with `keeper table`: created with the first 20 addresses, extended by 20, read back and compared, then frozen, so no one can change or close it. Its address goes in the configuration (`lookupTable`); the keeper does not run without one. Everything else stays in the message: the account, its obligation and farm state, its trader, its token accounts. The keeper never extends a table for an account, so no one can make it pay for one.

  With the table, the largest transaction the keeper sends, the crank and `finish_withdrawal` with both token accounts created, takes 583 bytes of 1,232 on the fake chain, whose reserves have no farms; a remedy takes at most 539 (`test/table.test.ts`). On the fork, with mainnet's reserves and the program's SBF build, the largest takes 617 (Refinements, 2026-12-05). Without the table, `top_up_trading` does not fit. A transaction too large to send is not simulated: it is reported as broken, a table without the addresses it should hold.
- **Simulated as sent.** The same instructions are simulated, then compiled with a fresh blockhash and the unit limit, signed, and sent to every configured provider. A duplicate is the same signature.
- **Sent again until it lands or expires.** While the keeper waits for confirmation, it sends the same signed bytes again every `intervals.resend` (2 seconds): a node may drop a transaction, and the same signature can land only once.
- **Then confirmed, failed or expired.** Nothing is rebuilt: the next probe decides afresh. A transaction whose fate could not be read is treated the same way.
- **The rent a griefer can take is capped.** Re-creating an account's token accounts is limited to `limits.rentBudget` creations per account per UTC day. Past it, the keeper skips that account's transactions that create them, and alerts: an owner who keeps closing them has turned their own autopilot off.

### Settings

`apply_settings` is permissionless once a riskier change is due. The keeper applies it at the first tick after the delay ends: the change is the owner's, scheduled through the delay, and the owner cancels it by sending one that adds no risk. If the chain's clock is behind the keeper's, the program answers `SettingsNotDue`, and the keeper asks again after `intervals.due`.

### Reliability and operation

- **RPC providers.** Several are configured, in order (`KEEPER_RPC_URLS`). Reads go to the first that answers and move to the next on an error or a timeout (`rpcTimeout`); a provider that failed three times in a row rests for 30 seconds, asked last. Sends go to all. Their addresses, with their keys, come from the environment only; logs and metrics name a provider by its place (`rpc1`), and every log line has the addresses replaced, whatever an error quoted.
- **Configuration.** A JSON file (`KEEPER_CONFIG`, `keeper.json` by default), checked at start: unknown keys, out-of-range values, a missing secret and a keypair that is not one stop the keeper with the reason, and exit code 2. Every key has a conservative default: the intervals above, `limits.maxPriorityPrice` at the SDK's 50,000 micro-lamports per unit, `limits.rentBudget` 2. `apps/keeper/README.md` lists them.
- **Observability.**
  - Metrics in Prometheus' text format at `/metrics`: ticks, accounts by state, simulations by answer, transactions by what and how they ended, the time from "out of band" to "landed", the oldest check, the key's lamports, errors per provider, token accounts created, alerts by kind.
  - Structured JSON logs, one line each, at `info`, `warn`, `error` and `alert`.
  - `/health` answers 200 once the accounts were listed, while every account was checked within twice `intervals.check` and the key holds at least `alerts.minBalance`; 503 with the reasons otherwise.
  - Alerts, each at most once in ten minutes per account: an account out of band past `alerts.dueAfter` (`outOfBand`), an action no instruction runs past it (`noInstruction`), a remedy waiting on a withdrawal past `alerts.pendingAfter` (`waiting`), a remedy or the second step failing in simulation (`broken`, at once), the rent budget spent (`rentBudget`), an account it cannot decode (`unreadable`), and a low key (`lowBalance`).
- **The key.** A keypair file, readable by the keeper's user only, whose path comes from the environment (`KEEPER_KEYPAIR`). The program stores no keeper, so rotation is: start with a new key, then move the old one's SOL to it. The lookup table's authority is the key that made it, and a frozen table needs none.
- **Stopping.** SIGINT or SIGTERM ends the ticks; the keeper waits up to 30 seconds for the transactions it sent, then exits.

### What the owner hears

The keeper sends no message itself: owners are reached through the notifier (`services/notifier`), which reads events from the chain. What a keeper knows and the chain does not ("the rule names an action no instruction runs", "lending waits on a pending withdrawal") is published at `GET /accounts/{address}`:

```json
{
  "account": "<address>",
  "outcome": "waiting",
  "detail": { "remedy": "repayLending" },
  "since": "2026-12-04T22:00:00.000Z",
  "outOfBandSince": "2026-12-04T21:59:30.000Z",
  "checkedAt": "2026-12-04T22:01:30.000Z"
}
```

`outcome` is one of `new`, `notProtected`, `off`, `inBand`, `sent`, `landed`, `failed`, `expired`, `unsent`, `noInstruction`, `waiting`, `queued`, `windowOpen`, `broken`, `rentBudgetSpent`, `unreachable`; `detail` names what was sent, the remedy, the signature or the reason, as strings. `since` is when the outcome became of its kind; `outOfBandSince`, since when the account has needed something done, while it does, and `null` in band, off or without a venue (added 2026-12-05 for the notifier). An account the keeper does not follow answers 404. The notifier relays it; its shape changes only together with the notifier's reader.

### Tests

- **On a fake chain** (`test/fake.ts`) that holds accounts as bytes, answers the RPC methods the keeper calls, decodes what it signs with the lookup table, checks the fee payer's signature and the preflight, and runs a model of the program's answers (the table above), Phoenix's crank, the associated token program and the lookup table program. A clock the test moves drives the resends and expiries.
  - The keeper's loop: the order of probes and sends, intervals and deadlines, settings, the withdrawal's second step with a payout in another account and a payout that never came, the rent budget, urgency, the limits, the status and health.
  - Chaos: providers down one or all, a send refused, transactions dropped, landing late, or whose fate was not read, a transaction too large, a restart, and two keepers on the same account.
  - The commands as the process runs them: start-up refusals, `keeper table` from creation to freeze, `keeper run` with its endpoints over HTTP, and no secret in any line.
  - Each module on its own: the configuration, the pool, the probe, the second step, the table's encoding and sizes, the metrics, the log, the endpoints.
- **On the fork**: price paths from the fork's scenarios, with the keeper running against the forked program. The deadline is the venues' thresholds.

## Alternatives

| Option | For | Against | Verdict |
|---|---|---|---|
| **The keeper decides with its own copy of the rule** (the WASM `decide()` on what the SDK reads) | No simulation per account per check | A second reading of both venues that must match the program's to the unit: the trader's health is Hawkeye's, whose source is closed; a mismatch misses a remedy silently | Rejected as the truth; kept as a filter once the SDK repeats the decision (`readDecision`) |
| **A read-only `view_decision` instruction** that returns the program's decision as return data | One simulation answers what to send, out of band too | A new instruction in the contract, a review of the SDK's side, and the fork to prove return data on a simulation; the probes already cost one simulation in band | Not now. Revisit if out-of-band checks cost too much on mainnet |
| **Subscriptions as the source** (`accountSubscribe` per account and venue account) | Reacts at once | Prices move without an account changing, so a timer is needed anyway; sockets drop silently | Subscriptions only bring checks forward |
| **A keeper in Rust**, sharing the program's crates | The program's own decoding | Duplicates the SDK, the one library for clients | Rejected |
| **A lookup table per account**, created by the keeper | Smaller transactions | The keeper pays for every account anyone opens, a griefing vector; the shared table and static keys fit within 1,232 bytes | Rejected |
| **A longer payout window instead of a fast second step** | Slower keepers suffice | While a record is set, lending's protection waits; review A-1 kept the window | Rejected |

## Consequences

- **The program stays the one evaluator.** A bug in the keeper or the SDK costs fees and time, never a wrong remedy: the program refuses one it does not decide.
- **A check costs one simulation per account in band, and up to four per account out of band.** At 30 seconds and 1,000 accounts that is about 33 simulations a second, within a paid RPC plan; the SDK's decision (`readDecision`) can lower it out of band.
- **What waited on others**, all since done:
  - the fork tests waited for the fork to load the SBF build, which it does since 2026-12-05 (Refinements, "the program on the fork"); the keeper runs on the fork in `make e2e` (Refinements, "the keeper on the fork");
  - the status endpoint waited for the notifier, which reads it (`services/notifier/src/keeper.ts`);
  - the crank built by the SDK waited for its 12th account, which it has (`consumeWithdrawQueueInstruction`).
- **Not in the keeper: an alert on the hedge share**, when the shorts are below 90% or above 110% of JLP's crypto. The keeper acts only on the program's answers, and the program does not read the hedge share. The owner hears it best from the notifier, which already reads each account's state and tells a change of its health. It needs JLP's makeup read from the chain, which the SDK does not read yet (its `hedgeRatio` takes a model of JLP); the notifier does not send it yet.
- **Not in this version:** comparing Scope's sources of the JLP price, which ADR 0009 ("Scope chooses among sources") leaves to the keeper as a watch. It alerts and sends nothing. Its reading of Scope's price accounts is written with the monitoring, after the fork shows their layout; until then the distance between the trigger and liquidation carries that risk alone.
- **Revisit when:**
  - mainnet shows the probes' cost or latency too high (`view_decision`);
  - Scope's prices are found stale at a remedy, so that a keeper should refresh them in the transaction, which the guard allows;
  - a fee is decided, and others' keepers start running.

## Refinements

- **2026-12-05, the sizes on the SBF build.** The fork tests send each transaction as its client builds it (`fork/tests/deployed/account.rs`). A keeper's is v0, paid and signed by the keeper, with a compute-unit limit and price, and loads from a table filled from the same list as `sharedAddresses`. The fork refuses a transaction larger than a packet carries, as a validator does (`fork/tests/transactions.rs`). On mainnet's state (`docs/reference/compute.md`):
  - the crank and `finish_withdrawal`, with both token accounts created again after the owner closed them: 617 bytes, and 206,008 compute units for the whole transaction; 1,420 bytes without the table;
  - `top_up_trading`, `repay_lending` and `return_excess`: 520 bytes; 1,354 without the table;
  - `reduce_trading` on three markets: 413 bytes and 757,257 compute units; 1,123 bytes without the table, the one remedy that would fit without it;
  - `apply_settings`: 294 bytes, three more than without the table, which loads one of its addresses, the event authority, for the price of its own.

  The fake chain's numbers are lower because its reserves have no farms. On mainnet the debt reserve has one, and a remedy that borrows or repays names the obligation's account in that farm: the account's own, so it stays in the message. The largest transaction leaves 615 bytes of a packet free.

  A table is resolved before the program runs, so an account it loads is checked as one the message names: a table whose entry for the lending market holds another account makes `top_up_trading` refuse it with `WrongLendingMarket`, as it refuses that account named in the message (T-78; `fork/tests/deployed/autopilot.rs` `an_account_a_table_loads_is_checked_as_any_other`).
- **2026-12-05, a crossed book** (T-87). A fast move takes Phoenix's market makers' quotes past orders resting at the old prices, and the next taker's order pays about 12,000 compute units for each crossed order it meets, whatever its match limit. `reduce_trading` sends an order on each pinned market in one transaction, so on books crossed deeply enough it runs out of compute just when the hedge must shrink: on the fork, 1,294,878 units after a 15% rally, and out of compute after a longer one.
  - **How the keeper tells.** A probe of `reduce_trading` whose simulation fails with the runtime's `ComputationalBudgetExceeded`, or with `ProgramFailedToComplete` and either the runtime's line "exceeded CUs meter at BPF instruction" or the logs cut ("Log truncated") before it; since 2026-12-05 also with every unit of the limit used, as the CLI reads it (the SDK's `ranOutOfCompute`, which `src/probe.ts` asks). The fork saw both, at limits of 900,000 and 1,250,000. A program's panic whose logs were cut reads the same; taken for want of compute, it costs cranks that match nothing.
  - **What it does.** Phoenix's `UncrossCrank` for each pinned market (the SDK's `uncrossCrankInstruction` since 2026-12-05, the bytes `phoenix-rise-ix` 0.15 builds), each simulated and each that runs sent in a transaction of its own, all at once, then a new probe at once. The crank matches up to 32 crossed orders, about 455,000 units on SOL; anyone may send it, and it goes to Eternal, not to Ballast. It goes to every pinned market, not only a crossed one: the probe does not say which book is crossed, and a crank on one that is not costs about 100,000 units and a fee.
  - **Limits.** Rounds are not capped. A book that stays crossed keeps the account out of band, and the `outOfBand` alert fires after `alerts.dueAfter`. If no market's crank runs in simulation, the account is `broken`, with each crank's refusal. Another remedy out of compute is `broken` as before: only a reduction meets crossed orders. A landed crank does not count toward the time from out of band to landed: the reduction it prepares does.
  - **What the notifier sees.** The status endpoint says `sent` or `landed` with `detail.what` `"uncross"`, and the metrics count transactions with `what="uncross"`. `since` starts again with each change of outcome, so between rounds it does; `outOfBandSince` keeps the start of the episode until the account is back in band (2026-12-05). The notifier tells it once per episode (`services/notifier/src/words.ts`, `uncrossMessage`).
  - **Tests.** `test/keeper.test.ts`, "a reduction on crossed books (T-87)": three markets uncrossed and then reduced, a second round for a deeper crossing, each exhaustion signal and a panic, the alert while it lasts, a refused crank, a full flight; `test/probe.test.ts`; `test/remedies.test.ts`; each crank fits a packet (`test/table.test.ts`). On the fork: `the_uncross_crank_is_what_the_keeper_and_the_cli_send` pins the bytes, and `a_reduction_out_of_compute_lands_after_one_crank_per_market` runs a reduction out of compute at both limits, then lands it after one crank per market.
- **2026-12-05, the program on the fork** (Context, "Nothing runs the program on the fork yet"). The fork now loads the program's SBF build. `fork/tests/deployed/` runs every remedy as a keeper sends it ("the sizes on the SBF build", above), and its scenarios run a protected account's remedies through crashes and rallies, each minute in the order of `src/remedies.ts`, with the second step as `src/withdrawal.ts` runs it (`fork/tests/deployed/scenarios.rs`). That is a model of the keeper's minute, written in Rust. The keeper itself does not run against the fork yet: it is tested against the fake RPC, and its fork test ("Tests", above) is still to write.
- **2026-12-05, Phoenix's deposit cooldown** (ADR 0013, Refinements, "Phoenix's deposit cooldown"). Phoenix can hold a withdrawal of margin for a while after a deposit, failing it with 37123 (`WithdrawDepositCooldownActive`). On the snapshot of 2026-12-03 the cooldown is zero slots; set on the fork, the program passes the error on and nothing moves (`fork/tests/deployed/trading.rs` `a_withdrawal_inside_phoenixs_deposit_cooldown_succeeds_after_it`).
  - **What the keeper does.** `repay_lending` and `return_excess` withdraw margin, so soon after a deposit, `top_up_trading`'s or the owner's, their simulation fails with Phoenix's code. It is not one of the program's errors, so the probe's verdict is `broken`: the keeper sends nothing, alerts, and asks again after `intervals.due`, as for any venue's error ("Every tick", above). Once the cooldown is over, the remedy runs. That is safe, and the rule still bounds the account through the other remedies, but the alert clears by itself and says only "a remedy fails in simulation" with the code.
  - **Not done.** A verdict of its own, as the CLI waits out the same code (`venueNotYet`), would add a kind to the account's status, which the notifier reads: it waits for a change in the notifier too, and for a reason to have it.
  - **Revisit when** Phoenix sets a cooldown above zero, or a keeper alerts `broken` with 37123.
- **The keeper on the fork** (Tests, "On the fork"; ADR 0018). `make e2e` (`fork/e2e/test/e2e.test.ts`) runs `keeper table` and `keeper run`, in-process as their CLI runs them, against the program's SBF build through the fork's JSON-RPC: after a 10% rally on SOL, the keeper tops up the trader through its table. The price paths of the fork's scenarios are not run with the keeper; `fork/tests/deployed/scenarios.rs` stays the model of its minute. The `fork` workflow runs `make e2e` on every pull request, on pushes to `main` and nightly.
- **2026-12-06, mainnet.** The program is on mainnet (`docs/ops/mainnet-launch.md`). Running the keeper there, with its own hot key and a lookup table made by `keeper table`, is that runbook's step 7. 2026-12-08: the keeper runs against mainnet. Until a multisig exists, `watch.multisig` stays empty, and the watch still alerts when the program is redeployed.
