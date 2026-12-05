# 0011. Fuzzing instruction sequences: proptest on the host now, the fork after the SBF build

- Status: accepted
- Date: 2026-12-04

## Context

Plan 3.5 asks for random sequences of instructions, with every invariant checked after each step, and leaves the tool to the stack and an ADR. Phase 3 is done when a long run finds no violation. The fuzzing runs nightly, a long run comes before a release, and a failure blocks the release (`ballast-plan.md`, "Стратегия тестирования"). Facts that decide the tool:

- **The program runs on the host today, not on the runtime.** Its SBF build waits for the toolchain the owner has not yet allowed to download. The host harness (`programs/ballast/tests/common/mod.rs`) runs the real entrypoint and every instruction natively, with SPL Token and the System program modelled. A CPI to a venue does nothing there; Hawkeye's return data is queued by the test; events are kept even when the instruction fails.
- **LiteSVM and Mollusk run a program from its SBF build.** The fork (ADR 0003) loads the venues' mainnet binaries into LiteSVM, so it waits for the same build.
- **The stack already fuzzes with proptest.** `ballast-math`'s properties run on every commit and a million cases each in `make stress`, on the pinned stable toolchain (1.100.1).
- **Most of what the autopilot decides comes from outside the program.** What a remedy does depends on what klend's obligation and Hawkeye's views show. On the host those are whatever the test puts there. So the venues can be modelled as an adversary: a venue that misreports, or does other than it was asked, must not break an invariant either.
- **The program has 23 instructions.** Three create the account and open its venues; the other 20 run on an account with both venues open. Two of those, `repay_lending` and `return_excess`, never complete on the host: their withdrawal from Phoenix does nothing there, and they refuse a withdrawal the venue neither paid nor queued.

## Decision

