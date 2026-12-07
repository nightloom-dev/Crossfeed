# Audit package

For the auditors of Ballast's on-chain program: what to audit, how it is built, what must always hold, what we fear most, how to run every test, and what is not done.

- Status: ready to hand over once the team names the commit (§9). No external audit has been done yet; the one review so far is the internal one (`docs/security/review.md`). The program is on mainnet since 2026-12-06, under one upgrade key and from a local build (§7, the first two limits).
- Date: 2026-12-07. The line counts in §2 are as of `ee12ea0`; check them and the test counts again at the audited commit.

## 1. What Ballast is

A user's money stays in one account that only they own. The account holds a position on Kamino Lend (JLP collateral, USDC debt) and a perpetuals trader on Phoenix, both owned by the account's PDA. The autopilot moves USDC between the two venues and reduces positions, to keep both venues away from liquidation within bands the owner sets.

Anyone may call the autopilot's instructions. They take no arguments: the decision rule, run on the venues' own health, decides what each may do, and each checks its effect before it returns. There is no shared vault, no oracle of our own and no admin key over money.

## 2. Scope

### In scope

| Path | What | Lines |
|---|---|---|
| `programs/ballast/src/` | The program: entrypoint, account checks, state, 23 instructions and the event path, the Kamino and Phoenix adapters | About 9,100 |
| `crates/ballast-math/src/` | The decision rule and the health math the program runs (`decide`, `health`, `settings`, `units`, `simulate`) | About 680 |

Lines are counted without blank lines, comments and items under `#[cfg(test)]`. Of the program's lines:
- about 5,300 are the venue adapters: account readers, instruction encoders, CPI wrappers, the decision's reads, Phoenix's withdrawal queue;
- about 1,500 are the instructions;
- the rest are events, state, instruction parsing, account checks and the composition guard.

**The program's dependencies**, pinned exactly (ADR 0004):
- `pinocchio` 0.9.3 and `pinocchio-pubkey` 0.3.0: no Anchor;
- `phoenix-rise-ix` 0.15.0 with `cpi`: Phoenix's own instruction builders;
- `bytemuck`;
- `ballast-math`, in scope.

Kamino's instructions are encoded by our own code. The tests check those encoders against `klend-interface` at klend's deployed revision `686913e`. That crate is BUSL-1.1, so it is used in tests only.

### Out of scope

- **The venues:** klend, Kamino Farms, Scope; Phoenix's Eternal, Hawkeye, Ember and Flight; Jupiter Perps; the SPL programs. We trust their code to behave as researched (threat model §3; `docs/research/`).
- **What runs off the chain:** the SDK, the web app, the notifier, the keeper (`apps/keeper/`) and the close-all CLI (`scripts/close-all/`). The program trusts none of them (threat model §1.1). A look at the keeper and the CLI is welcome but second: the keeper can call only what anyone may, and the CLI is the owner's way out (INV-8).
- **The fork harness and the backtests** (`fork/`, `crates/ballast-backtest/`): test tools (threat model §7.2).

## 3. How it is built

**The account.**
- One per owner and index: a PDA from `[b"account", owner, index]`, where the index is a little-endian `u16`. The canonical bump is checked at creation and stored.
- 1,024 bytes: discriminator `BLST_ACC`, a version, the owner, the index and the bump.
- The settings in force, and a riskier change waiting its delay.
- One slot per venue role, pinned when the venue opens (ADR 0006).
- The autopilot's pending Phoenix withdrawal.
- The events' counter.
- Reserved bytes that read as zero.

Layout: `docs/reference/accounts.md`.

**The instructions.**

| Tag | Instruction | Who |
|---|---|---|
| 0x00 | `create_account` | Owner |
| 0x01, 0x02 | `open_kamino`, `open_phoenix` | Owner |
| 0x10 | `update_settings` | Owner |
| 0x20 to 0x23 | `deposit_collateral`, `withdraw_collateral`, `borrow`, `repay` | Owner |
| 0x28 to 0x2D | `deposit_margin`, `withdraw_margin`, `claim_margin`, `place_order`, `reduce_position`, `cancel_orders` | Owner |
| 0x30 to 0x32 | `withdraw_tokens`, `close_token_account`, `withdraw_lamports` | Owner |
| 0x40 | `apply_settings` | Anyone |
| 0x41 to 0x45 | `top_up_trading`, `repay_lending`, `return_excess`, `reduce_trading`, `finish_withdrawal` | Anyone |
| `events::TAG`, 8 bytes from 0xE4 | The event path, as Anchor's `EVENT_IX_TAG`: succeeds only when signed by the event authority, `[b"__event_authority"]`, so only from this program (ADR 0005) | This program |

