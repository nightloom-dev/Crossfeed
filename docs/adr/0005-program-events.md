# 0005. Program events: self-CPI through an event authority, in Anchor's wire format

- Status: accepted
- Date: 2026-12-04

## Context

Every instruction that moves money records what it did, the amounts, the health of both venues before and after, and why. The web history, the indexer and notifications are built from these records, and events are versioned. The UI must also work without the indexer, straight from RPC. `create_account`, `update_settings` and `apply_settings` exist and emit nothing yet: they wait on this record. ADR 0004 put the program on Pinocchio 0.9.3 without a framework, so nothing emits events for us. The keeper polls RPC: WebSockets did not pass the development network's proxy.

Sources:

- Crates were downloaded from crates.io and read, not built or run.
- Agave is read at 4.4.2, the node version of the fork snapshot (`fork/snapshot/manifest.json`: slot 477,144,285, fetched 2026-12-03). The same manifest says which runtime features are active on mainnet.
- Helius's documentation was fetched on 2026-12-04.
- "Inferred" marks anything that no source states.

### Self-CPI events in Anchor

- **Seeds.** The event authority is the PDA of `[b"__event_authority"]` under the program (`anchor-syn` 1.2.2, `src/parser/accounts/event_cpi.rs:13-18`). Its address and bump are computed at compile time (`anchor-attribute-account` 1.2.2, `src/id.rs:43-53`). Nothing creates the account: `#[event_cpi]` only constrains its address (`anchor-attribute-event` 1.2.2, `src/lib.rs:210-234`). Checked by derivation: these seeds under Jupiter's program `JUP6Lkb…` give `D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf` (bump 255). That is the account Jupiter's own events carry (the Helius example below).
- **Accounts.** `#[event_cpi]` appends two accounts to the instruction: `event_authority` and `program`. The program has to be there because the runtime looks for the callee only among the calling instruction's accounts, and fails with "Unknown program" otherwise (`solana-program-runtime` 4.4.2, `src/invoke_context.rs:436-447`; `solana-transaction-context` 4.4.2, `src/instruction.rs:149-163`). Phoenix passes its program and its log authority the same way, as accounts 0 and 1 (`phoenix-rise-ix` 0.15.0, `src/deposit_funds.rs:239-242`).
- **The call.** `emit_cpi!` (`anchor-attribute-event` 1.2.2, `src/lib.rs:158-206`):
  - builds the data as the tag, then the event's discriminator and Borsh body;
  - gives the instruction one account meta, the authority as a read-only signer;
  - calls `invoke_signed` with the seeds `[b"__event_authority", &[bump]]`.
- **The tag's byte order.** `EVENT_IX_TAG = 0x1d9acb512ea545e4`, commented "Sha256(anchor:event)[..8]", is sent as `to_le_bytes()` (`anchor-lang` 1.2.2, `src/event.rs:1-3`).
  - sha256("anchor:event") begins `1d 9a cb 51 2e a5 45 e4`. The wire bytes, `e4 45 a5 2e 51 cb 9a 1d`, are that prefix reversed.
  - The event discriminator that follows is the hash prefix in its own order: sha256("event:<Name>")[..8] (`anchor-syn` 1.2.2, `src/codegen/program/common.rs:11-27`).
  - Both orders are checked on mainnet data. A Jupiter `SwapsEvent` shown in Helius's documentation begins `e445a52e51cb9a1d 982f4eebc0606e6a`, and sha256("event:SwapsEvent") begins `982f4eebc0606e6a` (`parsed-events/parsed-response`, line 2053).
- **Validation.**
  - The dispatcher tries the tag only after every instruction discriminator (`anchor-syn` 1.2.2, `src/codegen/program/dispatch.rs:89-93`).
  - The handler takes the first account. It fails with `ConstraintSigner` unless that account signed, and with `ConstraintSeeds` unless it is the precomputed address. Otherwise it returns `Ok(())` without reading the data (`src/codegen/program/handlers.rs:309-347`).
- **Anchor 2.0.0-rc.4** runs on Pinocchio 0.11 (`Cargo.toml:250-251`).
  - It keeps the tag, "matching Anchor v1's self-CPI event instruction tag" (`anchor-lang` 2.0.0-rc.4, `src/event.rs:3-5`), and the same seeds and checks.
  - It checks the tag before the program's own dispatch: "A custom 1-byte discriminator can overlap the first tag byte, but it must not intercept self-CPI event instructions" (`anchor-derive-accounts` 2.0.0-rc.4, `src/lib.rs:6954-6985`).
  - It adds a zero-copy `#[event(bytemuck)]` mode for fixed-size events (`src/event.rs:14-23`).
