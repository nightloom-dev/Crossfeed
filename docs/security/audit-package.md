# Audit package

For the auditors of Ballast's on-chain program (plan 10.2): what to audit, how it is built, what must always hold, what we fear most, how to run every test, and what is not done.

- Status: ready to hand over once the program builds for SBF (plan P-3.6, §7 below) and the human names the commit. The audit is the human's to arrange (plan 10.3).
- Date: 2026-12-05, at `ee12ea0`. Counts and statuses below are as of that commit; check them again at the audited one.
- Language: the product, technical and plan documents (`ballast.md`, `ballast-tech.md`, `ballast-plan.md`) are in Russian. Everything this package points to is in English: the ADRs, the threat model, the internal review, the references, the research, and the code's documentation.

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
- A Phoenix withdrawal may queue. The remedy then records it, and `finish_withdrawal` completes it when the payout lands. If no payout comes, the record clears 150 slots after the miss (`PAYOUT_WINDOW_SLOTS`; OD-14).

**The venues.**
- The PDA signs every CPI.
- Program IDs are constants, and the venues' accounts are pinned when a venue opens.
- Every token flow is measured on the token account, before and after the CPI.
- klend is refreshed in the same slot. Phoenix's health is read from Hawkeye's views.

What each adapter reads and sends: `docs/reference/venues.md`.

**Settings.** A change toward risk waits `SETTINGS_DELAY_SECONDS`, one hour. A change toward safety applies at once (`ballast-math` `is_risk_increase_to`).

**The decision rule.** `docs/decision-rule.md` gives it in plain words; its code is `crates/ballast-math/src/decide.rs`. Golden vectors pin it for every client: `crates/ballast-math/vectors/decisions.json`, `programs/ballast/vectors/*.json`.

**The decisions behind it:**