Accounts, arguments and checks of each: `docs/reference/instructions.md`. Errors: `docs/reference/errors.md`. Events: `docs/reference/events.md`. What each costs on the SBF build, in compute units and in the bytes of its transaction: `docs/reference/compute.md`.

**The owner's instructions** (ADR 0008).
- The owner the account stores must sign.
- An operation that adds risk must leave its venue within the settings in force: the lending and trading envelopes.
- An operation that takes risk away reads no health, so it runs whatever the health.
- Tokens and lamports leave only to the owner.

**The autopilot's instructions** (ADR 0009).
- `apply_settings` puts the owner's pending change in force once its delay has passed.
- The five remedies take no arguments. The caller's one choice is `finish_withdrawal`'s payout source, which may be any wrapped-USDC account of the PDA's (review R2). Each remedy runs the rule on both venues' fresh health and acts only as it decides. Each then checks its effect: the protected venue is healthier, no position grew, money stayed in the account (INV-4).
- A remedy must be the transaction's top-level instruction. Beside it, only what a keeper needs may run: the composition guard, which reads the instructions sysvar (`guard.rs`, `transaction.rs`). Beside `finish_withdrawal` alone, Lighthouse's assertions, which wallets add, may run too: nobody can upgrade Lighthouse (ADR 0009, refinement of 2026-12-05; T-86).
- A Phoenix withdrawal may queue. The remedy then records it, and `finish_withdrawal` completes it when the payout lands. If no payout comes, the record clears 150 slots after the miss (`PAYOUT_WINDOW_SLOTS`; ADR 0009).

**The venues.**
- The PDA signs every CPI.
- Program IDs are constants, and the venues' accounts are pinned when a venue opens.
- Every token flow is measured on the token account, before and after the CPI.
- klend is refreshed in the same slot. Phoenix's health is read from Hawkeye's views.

What each adapter reads and sends: `docs/reference/venues.md`.

**Settings.** A change toward risk waits `SETTINGS_DELAY_SECONDS`, one hour. A change toward safety applies at once (`ballast-math` `is_risk_increase_to`).

**The decision rule.** Its code is `crates/ballast-math/src/decide.rs`, whose header gives it in plain words; what each venue's read gives it is in `docs/reference/venues.md`, "A decision's read". Golden vectors pin it for every client: `crates/ballast-math/vectors/decisions.json`, `programs/ballast/vectors/*.json`.

**The decisions behind it:**