- **Clients.**
  - Anchor's TypeScript `EventParser` reads only logs. It tracks the invoke stack from the "Program X invoke [n]" lines (`@anchor-lang/core` 1.2.2, `dist/esm/program/event.js:79-183`).
  - The package has no reader for self-CPI events: nothing in `dist/esm` reads inner instructions or the tag. It only derives the `eventAuthority` address (`dist/esm/program/accounts-resolver.js:205-230`).
  - Indexers read the inner instruction instead. Helius shows Jupiter's event as an inner instruction at `stackHeight` 2, whose only account is the event authority (`parsed-events/parsed-response`, lines 2046-2075).
  - Anchor documents `emit_cpi!` as "more reliable than emit! because RPCs are less likely to truncate CPI information than program logs" (`anchor-attribute-event` 1.2.2, `src/lib.rs:116-117`).

### Phoenix's log authority

- **Accounts.** Eternal's instructions take Eternal itself and the log authority as accounts 0 and 1, both read-only (for example `phoenix-rise-ix` 0.15.0, `src/deposit_funds.rs:239-242`; registration and market orders likewise, `docs/research/phoenix.md` 2.2 and 5). Both addresses are constants (`src/constants.rs:16-28`).
  - Checked by derivation: the log authority is the PDA of `["log"]` under Eternal (bump 254). The beta address is the same derivation under the beta program.
  - Flicker documents the same seed (`src/twap.rs:20, 66-71`).
- **Two self-CPI instructions.**
  - Tags: sha256("global:log")[..8] for `Log` and sha256("global:log_event_lengths")[..8] for `LogEventLengths`, both in hash order (`phoenix-rise-ix` 0.15.0, `src/lib.rs:78-84` and `src/discriminants.rs:326, 352`; `phoenix-rise-events` 0.15.0, `src/lib.rs:22-24`).
  - Both start with an 8-byte header: batch index and event count, each a u32 little-endian (`phoenix-rise-events` 0.15.0, `src/lib.rs:25-28, 322-335`).
  - `Log` carries Borsh `MarketEvent`s back to back.
  - `LogEventLengths` carries one u16 length per event (`src/lib.rs:315`), and "length batches are authoritative when present" (`:150-152`). So a reader can skip an event it cannot decode.
- **No version field.**
  - `MarketEvent` is a Borsh enum: "new events must be added to THE VERY END of the enum" (`src/market_events.rs:53-58`).
  - Retired variants stay as reserved payloads, "retained to preserve stream decoding boundaries" (`:192-193`).
  - Events carry a slot and a timestamp. They also carry a per-market `sequence_number` and `prev_sequence_number_slot`, so a reader can detect gaps (`src/market_events/orderbook.rs:7-22`).

### Log data

- Pinocchio 0.9.3 exposes `sol_log_data` (`src/log.rs:119`).
- The runtime writes one line: "Program data: ", then each field in base64, separated by spaces (`solana-program-runtime` 4.4.2, `src/stable_log.rs:51-58`).
- Output from a program always starts with "Program log: " or "Program data: ". The "invoke", "success" and "failed" lines come only from the runtime (`src/stable_log.rs:18-27, 38-58, 86-109`).

### Limits (Agave 4.4.2, mainnet features as of the snapshot)

- **Logs are capped and truncate silently.**
  - The log collector keeps 10,000 bytes per transaction by default (`solana-svm-log-collector` 4.4.2, `src/lib.rs:5`; the default applies when nothing is configured, `solana-svm` 4.4.2, `src/transaction_processor.rs:1152-1162`).
  - Each node may set its own limit with `--log-messages-bytes-limit` (`agave-validator` 4.4.2, `src/commands/run/args.rs:1152-1158`). Two RPC providers can therefore hold different logs for the same transaction (inferred from the flag).
  - A line that would reach the limit is dropped, and "Log truncated" is added once. Dropped lines do not count toward the limit, so a later, shorter line is still kept (`solana-svm-log-collector` 4.4.2, `src/lib.rs:26-42`).
  - The transaction succeeds either way.
  - Ballast would write its event at the end of an instruction, after Kamino's and Phoenix's own lines. Its line is therefore the one most likely to be cut (inferred).
- **Inner instructions are not cut by size.**
  - They are built from the whole instruction trace, with full data and `stack_height` (`solana-svm` 4.4.2, `src/transaction_processor.rs:1305-1390`).
  - The trace itself holds at most 64 entries: the top-level instructions plus every CPI (`solana-transaction-context` 4.4.2, `src/lib.rs:26`). Past that, the transaction fails with `MaxInstructionTraceLengthExceeded` (`src/transaction.rs:377, 493`). Nothing is truncated.
- **CPI limits.**
  - Instruction data up to 10 KiB and up to 255 accounts (`solana-transaction-context` 4.4.2, `src/lib.rs:17-18`, enforced for CPI in `solana-program-runtime` 4.4.2, `src/cpi.rs:186-200`).
  - 255 account infos (`src/cpi.rs:163, 203-214`; SIMD-0339, active since slot 403,056,000).
  - 16 signer PDAs (`src/cpi.rs:62`).
  - Pinocchio 0.9.3 caps a CPI at 64 accounts on its side (`src/cpi.rs:15`).
  - Return data: 1,024 bytes (`pinocchio` 0.9.3, `src/cpi.rs:438`; `solana-syscalls` 4.4.2, `src/lib.rs:1945-1946`).
