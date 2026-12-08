# 0017. The indexer and its API: the program's events in one SQLite file, read only

- Status: accepted. The API's contract is `services/indexer/openapi.json`; the web does not read it yet. The team may change assumptions A1 and A2, the definitions of a prevented liquidation and of the value it protected.
- Date: 2026-12-05

## Context

- **What is asked.** Take in the program's events, decode them with their versions in mind, keep them, tell confirmed data from finalized, handle rollbacks, rebuild from nothing. Serve an account's history and metrics, and the product's global metrics (liquidations prevented, sums saved, volume through Flight, the number of accounts), with an OpenAPI contract and versions. Keep as little data as possible, with a retention policy, and third-party analytics only if needed.
- **What the events are** (ADR 0005). Every instruction that changes an account emits events by self-CPI: an inner instruction of the program, signed by its event authority, whose data is Anchor's event tag and the event. A 65-byte header common to every type comes first: discriminator, version, account, `seq`, slot, Unix time. For one account `seq` has no gaps. The key of an event is (account, `seq`), and the finalized version wins. A newer version than the reader knows is read as far as it knows, with the rest kept; an unknown type is kept by its discriminator. Logs are never read.
- **What the SDK gives** (`packages/sdk`). `readTransactionEvents` walks a `getTransaction` result and decodes the events with the checks of ADR 0005; `decodeEvent` decodes one; `findBallastAccountAddress` gives an owner's account. It does not decode `create_account`'s instruction, read the header of an unknown type, or give the event authority of another program address.
- **Who reads the chain without an indexer.** The web works straight from RPC (ADR 0010). The keeper polls RPC and asks the program by simulation (ADR 0012). The notifier reads an account's transactions through the SDK (`services/notifier`). None of them waits for this service.
- **ADR 0015 asks the indexer to watch** each account's total under the program and the accounts opened against the invitations, for alerts whose thresholds the team sets.
- **The network.** WebSockets did not pass the development network's proxy; the keeper and the notifier poll. The program was deployed nowhere yet: everything below is tested against fixtures built from the program's event vectors and transactions shaped like `getTransaction`'s.
- **RPC methods.** `getSignaturesForAddress` lists an address's transactions newest first, up to 1,000 at a time, between `before` and `until`, at `confirmed` or `finalized`. `getTransaction` returns one transaction. `getSignatureStatuses` answers for up to 256 signatures, from the whole history if asked. Some providers add a bulk method (kit types one, `getTransactionsForAddress`); it is not standard.
- **Node 22.23 and `node:sqlite`.** The module is built in, unflagged since 22.13, with SQLite 3.54. Its documentation marks it Stability 1.1, "active development", and every process that loads it prints an `ExperimentalWarning`. `DatabaseSync`, `prepare`, `exec`, `run`, `all` and `setReadBigInts` (since 22.5) are what the store needs. A bigint above i64 cannot be bound.
- **Dependencies.** Every release must be 14 days old (`minimumReleaseAge`), and zero new ones is preferred.

## Decision

### Shape

`services/indexer`, one Node 22 process, wired into the workspace and CI as the notifier is (its `typecheck` and `test` run in `make ts-check`). It adds no dependency: `@ballast/sdk` and `@solana/kit` from the workspace, `node:sqlite` and `node:http` from Node. A loop of ticks takes in events; between ticks, the same process serves the API from the same file. Small modules: `chain` and `rpc` read, `transaction` checks and extracts, `store` keeps, `derive` and `globals` fold, `indexer` ticks, `api` and `server` answer, `config`, `log`, `metrics` and `cli` run it.

### Storage: `node:sqlite`, one file, a cache of the chain