- **proptest sequences on the host harness**, `programs/ballast/tests/sequences.rs`. A case is a starting state and up to 32 steps:
  - **the starting state** is one a real account can reach, both venues open: settings in force in any mode, a riskier change waiting or not, a withdrawal the autopilot asked for (queued, paid into one of the account's token accounts, or dropped, and a missed payout noted or not), tokens in the account's token accounts and the owner's, lamports above the rent;
  - **an instruction step** is any of the 20, signed by the owner, a keeper or a stranger; sometimes with one account replaced by a stranger's wallet, or stripped of its signature or its writability; a permissionless one alone, after a Compute Budget instruction, after Lighthouse's, or after another program's;
  - **a world step** moves time (slots and seconds), the lending venue's values (debt, collateral, a refresh that missed the slot, prices that failed a check), the trader's equity, margin and positions, the index prices' age; Phoenix's crank pays the queued request into one of the account's wrapped USDC accounts, or drops it; anyone sends tokens or lamports.
- **The venues are an adversary.** Before an instruction and after it, the venues show what the step drew: values a venue that keeps its contract would show (a reduction fills, a top-up adds equity), or any others (a reduction that grows a position, a top-up that loses equity). The invariants must hold either way.
- **The checks are the world's, not the program's.** An instruction that fails leaves the world as it was, as the runtime undoes the transaction. After one that succeeds, the test checks, from the values it drew and the accounts it holds:
  - INV-1, INV-2: tokens leave only the account's token accounts and reach only the account's or, by an owner instruction, the owner's; lamports reach only the account or the owner; per mint and in lamports nothing appears or vanishes; the account keeps its rent;
  - INV-3: a remedy runs only in `Protect`, only as the rule decides from the drawn values, within the lending envelope, leaves its venue healthier and grows no position; `finish_withdrawal` clears a record only with the payout or after the window, and notes a missed payout once; no permissionless instruction touches the settings but `apply_settings`; an instruction of the autopilot never runs after another program's, nor a remedy after Lighthouse's (the composition guard, T-29, T-86);
  - INV-4, the postconditions: a success under any drawn venue values means the checks above held;
  - the envelope of ADR 0008: the owner's `borrow`, `withdraw_collateral`, `withdraw_margin` and `place_order` leave their venue within the settings in force;
  - INV-6, INV-9: the account's address, owner, number, bump and pinned venues never change; an account passed read-only is left as it was; an owner instruction ran with the owner's signature;
  - INV-7, the delay's rule whole: `update_settings` puts a change that adds no risk in force at once and cancels a pending one, and schedules a riskier one for after the delay, leaving the settings in force as they were; `apply_settings` puts in force what was pending, once due, and clears it; no other instruction touches either;
  - events: each about the account, at the instruction's slot and time, numbered on from its count.
- **Two probes from every state a step reaches.** INV-8: the owner takes every token and every lamport above the rent out, each step its own transaction, whatever the mode, the pending settings, the venues or a pending withdrawal. Liveness of a withdrawal record: once Phoenix dropped its request, `finish_withdrawal` clears it within the window.
- **The generators are checked too.** `sequences_reach_every_success` runs 200 fixed sequences and requires at least 5 successes of each of the 18 instructions the host can complete; otherwise the sequences would prove less than they seem to.
- **Shrinking keeps a failure short.** Every step is valid in any state: one the state refuses is a failed instruction that changes nothing. So proptest removes steps freely, and the minimal failing input it prints is usually a few steps.
- **How long it runs.** Every `make rust-check`: 64 sequences plus the 200 fixed ones, about 15 seconds unoptimized. In CI's `make stress`, on every pull request and push to `main`: 10,000 sequences, optimized. Each night, `make fuzz` in `.github/workflows/fuzz.yml`: 200,000 sequences no run drew before. Before a release: `make fuzz FUZZ_SEQUENCES=2000000`. A failure's seed goes into `programs/ballast/tests/sequences.proptest-regressions`, committed, so every later run tries it first.
- **The checks are themselves tested by mutation.** Each check of the program that guards an invariant is broken in turn, a condition made always true or a bound moved, and a run of a thousand sequences must fail. A mutation that survives means a check the sequences never reach, or a change the oracles do not see: the generators are widened, or the oracle sharpened, until it fails. `make mutants` (`scripts/mutants.py`) runs them, in about ten minutes, before a release and whenever a check is added; the outcome goes to the journal.
- **After the SBF build, the same sequences run on the fork.** The program's SBF build and the venues' mainnet binaries in LiteSVM (ADR 0003): the venues act for real, the world steps become the fork's cheats (prices, time, the crank). Slower: thousands of sequences a night are expected, not hundreds of thousands. It adds what the host can't show (below).

## Alternatives

- **cargo-fuzz (libFuzzer), honggfuzz, AFL.** Coverage guidance finds deep paths in parsers. They need a nightly toolchain and sanitizers next to the pinned stable one, and their byte input decodes into the same typed steps (`arbitrary`) that proptest generates directly. The program's hard states come from the venues' values, which typed generators reach by construction. Revisit if coverage shows branches the generators can't reach.
- **Trident.** A Solana fuzzer with flows and invariants, built around Anchor's IDL and its own SVM. The program is Pinocchio without an IDL, its venues need mainnet binaries, and it would need the SBF build anyway. Revisit with the fork run.
- **proptest-state-machine.** A reference model drives which transitions are generated. Here every step is valid in any state, so a plain `Vec<Step>` shrinks as well, without another dependency.
- **LiteSVM or Mollusk now.** Both run the program's SBF build: they wait for it.
- **Invariant checks inside the program, as debug assertions.** They would share the program's reading of the venues, the thing the fuzzer must doubt. Rejected.

## Consequences

- The oracles of the remedies restate the rule independently and coarsely: a remedy only where the rule's precondition holds, its venue healthier after, no position grown. The amounts are proven elsewhere: the rule's properties on the model (`crates/ballast-math/tests/properties.rs`), the decision's vectors on the venues' bytes (`programs/ballast/vectors/decisions.json`). A change of the rule changes both the program and the oracle.
- A check the program adds needs a mutation of its own in `scripts/mutants.py`, and an oracle in the sequences if they can't see it fail.
- What the host can't show, left for the fork: the amounts the venues move in a CPI and their refusals; the second step of a repayment; compute and the transaction's size; the runtime's own account rules, which the harness models (duplicates, privileges, rollback).
- The liveness probe assumes that anyone can create the account's associated token accounts again after the owner closed them (AS-13): `finish_withdrawal` needs them, and the associated token program's `CreateIdempotent` is allowed in a remedy's transaction (T-29).
- The nightly run is the only scheduled job besides the fork's; it uses the same actions as CI.