- **Depth.**
  - Five levels, counting a top-level instruction as level 1 (`solana-program-runtime` 4.4.2, `src/execution_budget.rs:5-8, 55-58`).
  - SIMD-0268 would raise this to 9 (`:9-10`). Its feature, `6TkHkRmP…`, is not active in the snapshot.
  - A program may call itself directly, but not re-enter through another program (`src/invoke_context.rs:251-269`).
- **Accounts per transaction.**
  - 64 account locks (`solana-runtime` 4.4.2, `src/bank.rs:3842-3849`). The limit becomes 128 (`solana-transaction` 5.1.0, `src/sanitized.rs:23`) only once `increase_tx_account_lock_limit` (`9LZdXeKG…`) is activated, and it is not active yet.
  - Accounts loaded from lookup tables count (`src/sanitized.rs:286-297`).

### Cost

- **`sol_log_data`** charges `syscall_base_cost` once, once more per field, and one CU per byte (`solana-syscalls` 4.4.2, `src/logging.rs:110-155`). `syscall_base_cost` is 100 (`solana-program-runtime` 4.4.2, `src/execution_budget.rs:214-240`). One field of N bytes therefore costs 200 + N CU and makes a log line of 14 + 4⌈N/3⌉ bytes.
- **A CPI** charges 946 on entry (`invoke_units`: `src/cpi.rs:801`; `src/execution_budget.rs:21`). Then it charges one CU per 250 bytes (`src/execution_budget.rs:222`) of each of these:
  - the instruction data;
  - the account metas, at 34 bytes each (`src/cpi.rs:579-592`; the C ABI, which Pinocchio uses, `:712-722`);
  - the account infos, at 80 bytes each (`:936-941`);
  - the data of each account passed (`:1006-1050`).

  Some parts cost nothing: deriving signers from seeds (`translate_signers`, `src/cpi.rs:649-690`) and starting the callee, for which the loader charges nothing (`solana-bpf-loader-program` 4.4.2, `src/lib.rs:83-118`). The callee's own instructions are metered as usual.

  An event CPI has one meta, one info, an authority with no data, and 8 + N bytes of data:

  **CU(a) = 946 + ⌊(8 + N) / 250⌋ + the handler + the caller's encoding**

  The last two terms are unmeasured until the SBF toolchain exists, and the table below writes them together as "handler". They are an entrypoint over one account, a 32-byte compare and a copy of N bytes (inferred: small next to 946).

  The runtime also writes three log lines for each event CPI: "invoke", "consumed" and "success". Together they take about 210 bytes of the log budget and carry no event data (computed from the formats, `src/stable_log.rs:18-27, 86-94` and `src/vm.rs:348`, with a 44-character program ID).

| Event size N | (a) self-CPI, CU | (b) `sol_log_data`, CU | (b) log line |
|---|---|---|---|
| 100 B | 946 + handler | 300 | 150 B |
| 200 B | 946 + handler | 400 | 282 B |
| 400 B | 947 + handler | 600 | 550 B |
| `SettingsChanged` v1, 112 B (Decision) | 946 + handler | 312 | 166 B |
| `Action` v1, 305 B (Decision) | 947 + handler | 505 | 422 B |

Compute is not the deciding cost. On the fork, Hawkeye `ViewMargin` alone took 519,539 CU for 91 positions (ADR 0003), and a Kamino refresh and borrow about 117k (`docs/research/phoenix.md`, section 8).

### Transaction size and accounts

- **(a) adds two accounts to each instruction that emits, and one key to the transaction.**
  - The appended `program` account is Ballast's own ID. That ID is already a static key, because a top-level instruction's program cannot come from a lookup table (`solana-message` 5.1.0, `src/versions/v0/mod.rs:178-191`). It costs only its 1-byte index.
  - The event authority is a read-only non-signer, so it can sit in an address lookup table.

| Transaction | Bytes added once | Bytes per emitting instruction | Account locks |
|---|---|---|---|
| v0, authority as a static key | 32 | 2 | +1 |
| v0, authority in a lookup table the transaction already loads | 1 | 2 | +1 |
| v1 | 32 | 2 | +1, of 64 addresses |
| (b), any version | 0 | 0 | 0 |

- **The event's own size never reaches the transaction**: the program builds the bytes.
- **v1 transactions are active on mainnet** (SIMD-0385, feature `txv1aq4p…`, active since slot 447,120,000 in the snapshot).
  - They allow 4,096 bytes and 64 addresses, and they have no lookup tables (`solana-message` 5.1.0, `src/versions/v1/mod.rs:27-36` and `src/versions/v1/message.rs:1-35`; `solana-runtime` 4.4.2, `src/bank.rs:5774-5783`).
  - Legacy and v0 transactions stay at 1,232 bytes (`solana-packet` 4.3.0, `src/lib.rs:42`).