- **`node:sqlite`, despite its experimental mark.** The store is a cache of public data that `rebuild` makes again from the chain, so the risk of an API change is a code change, never lost data. The surface used is six methods, all in `store.ts`. Node is pinned by the image (`node:22`). The alternative, `better-sqlite3`, is a native addon with an install script and a dependency to age; swapping to it touches `store.ts` only. `start` and the image run Node with `--disable-warning=ExperimentalWarning`. Revisit when Node 24 is the target or the module's API changes.
- **Tables** (all `STRICT`):
  - `transactions`: every transaction of the program listed, by signature, with its slot, block time, commitment and what it gave (`failed`, `quiet`, `events`, `quarantined` with the reason). The ledger that makes ingestion idempotent.
  - `events`: the events of each, by (signature, position), as the SDK decoded them in their JSON form (u64 as decimal strings, bytes as hex: the vectors' form). An index on (account, `seq`).
  - `accounts`, `records`, `globals`: derived, per view. `dirty`: accounts whose derived rows wait to be written.
  - `meta`: the cursor and two versions.
- **64-bit values.** `seq` is kept as 20-digit zero-padded text, which sorts as the number does; amounts stay in the event's JSON. Slots fit SQLite's integers.
- **Versions.** The tables carry a schema version: a file of another version is refused, and `rebuild` replaces it. The derivation rules carry their own (`DERIVATION_VERSION`): a store derived by other rules is derived again from its events at start, without the chain.
- **Writes.** Every write that belongs together is one SQL transaction. WAL lets the API read while ingestion writes; `synchronous = NORMAL` may lose the last commits on a power cut, never corrupt the file, and what is lost is fetched again.

### Ingestion: polling, backfill then tail

- **A tick:**
  1. reads the finalized slot;
  2. lists the program's transactions at `confirmed`, newest first, page by page with `before`, down to the cursor (`until`). On the first tick there is no cursor and the listing reaches the program's first transaction: the backfill. After, it lists what landed since and what is not finalized yet;
  3. fetches each listed transaction it does not keep in that slot (`getTransaction`, `json` encoding, versions up to 1), a few at once, and keeps it with its events. A failed transaction is kept as failed without being fetched: it changed nothing and emitted nothing;
  4. settles what it keeps unfinalized ("Commitment and rollbacks");
  5. moves the cursor, and derives the accounts whose events changed.
- **The cursor** is the newest listed transaction below which everything listed is kept and finalized in the slot the listing gives. A transaction a node lists but does not return holds it back, and is asked for again next tick.
- **Polling every 10 seconds, not a subscription.** History and metrics need no second-level latency, since nothing on the safety path reads them. `logsSubscribe` would give logs, and events are not in logs (ADR 0005). `blockSubscribe` is unstable and many providers do not offer it. Geyser needs a node of our own, and a provider's webhooks give our data to one more party. None of them passed the development network's proxy. A provider's bulk history method can replace one `getTransaction` per transaction later, behind `chain.ts`.
- **RPC.** Providers in order of preference. A request goes to each until one answers; when all fail, the round is tried again after 0.5, 2 and 5 seconds; then the tick fails and the next starts from what is kept. A provider is named by its place in logs and metrics, never by its address, which holds its key.

### Commitment and rollbacks

- **Both, apart.** Every kept transaction says whether it is `confirmed` or `finalized`, and every derived row is computed twice: the `confirmed` view from every event landed, the `finalized` view from the finalized ones only. The API serves `confirmed` by default, each item saying its commitment, and `finalized` on request.
- **Finalized** when the listing says so, or when its slot is at or below the finalized slot read before the listing. A finalized transaction never changes; a listing that puts one in another slot is logged and ignored.
- **A rollback.** A kept `confirmed` transaction that the listing no longer names, once the finalized slot has passed its slot, is looked up with `getSignatureStatuses` over the whole history. Not found: its block was abandoned, and it is dropped with its events. Found finalized in the same slot: it is finalized (the listing lagged). Found in another slot: it landed again, and the next listing names it there, when it is fetched again in place of the first. While the finalized slot is below it, nothing is decided: a lagging listing never drops data.
- **One event per `seq`.** On a fork, another transaction can take a dropped one's `seq`. Derivation takes one event per (account, `seq`): a finalized one first, then the one in the latest slot, then by signature. Until the rollback settles, the account counts a conflict.

### Idempotency and rebuild

- A transaction kept in the same slot is not fetched again, and keeping one replaces whatever was kept under its signature, events included.
- Derived data is a pure function of an account's events in a view: the account's rows are written afresh from all its events whenever any changes. Order, repetition and a tick that fails half way change nothing.
- `rebuild` empties the file and runs one tick from nothing. The tests hold that it reaches, table by table, the state the indexer reached tick by tick, through small pages, a rollback, a transaction landed again, a node that lagged, failed requests and a tick that failed half way.
- `rederive` writes every account's derived rows again from the events kept, without the chain.

### Event versions (ADR 0005)

- **Decoded by the SDK, never here.** The indexer keeps the event as `readTransactionEvents` returns it.
- **A newer version** is read as far as the SDK knows it, its `rest` kept, and counted per account (`events.newer`).
- **An unknown type** is kept with its discriminator, version and bytes. Its account and `seq` are read from the common header, where ADR 0005 keeps them for every type, when it is long enough; otherwise it is kept under no account. Counted per account (`events.unknown`), and read as nothing.
- **A value the SDK does not name** (a change, a venue, an operation, a remedy) stays a number, is kept, and counts as "other".
- **An event the SDK refuses** (wrong size, a flag other than 0 or 1, version 0) is the program's bug or a program newer than the SDK: the whole transaction is quarantined, kept with the reason and no events, logged as an error and counted. Its account shows the gap. `rebuild` reads it again once the SDK reads it.
- **A malformed transaction** from a node (a shape `getTransaction` never has) is quarantined the same way. Its shape is checked at the boundary before the SDK sees it.

### Gaps

An account's `seq`s below its last that the indexer has no event for are counted (`events.missing`, `firstMissing`), and the account is `incomplete` in the global metrics: its figures are partial and say so. ADR 0005 has the indexer refetch an account's signatures on a gap. That is not done: the program's listing already names every transaction that can emit an event, so a gap means a quarantined transaction or a node without the full history, and listing the account on the same node mends neither. `rebuild` against a full-history provider does.

### Owners

No event names the account's owner. The transaction that emits the creation event holds `create_account`'s instruction: tag `0x00`, 41 bytes of data, its index at bytes 1–2, the owner first among its accounts, the account second. The owner is taken from it only if `findBallastAccountAddress(owner, index)` gives the event's account: a call that names another owner names none. Read locally until the SDK decodes the instruction (asks of the SDK, below).

### Derived data

Per account and view:

- **Summary:** owner and creation; events (count, last `seq`, gaps, conflicts, unknown, newer); settings in force and pending; venues opened; flows; the autopilot's work; withdrawals by status; orders; the last health each venue reported, with its `seq` (a snapshot at that event, not now).
- **Lists:** events; settings changes; protections (each `Protected`); the autopilot's withdrawals.
- **Withdrawals** (ADR 0009). A `repay_lending` or `return_excess` that Phoenix paid at once is `paid`. One it queued is `pending`; `WithdrawalUnpaid` makes it `missed`; `WithdrawalFinished` makes it `paid` when it unwrapped something and `unpaid` when the window passed without the payout. A finish whose request is not indexed is kept without one.
- **Flows.** The owner's collateral by mint, deposited and withdrawn; borrowing and repayments; the owner's margin, deposited, withdrawn (paid at once, and claimed) and queued; the autopilot's margin, topped up and taken back. ADR 0015's margin counter is mirrored from the events by its rule: `depositMargin` adds, a `withdrawMargin` paid at once and `claimMargin` subtract, never below zero. Summed over accounts, these are the totals ADR 0015 asks the indexer to watch, on `/metrics`.

### Global metrics

| Metric | Given | How, or why not |
|---|---|---|
| Number of accounts | yes | Accounts with an event in the view; distinct owners among those whose creation is indexed; by mode in force; with each venue. |
| Liquidations prevented | yes, by assumption A1 | Episodes of protective remedies, each prevented or unresolved. |
| Value protected | yes, by assumption A2 | Exposure, not the loss avoided. |
| Sums saved | no | What a liquidation would have cost needs the venue's penalty and close factor at that moment; no event carries them. |
| Volume through Flight | no | `OrderSent` gives an order's size and limit, not what filled at what price. Fills are in Phoenix's events, which the SDK does not decode. |
| Capital on accounts | no | It moves with prices, interest and profit between events. Flows give what was deposited; current capital needs snapshots of the accounts, which nothing takes yet. |
| Share of users from Kamino's JLP market | no | That is in Kamino's history of the owner's wallet, not in the program's events. |
| Capital that earns against idle margin | no | Needs positions and rates at a moment: snapshots of the accounts. |
| Also given | | Protections by remedy, what they moved, withdrawals by status, net deposits by mint, ADR 0015's margin counter, orders by action. |

Every answer of `/v1/metrics` lists the metrics it cannot give, with these reasons.

- **A1, a prevented liquidation.** The protective remedies are `top_up_trading`, `repay_lending` and `reduce_trading`; `return_excess` moves margin above the band and protects nothing. Consecutive protective remedies of an account no more than an hour apart, by the events' own clock, are one episode: one move of the market, which the keeper answers within a minute and a reduction may take steps to. An episode prevented a liquidation if its last remedy left both venues above their liquidation lines: lending debt below its liquidation debt, trading equity above its maintenance margin, a line of zero meaning no position. Otherwise it is unresolved, and counted as such. This counts the autopilot's interventions that ended safe, not liquidations that would certainly have happened: the venue might have recovered on its own.
- **A2, the value protected** by a prevented episode: the endangered venue's value before its first remedy, the lending collateral for `repay_lending` and the trading equity otherwise, never below zero. Exposure, not the sum saved.

### API

- **`node:http`, no framework**, as the keeper's endpoints. `GET` and `HEAD` only; every other method is refused with `Allow`. Answers are JSON, `cache-control: no-store`, and carry the configured `Access-Control-Allow-Origin` (`*` by default, since everything is public; `null` sends none).
- **Paths.** `/v1/metrics`; `/v1/accounts` (by address, `?owner=`, paged by `?after=`); `/v1/accounts/{address}`; and its `events`, `protections`, `withdrawals` and `settings`, newest first, paged by `?before=<seq>`, 1 to 100 a page. Every `/v1` path takes `?commitment=`. `/health` and `/metrics` are the operator's, outside the version.
- **Strict parameters.** A parameter the path does not take, one given twice, or one out of range is refused with 400, never ignored: a misspelt `commitment` must not quietly serve the other view.
- **Versions.** `/v1` changes only by adding fields; removing or changing one is `/v2`, served beside `/v1` until clients move. 64-bit integers are decimal strings, so a JavaScript client never loses a digit.
- **The contract** is `services/indexer/openapi.json`, OpenAPI 3.1, in the repository. The contract tests ingest every event vector the program has, call every path, and check each answer against the schema declared for its path and status; every declared answer is produced at least once. The check is a small hand-written one for the subset of JSON Schema 2020-12 the spec uses (types, properties, required, closed objects, items, enum, const, pattern, bounds, `oneOf`, local `$ref`), and the test refuses a keyword it does not enforce, so the spec cannot lean on one unchecked. An established validator would be a dependency for about 150 lines.

### Privacy

- **What is kept:** the program's transactions and events and what is derived from them, all public on the chain. Nothing else.
- **Nothing about readers.** No request is logged: no address asked for, no path, no IP, no header. No cookies, no accounts, no third-party analytics or error reporting. The log holds ingestion's work only, with the RPC addresses replaced.
- **Retention.** The file is a cache of the chain: it can be deleted at any time, and `rebuild` makes it again. A reverse proxy in front is the operator's, and should keep no access log or a short one.

### What the indexer never does

- **It never touches money.** It holds no key and signs nothing. Its RPC client is typed with four reading methods only (`getSignaturesForAddress`, `getTransaction`, `getSlot`, `getSignatureStatuses`), and a test holds that nothing else is called.
- **It is on no safety path.** The program decides every remedy; the keeper asks the program, the web reads the chain, the notifier reads the chain. Nothing that protects an account or builds a transaction reads the indexer, and that must stay so: the web may show its history and metrics, never decide from them. If the indexer is down, late or wrong, history and metrics are, and no one loses money.

### Operation

- `indexer run` (the default) ticks and serves; `rebuild` empties the file and backfills, then stops; `rederive` derives again without the chain. Exit codes: 0, 2 for a configuration refused, 1 otherwise. Stopping is safe at any moment.
- The configuration is a JSON file checked at start (unknown keys refused). The RPC addresses come from `INDEXER_RPC_URLS` or a file `INDEXER_RPC_URLS_FILE` names, as the keeper's do; `https://` only but for `localhost`, and never repeated in an error.
- `/health` fails when no tick ended well for `staleAfter` (5 minutes by default). `/metrics` gives ticks, RPC errors by provider, rollbacks, quarantined transactions, the finalized slot, transactions by status, what waits to finalize or to be derived, and ADR 0015's totals.
- The image holds Node and one bundled file, runs as uid 1000, and keeps the store in a volume. It compiles no WebAssembly: the indexer runs no decision rule.

## Alternatives

- **PostgreSQL.** Concurrent writers, real replication, but a server to run and back up for what one file holds at the beta's scale. A later move if several API replicas need one store; the store's interface is one module.
- **`better-sqlite3`.** Stable and fast, but a native addon with an install script, a dependency to age and to audit, for what Node now has built in.
- **JSON files, as the notifier keeps.** No transactions and no queries: a crash between two writes leaves events and derived data apart.
- **Subscriptions** (`logsSubscribe`, `blockSubscribe`, Geyser, a provider's webhooks): see "Ingestion". Faster, but nothing here needs speed, and each is blocked here, unstable, our own node, or another party.
- **Finalized only.** Simpler: no rollback to handle. But history would lag the chain by the time to finalize, and the web would show a remedy the user just watched land only later.
- **Confirmed only, rewritten on rollback.** Could never say what is final.
- **Folding only the new events into the derived rows.** Faster for long histories, but a rollback or an event fetched late would need the fold undone. A full fold of one account per change is linear in its events; revisit when an account has tens of thousands.
- **A web framework, an OpenAPI validator, a spec generated from types.** Each a dependency for what eight `GET` routes, a 150-line check and one JSON file do.
- **The owner from the account's data.** It needs a `getAccountInfo` per account and fails once an account is closed; the creating instruction is in the transaction already fetched.

## Consequences

- **Easier:** the store can be deleted and rebuilt at any time; derived data can change its rules without the chain; no dependency was added; the contract is checked against real answers; the web, an analyst and ADR 0015's alerts read one API.
- **Harder:** `node:sqlite` may change under a Node upgrade (the change is in `store.ts`). The first backfill of a long history is one tick, so `/health` can fail while it runs: run `rebuild` first, or raise `staleAfter`. One `getTransaction` per transaction costs calls; a provider's bulk method is the remedy.
- **Not tested on a chain:** the program was deployed nowhere when this was written. Fixtures follow `getTransaction`'s shapes through kit, and the events are the program's vectors. The program cannot run on devnet, where Kamino has no lending program (ADR 0003); it is on mainnet since 2026-12-06 (`docs/ops/mainnet-launch.md`). Running the indexer against mainnet and comparing one account's history with the web's is still to do; `make e2e` (ADR 0018) does not run the indexer.
- **Revisit:** when the SDK answers the asks below (remove the local readings); when snapshots of the accounts exist (capital, the yielding share); when Phoenix's fills are decoded (Flight's volume); if the team changes A1 or A2 (`DERIVATION_VERSION` is raised, and the store derives again at start).
- **Asks of the SDK:**
  1. `readTransactionEvents` to say, for each event, the instruction that emitted it (its top-level index and accounts), so that the owner and the remedy's caller come from the right instruction.
  2. A decoder for `create_account`'s instruction, or the owner in the creation event.
  3. The header (account, `seq`) of an `UnknownEvent`, read where ADR 0005 keeps it for every type.
  4. The event authority of a given program address (`findEventAuthorityAddress`), as the indexer derives it for a configured program.
  5. Phoenix's fill events decoded, for Flight's volume.

## Refinements

- **The SDK's answers** (Consequences, "Asks of the SDK"). The SDK now gives the first four: `readEmittedEvents`, each event with the top-level instruction that emitted it; `decodeCreateAccountData`; `readUnknownEventHeader`; `findEventAuthorityAddress`. The fifth, Phoenix's fill events, is not there. The indexer still makes its own two readings (`services/indexer/src/transaction.ts`), so removing them, as "Revisit" asks, is still to do.
- **2026-12-08, mainnet** (Consequences, "Not tested on a chain"). The indexer runs against the program on mainnet.