| ADR | Decides |
|---|---|
| 0004 | Pinocchio, at the version Phoenix's CPI crate uses |
| 0005 | Events: a self-CPI signed by the event authority, in Anchor's wire format |
| 0006 | One slot per venue role; each adapter owns its configuration |
| 0008 | The owner's instructions: where tokens go, which accounts, what is checked |
| 0009 | The autopilot: one instruction per remedy, the rule as precondition, the composition guard, the withdrawal record (proposed; part B reviewed the contract) |
| 0011 | Fuzzing instruction sequences on the host |
| 0012, 0013 | The keeper and the close-all CLI: off-chain, but they show how the program is driven |
| 0014 | Upgrades: a multisig with a time lock, from a verifiable build (proposed) |
| 0015 | The closed beta: limits on deposits, an invitation key, the canary (proposed; the program's part is not built) |

## 4. Invariants

From `ballast-tech.md` §2. No version may break them, the hackathon's included.

| | Invariant | Where it holds | What tests it |
|---|---|---|---|
| INV-1 | Each user's money is in their own account. There is no shared vault, pool or token account | The PDA per owner and index; the venues' accounts and the token accounts are the PDA's | `tests/sequences.rs`: per mint and in lamports, nothing appears or vanishes, and tokens leave only the account's token accounts |
| INV-2 | Withdrawals go only to the owner | `withdraw_tokens`, `withdraw_lamports`, `close_token_account` | `tests/tokens.rs`; `tests/sequences.rs` |
| INV-3 | Permissionless instructions only reduce risk: they move funds between the venues inside the account and reduce positions, and never withdraw, grow a position, borrow beyond the cap or change settings | The remedies take no argument; the rule is their precondition; the guard | `tests/autopilot.rs`, `tests/reduce_trading.rs`, `tests/finish_withdrawal.rs`, `tests/griefing.rs`; `tests/sequences.rs` |
| INV-4 | A permissionless instruction checks its result, and fails if the result is wrong | Each remedy's postconditions | The same; and the mutants `top-up-not-healthier` and `reduce-grows` are caught |
| INV-5 | No oracle of our own: prices and health are the venues'. Where they differ, the more conservative value decides | klend's refreshed reserves and Hawkeye's views | `tests/autopilot.rs` `a_top_up_reads_only_fresh_health`. What "more conservative" means across two venues is open (OD-16) |
| INV-6 | No admin key over money, no global configuration; allowed programs and markets are constants or pinned at creation by the owner | No global account; constant program IDs; pinned slots; the entrypoint refuses any program ID but its own | `tests/every_instruction.rs`; `tests/open_venues.rs`; `tests/sequences.rs` |
| INV-7 | A change toward risk waits; a change toward safety applies at once | `update_settings`, `apply_settings` | `tests/settings.rs`; the mutants `apply-early`, `apply-keeps-pending` and `riskier-at-once` are caught |
| INV-8 | Close-all works without our server | The last steps, `withdraw_tokens`, `close_token_account` and `withdraw_lamports`, read neither the mode nor the venues; `finish_withdrawal` runs in every mode | `tests/tokens.rs` `funds_come_out_whatever_the_mode_and_the_venues`; `tests/sequences.rs`: from every state a step reaches, the owner takes everything out; `scripts/close-all/` |
| INV-9 | The account's seeds never change | Only `initialize` writes the owner, the index and the bump | `tests/create_account.rs`; `tests/sequences.rs` |

Test paths are under `programs/ballast/`. `tests/sequences.rs` says at its top which checks stand for which invariant. The threat model's attack-test matrix (§9) lists, for each instruction, the attacks run against it and their tests.

## 5. Threats

`docs/security/threat-model.md`: assets, actors and their trust, trust boundaries, 87 threats with their mitigations, tests and status, assumptions, accepted risks, open decisions.

The five ranked highest (its §5.0):
1. **T-59: our upgrade key.** A team key with no time lock at the hackathon. ADR 0014 proposes the launch's.
2. **T-36 with T-41, T-44: the venue refuses the remedy** in the sharp moves the product is for. Built for Kamino: the rule reads what a borrow can really take. Phoenix's freeze is not read yet (OD-5).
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

1. **The program has never run in the Solana runtime.** The SBF toolchain is not yet allowed in our build environment (plan P-3.6). What runs instead:
   - *The host harness* (`programs/ballast/tests/common/mod.rs`) runs the program whole. It models SPL Token, the System program and the privileges a CPI passes. A CPI to a venue does nothing there; the venues' accounts are fixtures, or the fuzzer's adversary.
   - *The fork tests* (`fork/tests/program_*.rs`) run the adapters' encoders at the top level against mainnet's klend and Phoenix, with a keypair standing in for the PDA.
   
   Compute units and transaction sizes are unknown (review R25). So is what the venues do inside our CPIs (review §3.1). An audit before P-3.6 can cover the program's own logic, but not its CPIs as they run. We would audit in two passes, or after P-3.6.
2. **The program ID is a placeholder** until the human creates the key (T-61).
3. **Not built:**
   - a guardian (OD-2);
   - an instruction for `ReduceLending` (T-50, OD-8);
   - instructions that close the Ballast account, Phoenix's trader or Kamino's user metadata (`scripts/close-all/README.md`, "What stays");
   - reading Phoenix's freeze in the rule (ADR 0009);
   - a price band for the owner's orders (OD-12);
   - the beta's limits on deposits and its invitation gate (ADR 0015, OD-20).
   - the keeper's step that uncrosses Phoenix's books before a reduction: on books a fast move left crossed, `reduce_trading` pays for the uncrossing and can run out of compute (T-87).
4. **Upgrades:** the hackathon keeps a team key (T-59). The launch's mechanism is proposed in ADR 0014.
5. **The review's other findings:**
   - A-1, C-2 and C-3 are accepted, with their reasons (threat model §7.1);
   - A-2 and B-1 are open until the fork shows the venues' behaviour;
   - A-3 is corrected; A-4 and B-2 are informational.
6. **Open decisions** that bear on the code: OD-2, OD-5, OD-7, OD-8, OD-12, OD-13, OD-16, OD-17, OD-18, OD-20 (threat model §8).

## 8. How to run it

**Needs:**
- `rustup`: the toolchain in `rust-toolchain.toml` (1.100.1) installs itself;
- Python 3, for the mutants, the coverage gate and the fork's snapshot;
- an RPC for the fork: Solana's public one by default, or `BALLAST_FORK_RPC`.

Node 22 and pnpm are needed only for the TypeScript side of `make check`.

| Command | What it runs |
|---|---|
| `cargo test --package ballast-program --package ballast-math --locked` | The program's and the rule's tests on the host: 620 at `ee12ea0`, under a minute once built |
| `make check` | Formatting, clippy with warnings as errors, and every Rust and TypeScript test |
| `make stress` | A million cases for each property of the rule; 10,000 random instruction sequences |
| `make fuzz FUZZ_SEQUENCES=1000000` | The long run of random sequences, every invariant checked after each step. A million took 74 minutes and found no violation (journal, 2026-12-05) |
| `make mutants` | Breaks each of 18 checks of the program in turn: the sequences must catch every one. About ten minutes |
| `make coverage` | The rule's coverage gate (needs `cargo-llvm-cov`) |
| `make fork` | Fetches a fresh mainnet snapshot, then runs the fork tests on it. The snapshot is never committed |
| `make vectors` | Rewrites the golden vectors and the references after an intended change; the diff is the review |

**CI**, on every pull request and every push to `main` (`.github/workflows/ci.yml`):
- the Rust and TypeScript checks of `make check`;
- `make stress` and the coverage gate;
- the keeper's image;
- `cargo deny` over advisories, bans and sources.

**Nightly:** 200,000 new sequences (`fuzz.yml`), and the fork on a fresh snapshot (`fork.yml`). The fork also runs on pull requests, from the latest cached snapshot.

## 9. What we ask of the audit

- **The commit.** A tag the human names. Findings refer to it, and the auditor reviews the fixes (plan 10.3).
- **Each finding** comes back to us as an attack test that fails before its fix (plan §2.6), and as a row in the threat model.
- **The report is published.** That is the phase's criterion (plan, phase 10, "Готово, когда").
- **The bug bounty's scope** follows the audit's (plan 10.4, the human's).
- **Contacts and terms** are the human's.