### Call depth

- **The event does not deepen the Flight chain.**
  - Ballast emits from its own frame, after Flight has returned. The event therefore runs at level 2, beside Flight, not under it.
  - The deepest chain stays Ballast 1, Flight 2, Eternal 3, Eternal's log 4, within the limit of 5 (inferred and untested: `docs/research/phoenix.md`, section 5).
  - Emitting from deeper is impossible anyway: a venue calling back into Ballast would be re-entry, which the runtime refuses.
- **It does take a trace entry.** One per event, out of the transaction's 64. The entries are shared with every top-level instruction and every CPI, including Eternal's `Log` and `LogEventLengths`.
- **Called by another program.** If another program, such as a multisig, ever calls Ballast, every call sits one level deeper, and the Flight chain reaches 5, the limit (inferred).

### Where readers get the data

- **`getTransaction`** returns both `meta.innerInstructions` and `meta.logMessages` (`solana-transaction-status-client-types` 4.4.2, `src/lib.rs:361-366`).
  - Inner instructions are grouped by top-level instruction. Each has `programIdIndex`, `accounts`, `data` in base58, and `stackHeight` (`:566-581`).
  - With `jsonParsed`, a program the node cannot parse still comes back with its raw base58 data (`solana-transaction-status` 4.4.2, `src/lib.rs:100-125`).
  - `maxSupportedTransactionVersion` must be at least the transaction's version (`:498-520`).
  - Indexes into the account list run through the static keys first, then the writable keys loaded from lookup tables, then the read-only ones (`solana-message` 5.1.0, `src/account_keys.rs:53-70`).
- **A node keeps logs and inner instructions together, or neither.** Unless it runs `--enable-extended-tx-metadata-storage` or a Geyser plugin, it drops logs, inner instructions and return data before storing (`solana-rpc` 4.4.2, `src/transaction_status_service.rs:168-226`; `agave-validator` 4.4.2, `src/commands/run/args/json_rpc_config.rs:84-91`). Failed transactions that paid a fee are stored too.
- **`getSignaturesForAddress`** indexes every account key, including those from lookup tables (`solana-ledger` 4.4.2, `src/blockstore.rs:4423-4483`). The program ID, one `BallastAccount` or the event authority each list the transactions to fetch.
- **`simulateTransaction`** always returns logs. It returns inner instructions only when `innerInstructions: true` is set (`solana-rpc` 4.4.2, `src/rpc.rs:4090-4105`; `solana-rpc-client-types` 4.3.2, `src/config.rs:46-50`).
- **`logsSubscribe`** sends only the signature, the error and the logs (`solana-rpc` 4.4.2, `src/rpc_subscriptions.rs:453-457`). A WebSocket subscriber therefore sees no self-CPI event, but we cannot use WebSockets anyway.
- **Geyser** receives the full status meta before the node strips it (`transaction_status_service.rs`, as above; `agave-geyser-plugin-interface` 4.3.2, `src/geyser_plugin_interface.rs:165-183`).
  - Yellowstone's protobuf carries inner instructions with raw `data` bytes and `stack_height`, and the logs. Each has a flag for "none recorded" (`yellowstone-grpc-proto` 14.0.1, `proto/solana-storage.proto:62-105`).
  - It filters by account and by failure (`proto/geyser.proto:112-124, 242-248`).
- **Helius.**
  - `getTransactionsForAddress` in full mode returns up to 1,000 transactions per call, with the same `meta` as `getTransaction`, `innerInstructions` and `logMessages` included (`rpc/gettransactionsforaddress`, lines 15, 337).
  - Parsed Events decodes top-level and inner instructions through an IDL catalog "from their on-chain IDLs", 3,600+ programs (`parsed-streams`, line 61; `parsed-events`, line 13).
  - A program outside the catalog comes back as `rawData` and `rawAccounts` (`parsed-streams`, line 33).
- **LiteSVM** 0.18.3, the fork's engine, returns both logs and inner instructions for each transaction. It has the same 10,000-byte log default, and the limit can be changed (`src/types.rs:15-27`; `src/lib.rs:507, 823-829`).

For us, both mechanisms arrive the same way: by polling `getTransaction`, or `getTransactionsForAddress` in bulk.

### Forgery

- **(a): only Ballast can sign as the event authority, in an instruction to Ballast.**
  - A PDA is off the curve (`pinocchio-pubkey` 0.3.0, `src/lib.rs:20-43`), so no transaction can carry a signature for it (inferred).
  - In a CPI, the runtime derives signer PDAs from the calling program's ID (`solana-program-runtime` 4.4.2, `src/cpi.rs:813-815`). It refuses a signer that the caller neither has nor derives (`src/invoke_context.rs:420-430`).
  - Another program can call Ballast's event path with the authority unsigned, and the handler fails it. Re-entry through another program is refused.
  - What remains is our own mistake: signing some other CPI with the authority's seeds, or a handler that does not check.