| ADR | Decides |
|---|---|
| 0004 | Pinocchio, at the version Phoenix's CPI crate uses |
| 0005 | Events: a self-CPI signed by the event authority, in Anchor's wire format |
| 0006 | One slot per venue role; each adapter owns its configuration |
| 0008 | The owner's instructions: where tokens go, which accounts, what is checked |
| 0009 | The autopilot: one instruction per remedy, the rule as precondition, the composition guard, the withdrawal record |
| 0011 | Fuzzing instruction sequences on the host |
| 0012, 0013 | The keeper and the close-all CLI: off-chain, but they show how the program is driven |
| 0014 | Upgrades: a multisig with a time lock, from a verifiable build (proposed) |
| 0015 | The closed beta: limits on deposits, an invitation key, the canary (proposed; the program's part is not built) |
| 0016 | Model checking of `ballast-math`'s arithmetic with Kani |

## 4. Invariants

No version may break them, the one on mainnet included.

| | Invariant | Where it holds | What tests it |
|---|---|---|---|
| INV-1 | Each user's money is in their own account. There is no shared vault, pool or token account | The PDA per owner and index; the venues' accounts and the token accounts are the PDA's | `tests/sequences.rs`: per mint and in lamports, nothing appears or vanishes, and tokens leave only the account's token accounts |
| INV-2 | Withdrawals go only to the owner | `withdraw_tokens`, `withdraw_lamports`, `close_token_account` | `tests/tokens.rs`; `tests/sequences.rs` |
| INV-3 | Permissionless instructions only reduce risk: they move funds between the venues inside the account and reduce positions, and never withdraw, grow a position, borrow beyond the cap or change settings | The remedies take no argument; the rule is their precondition; the guard | `tests/autopilot.rs`, `tests/reduce_trading.rs`, `tests/finish_withdrawal.rs`, `tests/griefing.rs`; `tests/sequences.rs` |
| INV-4 | A permissionless instruction checks its result, and fails if the result is wrong | Each remedy's postconditions | The same; and the mutants `top-up-not-healthier` and `reduce-grows` are caught |
| INV-5 | No oracle of our own: prices and health are the venues'. Where they differ, the more conservative value decides | klend's refreshed reserves and Hawkeye's views | `tests/autopilot.rs` `a_top_up_reads_only_fresh_health`. What "more conservative" means across two venues is open (threat model T-35, §8) |
| INV-6 | No admin key over money, no global configuration; allowed programs and markets are constants or pinned at creation by the owner | No global account; constant program IDs; pinned slots; the entrypoint refuses any program ID but its own | `tests/every_instruction.rs`; `tests/open_venues.rs`; `tests/sequences.rs` |
| INV-7 | A change toward risk waits; a change toward safety applies at once | `update_settings`, `apply_settings` | `tests/settings.rs`; the mutants `apply-early`, `apply-keeps-pending` and `riskier-at-once` are caught |
| INV-8 | Close-all works without our server | The last steps, `withdraw_tokens`, `close_token_account` and `withdraw_lamports`, read neither the mode nor the venues; `finish_withdrawal` runs in every mode | `tests/tokens.rs` `funds_come_out_whatever_the_mode_and_the_venues`; `tests/sequences.rs`: from every state a step reaches, the owner takes everything out; `scripts/close-all/`; on the fork, close-all's steps through the SBF build, from debt and shorts on three markets to the owner's wallet, in five transactions (`fork/tests/deployed/exit.rs`) |
| INV-9 | The account's seeds never change | Only `initialize` writes the owner, the index and the bump | `tests/create_account.rs`; `tests/sequences.rs` |

Test paths are under `programs/ballast/`. `tests/sequences.rs` says at its top which checks stand for which invariant. The threat model's attack-test matrix (§9) lists, for each instruction, the attacks run against it and their tests.

## 5. Threats

`docs/security/threat-model.md`: assets, actors and their trust, trust boundaries, 87 threats with their mitigations, tests and status, assumptions, accepted risks, open decisions.

The five ranked highest (its §5.0):
1. **T-59: our upgrade key.** One key the team holds, with no time lock, since the deployment of 2026-12-06 (`docs/ops/mainnet-launch.md`). ADR 0014 proposes a multisig with a time lock.
2. **T-36 with T-41, T-44: the venue refuses the remedy** in the sharp moves the product is for. Built for Kamino: the rule reads what a borrow can really take, and on the fork a USDC reserve that others have lent out turns a top-up into a reduction (`a_dry_usdc_reserve_turns_a_top_up_into_a_reduction`). Phoenix's freeze and its exchange's halt are not read yet (threat model §8); the fork shows what they cost (`fork/tests/deployed/capabilities.rs`, `fork/tests/deployed/outages.rs`; ADR 0009, Refinements, "a trader Phoenix stopped" and "stale prices and a halted exchange"). On stale prices each venue refuses what needs them, whole; on stale Kamino prices the rule protects Phoenix alone, and on a stale Phoenix mark no remedy can read the trader, nor can a liquidator act.
3. **T-30 with T-27, T-29, T-31: the caller controls the rest of its transaction.** The composition guard keeps flash loans and trades out of a remedy's transaction. Bundles remain an accepted risk.
4. **T-57 with T-55: what a phished owner signs.** INV-2 limits where money goes, not what the owner signs. The trading envelope bounds one order's loss.
5. **T-42: Phoenix's withdrawal queue.** It drives the withdrawal record and `finish_withdrawal`.

Our own internal review, by a 25-item checklist, is `docs/security/review.md`. It found nothing critical, high or medium. One low finding, F1 (a top-up's rounding), was fixed in `458d98c`.

## 6. Where we would look hardest

Our guesses, by where a bug would cost most and our tests reach least:

1. **What the program passes to the venues unchecked**, trusting them to check it: Scope's prices, the reserves' oracles, the obligation's farm user state (review §3.1, R1, R10).
2. **The CPI account lists:** a substituted venue account, program, mint or token account (threat model §5.1). This includes the Phoenix wrappers, which take a program from an account checked by address.
3. **The composition guard:** the instructions sysvar's parser (`transaction.rs`), and what it lets beside a remedy, Lighthouse beside `finish_withdrawal` included (T-29 to T-33, T-86).
4. **The arithmetic of the reads:** klend's fixed-point values with 60 fractional bits, Phoenix's lots and ticks, and the direction of every rounding (R17, T-79). F1 was here.
5. **Phoenix's withdrawal path:** the record, the narrow check of a queued request, `finish_withdrawal`'s payout source and its window (T-42; review A-1, C-3).
6. **The settings' classification:** what `is_risk_increase_to` counts as riskier, and a pending change racing a new one (T-53, T-55).
7. **The envelopes:** an owner's order or margin withdrawal at the band's edge (T-57).
8. **Events:** the self-CPI path and its authority (T-73).
9. **Layouts and versions:** klend's reserve version is parsed but not compared (review A-2, T-40); migrations to come (T-62).

## 7. Known limits

Read these before quoting.

1. **The tests run on the host and on a fork of mainnet, not on a cluster.** `make sbf` builds the program for SBF, and the fork runs that build in LiteSVM, beside mainnet's klend and Phoenix binaries and their state from a mainnet snapshot. The program is deployed on mainnet since 2026-12-06 (`docs/ops/mainnet-launch.md`), but no test runs against a cluster, and it has not been deployed to devnet. What runs:
   - *The host harness* (`programs/ballast/tests/common/mod.rs`) runs the program whole. It models SPL Token, the System program and the privileges a CPI passes. A CPI to a venue does nothing there; the venues' accounts are fixtures, or the fuzzer's adversary.
   - *The fork tests of the adapters* (`fork/tests/program_*.rs`) run the adapters' encoders at the top level against mainnet's klend and Phoenix, with a keypair standing in for the PDA.
   - *The fork tests of the SBF build* (`fork/tests/deployed/`) run every instruction through the program, its CPIs into the venues' mainnet binaries signed by the PDA, each transaction as its sender's client builds it. The scenarios run two accounts side by side through crashes and rallies, one protected by the autopilot (`scenarios.rs`). `budget.rs` measures what each instruction costs, in compute units and in its transaction's bytes, and writes `docs/reference/compute.md` (review R25). `make fork-test` builds the program and runs them; CI runs it nightly on a fresh snapshot (`fork.yml`).

   What the fork does not show: a snapshot ages, and the venues change after it, which the nightly run on a fresh snapshot only catches up with once a day; LiteSVM is not a validator, so what a cluster adds, such as contention for accounts, priority fees and landing times, is not tested; nothing has been rehearsed on devnet. And some venue behaviours the verdicts lean on have no fork test yet: klend's checks of what the program passes it unchecked (review §3.1).
2. **The deployed bytes are not a verifiable build.** The program's ID is fixed, `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp`, and the program refuses to run under another (T-61). What runs on mainnet was built locally with `make sbf` and compared with a dump of the program; no verifiable build or on-chain verification exists yet (`docs/ops/mainnet-launch.md`).
3. **Not built:**
   - a guardian (T-63);
   - an instruction for `ReduceLending` (T-50);
   - instructions that close the Ballast account, Phoenix's trader or Kamino's user metadata (`scripts/close-all/README.md`, "What stays");
   - reading Phoenix's freeze in the rule (ADR 0009);
   - a price band for the owner's orders (T-57);
   - the beta's limits on deposits and its invitation gate (ADR 0015).
4. **Upgrades:** one key the team holds can upgrade the program at once (T-59). A multisig with a time lock is proposed in ADR 0014, not in force. Its shortest time lock, 24 hours, outlasts the worst exit the venues bound, measured on the fork: five or six transactions, and at most 5.3 hours in Phoenix's queue on the snapshot. A frozen trader's margin, and a request ahead in Phoenix's queue that no one cranks, are bounded by no time lock (T-60).
5. **The review's other findings:**
   - A-1, C-2 and C-3 are accepted, with their reasons (threat model §7.1);
   - A-2 is open: whether klend raises a reserve's `version` with its layout is not known;
   - B-1 is resolved: the owner's `withdraw_margin` reads Phoenix's queue as the remedies do, and refuses a withdrawal Phoenix neither paid nor queued (`WithdrawalNotQueued`);
   - A-3 is corrected; A-4 and B-2 are informational.
6. **Open decisions** that bear on the code (threat model §8): a guardian; venue availability as an input to the rule; Kamino's price flags per action; `ReduceLending` and the proportional reduction; guardrails on owner trading; allowed markets; what INV-5 means; Flight in permissionless paths; swaps in owner paths; the closed beta.
7. **Handled off the chain:** on books a fast move left crossed, `reduce_trading` pays for the uncrossing and can run out of compute (T-87). The program does not uncross. The keeper and the close-all CLI send Phoenix's uncross crank in transactions of their own when a reduction's simulation runs out of compute, then try the reduction again (ADR 0012 and ADR 0013, Refinements). A book crossed again faster than the cranks clear it keeps the reduction out meanwhile.

## 8. How to run it

**Needs:**
- `rustup`: the toolchain in `rust-toolchain.toml` (1.100.1) installs itself;
- Python 3, for the mutants, the coverage gate, the fork's snapshot and the SBF tools;
- an RPC for the fork: Solana's public one by default, or `BALLAST_FORK_RPC`.

Node 22 and pnpm are needed only for the TypeScript side of `make check`.

| Command | What it runs |
|---|---|
| `cargo test --package ballast-program --package ballast-math --locked` | The program's and the rule's tests on the host: 645 on 2026-12-07, under a minute once built |
| `make check` | Formatting, clippy with warnings as errors, and every Rust and TypeScript test |
| `make stress` | A million cases for each property of the rule; 10,000 random instruction sequences |
| `make fuzz FUZZ_SEQUENCES=1000000` | The long run of random sequences, every invariant checked after each step. A million ran in 74 minutes on `3d216b2`, before the fix of F1, and found no violation |
| `make mutants` | Breaks each of 18 checks of the program in turn: the sequences must catch every one. About ten minutes |
| `make coverage` | The rule's coverage gate (needs `cargo-llvm-cov`) |
| `make kani` | Proves `ballast-math`'s Kani harnesses (ADR 0016; Linux x86-64) |
| `make fork` | Fetches a fresh mainnet snapshot, then builds the program for SBF (`make sbf`, Linux x86-64: `scripts/toolchains.py` downloads Solana's tools and checks their hashes) and runs the fork tests on it, those of the SBF build among them. The snapshot is never committed |
| `make vectors` | Rewrites the golden vectors and the references after an intended change; the diff is the review |

**CI**, on every pull request and every push to `main` (`.github/workflows/ci.yml`):
- the Rust and TypeScript checks of `make check`;
- the program's SBF build (`make sbf`);
- `make stress` and the coverage gate;
- the keeper's image;
- `cargo deny` over advisories, bans and sources.

**Nightly:** 200,000 new sequences (`fuzz.yml`), and the fork on a fresh snapshot (`fork.yml`), with the end-to-end run (`make e2e`) and the long run of sequences on the SBF build (`make fork-fuzz`). The fork and the end-to-end run also run on pull requests, from the latest cached snapshot. Kani runs on changes to `ballast-math` (`kani.yml`).

## 9. What we ask of the audit

- **The commit.** A tag the team names. Findings refer to it, and the auditor reviews the fixes.
- **Each finding** comes back to us as an attack test that fails before its fix, and as a row in the threat model (its section 1.2).
- **The report is published.**
- **A bug bounty**, if the team starts one, takes the audit's scope.
- **Contacts and terms** are agreed with the team, outside this repository.