- **(b): the stack can be rebuilt from runtime lines, but truncation breaks it.**
  - Programs can only write lines that start with "Program log: " or "Program data: ". A reader that rebuilds the invoke stack from the runtime's lines, one array element at a time, can tell which program wrote each "Program data:" line. This is what Anchor's `EventParser` does.
  - Truncation breaks it. If a "success" line is dropped and a later, shorter line is kept, the stack is wrong, and another program's line can be read as Ballast's (inferred from the collector's rule).
  - A safe reader treats any "Log truncated" as "events unknown" for the whole transaction. Truncation then loses events but cannot forge them.
- **Either way**, an event in a failed transaction (non-null `meta.err`) did not happen.

## Decision

- **Mechanism: (a), a self-CPI signed by a dedicated event authority, in Anchor's wire format.** Each event is one CPI from Ballast to Ballast, made from Ballast's own frame.
- **Event authority.**
  - It is the PDA of `[b"__event_authority"]` under Ballast's program ID. It is never created.
  - Its address and bump are constants. `pinocchio_pubkey::derive_address_const` (`pinocchio-pubkey` 0.3.0, `src/lib.rs:126`; the `const` feature is on by default) computes the address at compile time from a bump found off chain. The crate is already a direct dependency of the program.
  - `derive_address_const` does not check the curve, so a host test compares both constants with `find_program_address`. The constants change when the deploy key replaces the placeholder ID (`programs/ballast/src/lib.rs`).
  - The authority's seeds appear in exactly one function, the emitter. The account is never passed to another program.
- **Instruction accounts.**
  - Every instruction that emits takes two more accounts at the end of its list: the event authority (read-only) and Ballast's program.
  - The account layer (`checked`, ADR 0004) gives each its own checked type: address equals the constant, and key equals `crate::ID`.
  - The SDK puts the authority in Ballast's lookup table.
- **The CPI.**
  - Data: `e4 45 a5 2e 51 cb 9a 1d` (Anchor's `EVENT_IX_TAG_LE`), then the event.
  - One account meta: the event authority, as a read-only signer.
  - `invoke_signed` with the seeds `[b"__event_authority", &[bump]]`.
  - One event per CPI, so the instruction data's length is the event's length.
  - The call goes through `Env` (`programs/ballast/src/env.rs`), like the System program's. On the host, Pinocchio's `invoke_signed` does nothing, so `TestEnv` checks the authority and its seeds and records the data. Host tests then compare every event byte for byte. The venues' CPIs are not modelled on the host, but this one is ours and fixed.
- **Dispatch.**
  - After the program ID check and before `Tag::parse`, the processor checks for the full 8-byte tag.
  - Instruction tags live in `0x00..=0x7F` (`programs/ballast/src/instruction.rs`), so `0xE4` stays outside every instruction range.
  - The event handler requires exactly one account. That account must have signed and must equal the constant. The handler then returns success without reading the data.
  - Data that starts with `0xE4` but is not the tag is an unknown instruction.
- **When.**
  - An instruction emits after its postconditions pass, as its last step, with the "after" health it re-read for those checks.
  - A failed CPI fails the calling instruction (`cpi_common` returns the error, `solana-program-runtime` 4.4.2, `src/cpi.rs:851`). An action therefore never lands without its event.
- **Event types in v1.**
  - `SettingsChanged`: `create_account`, `update_settings` and `apply_settings`. An account's first event records the settings it was created with.
  - `Action`: every instruction that moves money, up to the steps of closing. That covers deposits, withdrawals, borrows, repays, transfers between venues, and the keeper's actions (`protect_*`, `deleverage`, `return_excess`).
  - `Order`: Phoenix orders and cancels.
  - What an instruction not written yet records is fixed with that instruction, under this envelope and these rules: `Action`'s values with the first instruction that moves money, `Order`'s fields with `place_order`. That includes opening a venue: a first sketch had one `init_account`, which ADR 0006 split into `create_account` and an instruction per venue.

### Envelope

- **Encoding.**
  - All integers are little-endian. Fields are packed in the order listed, with no padding.
  - For fixed-size fields this is Borsh: integers as `to_le_bytes`, fixed arrays without a length, struct fields in declaration order (`borsh` 1.8.1, `src/ser/mod.rs:65-97, 585-601`; `borsh-derive` 1.8.1, `src/internals/serialize/structs/mod.rs:17-26`). An Anchor-format or Codama IDL can therefore describe every event.
  - The program does not use Borsh. Each event is a `#[repr(C)]` struct of byte arrays (`PodU64` and the like), exactly as `programs/ballast/src/state/pod.rs` already lays out accounts: alignment 1, no padding, and a size asserted at compile time. The struct's bytes are the event.

Header, at offsets from the start of the event (after the tag):

| Offset | Bytes | Field | Type |
|---|---|---|---|
| 0 | 8 | `discriminator` | sha256("event:<Name>")[..8], Anchor's rule |
| 8 | 1 | `version` | u8, the version of this event type |
| 9 | 32 | `account` | the `BallastAccount` address |
| 41 | 8 | `seq` | u64, the account's event count including this one |
| 49 | 8 | `slot` | u64, from `Clock` |
| 57 | 8 | `unix_timestamp` | i64, from `Clock`: the time the program's rules used |

The header is 65 bytes.

`Action` v1, discriminator `f6 d1 a8 ed fc 01 78 cc`:

| Offset | Bytes | Field | Type |
|---|---|---|---|
| 65 | 1 | `action` | u8: the operation. One value per remedy of `ballast_math::Action` (`TopUpTrading`, `RepayLending`, `ReturnExcess`, `ReduceTrading`, `ReduceLending`), plus the owner's operations |
| 66 | 1 | `reason` | u8: owner's request; trading below its minimum; lending above its trigger; trading above its maximum (the concerns of `decide`) |
| 67 | 1 | `initiator` | u8: the owner, or someone else |
| 68 | 1 | `flags` | u8 bits: bit 0, the program capped a requested amount; bit 1, the first step of two. Other bits are zero |
| 69 | 4 | `threshold_bps` | u32: the setting that fired, or 0 |
| 73 | 32 | `caller` | the signer, who also receives any keeper fee |
| 105 | 32 | `mint` | the token moved, or zero |
| 137 | 8 | `amount` | u64, in base units of `mint` |
| 145 | 8 | `amount_usd` | i64, in micro-dollars |
| 153 | 8 | `keeper_fee` | u64, in base units of `mint` |
| 161 | 72 | `before` | `Portfolio` |
| 233 | 72 | `after` | `Portfolio` |

- **`Portfolio`** is the decision rule's input, `ballast_math::Portfolio`, in its field order. It is nine i64 micro-dollar values:
  - lending: `collateral`, `debt`, `allowed_debt`, `liquidation_debt`;
  - trading: `equity`, `maintenance`, `initial`, `notional`, `withdrawable`.

  With the settings in force, a reader can re-run `decide` on `before` and show why the action happened, using the same rule the program used (ADR 0002).
- A field that does not apply is zero.
- `Action` v1 is 305 bytes, and its CPI data is 313 bytes.

`SettingsChanged` v1, discriminator `f9 cf a3 02 75 6f 1d d6`:

| Offset | Bytes | Field | Type |
|---|---|---|---|
| 65 | 1 | `change` | u8: 1 the account was created with these settings; 2 applied at once (any pending change is cleared); 3 scheduled; 4 applied after the delay |
| 66 | 8 | `effective_at` | i64: from when the settings may be in force: the event's own time for 1 and 2, the end of the delay for 3 and 4 |
| 74 | 38 | `settings` | `SettingsData`, as stored in the account |

`SettingsChanged` v1 is 112 bytes. The notification about pending settings comes from `change` 3, which carries the time they take effect, and from `change` 4.

**`seq`.**

- The counter is `BallastAccount.event_count`, a u64 at offset 661, taken from the zeroed `reserved` bytes. An account's first event, from `create_account`, therefore has `seq` 1. Each event increments it, so `BallastAccount` is writable in every instruction that emits. It belongs to one owner, so that lock contends with no one else (inferred).
- For one account, `seq` has no gaps. The indexer detects a missed event and refetches the account's signatures.
- After a rollback, the same `seq` can come back with different content. The key is therefore (account, `seq`), and the finalized version wins (ADR 0017).
- Phoenix does the same per market.

Until the first mainnet deploy, the v1 layouts may still change. The vectors record every change.

### Versioning

- A new field goes at the end of its type's body, and the type's version goes up by one. Fields never move, change type or change meaning.
- A reader of version k decodes the fields it knows from a newer event and keeps the rest as raw bytes. For its own version and older ones, it requires the exact length.
- Any other change makes a new type, with a new name and so a new discriminator. A name is never reused.
- Enum values (`action`, `reason`, `change`) are only appended. They are never renumbered or reused.
- `discriminator` and `version` stay at offsets 0 and 8 for good, so a reader can name an event it cannot decode. The rest of the header is the same for every type: changing it changes every type, each under a new name.
- An unknown type or a newer version is returned with its discriminator, version and raw bytes. It is not an error.

### Reading events

The SDK gets an `events` module of pure functions, used by the web, the keeper and the indexer. For each transaction:

1. Stop if `meta.err` is not null.
2. Resolve account indexes as described above: static keys, then loaded writable, then loaded read-only.
3. Walk each group in `meta.innerInstructions` in order, tracking the call stack by `stackHeight`. An instruction counts as an event only if all of these hold:
   - its program is Ballast;
   - its first account is the event authority;
   - its data starts with the tag;
   - its direct caller is Ballast. The direct caller is the nearest earlier instruction one level up, or the top-level instruction itself.

   An instruction without a `stackHeight` is not accepted.
4. Decode the data: base58 from `getTransaction` and Helius, raw bytes from Yellowstone. Read it with `DataView`, little-endian. u64 and i64 values become `bigint` (ADR 0002), and keys become base58.

Logs are never read for events. Previews from simulation set `innerInstructions: true`. Without the indexer, the web lists an account's signatures and decodes its transactions the same way.

### Vectors

This follows ADR 0002. The program crate defines the event types and their encoders once. `programs/ballast/tests/golden/` writes `programs/ballast/vectors/events.json` (until 2026-12-04, `programs/ballast/tests/vectors.rs`; the instructions, accounts and errors got vectors of their own beside it). `make vectors` rewrites the file, and `make check` fails while it is stale. The SDK's decoder must match every vector exactly.

The format is that of `decisions.json`: one vector per line, names as in the TypeScript API, 64-bit values as decimal strings, bytes as hex. Each vector gives the whole instruction data, tag included, and what it decodes to. Sections:

- `events`: every type and version, with every value of its enumerations, an enumeration value the reader does not know (it stays a number), and extreme values (zero, `i64::MIN`, `u64::MAX`).
- `newer`: a known type with a newer version: the fields the reader knows, and the bytes after them.
- `unknown`: an unknown discriminator: the discriminator, the version and the bytes after the tag.
- `rejected`: data that must not decode: short data, a wrong tag, data that starts with `0xE4` but is not the tag, a known version of the wrong length, and a version that never existed.
- `transactions`: `getTransaction`-shaped cases for the walker. These include an event from another program, an event with another first account, the tag at the top level, the tag called by another program, an event in a failed transaction, and lookup-table accounts. They are written with the walker, in the SDK (`packages/sdk/src/events.ts`), whose input types decide their shape.

## Alternatives

| Option | For | Against | Verdict |
|---|---|---|---|
| **(b) `sol_log_data`** | About 440 CU plus the handler cheaper per event (505 against 947 plus the handler, for `Action`). No extra accounts or bytes. Anchor's `EventParser` reads it, and `logsSubscribe` carries it. | Logs are capped at 10,000 bytes per transaction by default, the cap is set per node, and they truncate silently. An action can then land with its record lost. Ballast's line comes last in its instruction, after Kamino's and Phoenix's output, whose volume is unmeasured. Safe parsing must rebuild the invoke stack and give up the whole transaction on truncation. | Rejected. Losing the record of a money move costs more than a few hundred CU and one account. |
| **Both (a) and (b)** | Readers of logs and readers of inner instructions are both served. | Twice the cost. Two sources that disagree whenever logs truncate. | Rejected. |
| **Return data** | No extra account. | At most 1,024 bytes, overwritten by the next CPI that sets it (`docs/research/phoenix.md` 4.2), so a transaction keeps only the last value (inferred). Hawkeye's `ViewMargin` already uses it. | Rejected. |
| **An event account or ring buffer** | Readable with `getAccountInfo`, without transaction history. | Rent and a write per event. A shared buffer serializes all users, and a buffer per user costs rent per user. A slow reader loses overwritten entries, and history still needs transactions. | Rejected. |
| **Phoenix-style batches (`Log` and `LogEventLengths`)** | One CPI for many events. | Ballast emits one or two events per instruction. A length table and a batch header would add complexity for nothing. | Rejected. Revisit if one instruction must emit many events. |
| **Signing with the `BallastAccount` PDA instead of a dedicated authority** | One account fewer. | The CPI would carry `BallastAccount` and its 1,024 bytes (4 CU more, and a sync on return). The handler would have to check the PDA's derivation. The PDA that signs venue calls would also sign events. And readers lose a single constant to match. | Rejected. |
| **A CPI into a no-op program (SPL Noop)** (inferred, not researched here) | No PDA. | Anyone can call a no-op program with any data, so authenticity rests entirely on readers checking the caller. It also adds another program account and a dependency on that program. | Rejected. |
| **Our own tag instead of Anchor's** | No apparent link to Anchor. | Nothing is gained. Anchor's tag and discriminator rule let IDL-driven tools recognize the events if we publish an IDL. | Rejected. |
| **Anchor 2.0's event macros** | Tested code with the same format. | They run on Pinocchio 0.11, and ADR 0004 pins 0.9.3. | Rejected while ADR 0004 stands. The format is the same, so a later move keeps the events (inferred). |
| **No events: history from balances and account diffs** | No program cost. | It loses the "why" and the health the program saw. Rebuilding venue math off chain is what ADR 0002 avoids. | Rejected. |

## Consequences

- **Easier:**
  - Logs cannot truncate events, and an action cannot land without its event.
  - One constant account and one tag identify every event.
  - Any provider that stores transaction metadata serves events, Helius in bulk.
  - Anchor-format tools can decode the events from an IDL. Whether Helius's catalog would take ours is not checked.
- **Harder:**
  - Every instruction that emits carries two more accounts. Every transaction that emits uses one more account lock (of 64) and one more trace entry per event (of 64).
  - The TypeScript reader is ours: Anchor's reads only logs.
  - Readers that use only logs, `logsSubscribe` included, see nothing.
- **Tests:**
  - **Each instruction's event, on the host.** `TestEnv` records the event's data. Tests compare it with the expected event, and check that a refused instruction emits nothing.
  - **Forged events, on the host.** The event path fails each time when called:
    - with the authority not signing;
    - with another account first;
    - with no accounts or with two;
    - from the top level.

    Data that starts with `0xE4` but is not the tag fails. The walker rejects every forged shape in the vectors.
  - **Decoding.** The vectors, in Rust and in TypeScript.
  - **On the fork, for each instruction:**
    - the event appears as an inner instruction at the expected height, with the expected bytes;
    - another program calling the event path by CPI fails;
    - each composite transaction with its events still fits in 64 accounts, 64 trace entries and 1,232 bytes;
    - with LiteSVM's log limit set small, every event is still there.
  - **CU, once the SBF toolchain exists.** Measure each instruction that emits, with and without its event, and record the result in the compute reference (`docs/reference/compute.md`) next to the formula's 946 + ⌊(8 + N)/250⌋. Record each composite transaction's log volume as well.
- **Revisit if:**
  - a needed transaction runs out of account locks or trace entries because of the event, and splitting it is worse than giving the event up;
  - a measured event costs far more than the formula, say over 2,000 CU;
  - we move to v1 transactions, where the authority costs 32 bytes and one of the 64 addresses;
  - Anchor changes its tag, or the ecosystem settles on another convention;
  - a provider we depend on stops returning inner instructions.

## Refinements

- **2026-12-05, events on the SBF build** (Cost; Consequences, "On the fork" and "CU, once the SBF toolchain exists"). The SBF toolchain exists (ADR 0004, Refinements), and the fork runs the program's build. Its tests take each event from a successful transaction's inner instructions, an instruction of Ballast's with the event authority alone and data that starts with the tag, and check its discriminator, version, account and `seq` (`fork/tests/deployed/client.rs` `events`, `decode`). The owner's settings and withdrawals emit there (`fork/tests/deployed/lifecycle.rs`), and so do the remedies and `finish_withdrawal` (`fork/tests/deployed/autopilot.rs`), each transaction as its sender sends it and within a packet (`docs/reference/compute.md`). Not measured or tested yet: an event's own cost, since the fork measures each instruction whole, not with and without its event, so the handler's term above stays unmeasured; the log volume of a composite transaction; another program calling the event path by CPI; and LiteSVM's log limit set small.
- **2026-12-05, an event's cost, the logs and the event path on the fork** (Cost; Alternatives, (b); Consequences). `fork/tests/deployed/budget.rs` measures each instruction's events from the runtime's log of each call: 946 on entry, one unit per 250 bytes of its data, and the handler as the runtime logged it, 66 units (`docs/reference/compute.md`, "Events, compute units"). An event costs 1,012 units, and the remedies' `Protected` 1,013 for its bytes; `reduce_trading`'s four, 4,049 of its 757,314. The "handler" term of Cost is those 66 units; what the caller spends encoding stays inside the instruction's own units, unmeasured apart. The logs ("Logs, bytes"): the remedies' transactions log 8,808 to 8,891 bytes of the 10,000 a validator keeps by default, `finish_withdrawal`'s 6,939, so (b)'s risk is real: a node that keeps less, or a venue that logs more, would cut a record in logs. `fork/tests/deployed/events.rs` `every_event_survives_logs_cut_short`: with LiteSVM's limit set to 1,000 bytes, `reduce_trading`'s logs are cut and its four events are the same bytes as without the limit. `the_event_path_takes_no_call_but_the_programs_own`: at the top level, on the SBF build, the authority unsigned (`MissingSignature`), another signer in its place (`WrongAddress`) and data that only begins like the tag (`UnknownInstruction`) are refused. Not tested: another program calling the event path by CPI, which would need a program of its own deployed on the fork; it cannot sign for the authority either, so it meets the same check.
- **2026-12-06, on mainnet** (Envelope, "Until the first mainnet deploy"; Event authority). The program is deployed (`docs/ops/mainnet-launch.md`), so the v1 layouts are fixed: a change from now on follows Versioning. The deploy key replaced the placeholder ID in `0230d45`, and with it the event authority's constants: `9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh` under `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp`.
