# 0014. Program upgrades: a multisig with a time lock, from a verifiable build

- Status: proposed, not in force. The program is on mainnet since 2026-12-06 with one key the team holds as its upgrade authority: no multisig, no time lock and no verifiable build yet (`docs/ops/mainnet-launch.md`; Refinements, "the first deployment"). Who holds the keys, the threshold and the time lock's length are still the team's to decide.
- Date: 2026-12-05

## Context

- **An upgrade can do anything.** The program owns every account and signs as every account's PDA on both venues. Whoever replaces its bytecode can move every user's funds. The product promises no admin key that moves money, and upgrades only with a delay, so that a user can close the account before an upgrade takes effect. That calls for a multisig with a time lock. The threat model (`docs/security/threat-model.md`) names the risks: T-59 (the upgrade key), T-60 (a time lock shorter than an exit), T-61 (bytecode that differs from the source), T-62 (a migration).
- **It must stay upgradeable.** The program reaches Kamino and Phoenix only by CPI, and so do the owner's own instructions, close-all's steps included (ADR 0008, ADR 0013). Phoenix upgrades about once a week through a Squads vault, 3 of 9, with no time lock (`docs/research/phoenix.md`, section 7). klend 1.28.1 changes accounts' optionality (`docs/research/kamino-jupiter.md` §0.2 B7). A venue's change can break our CPIs (T-39, T-40), and only an upgrade of ours mends them.
- **What an exit takes.** Owner instructions run in every mode. A full exit with the CLI is five transactions, minutes (ADR 0013). It can wait longer:
  - on Phoenix's withdrawal queue, which pays when the crank runs and the budget covers it (T-42);
  - on a venue's freeze (T-41), which no time lock covers;
  - on a crash that keeps collateral in while debt remains (`docs/research/kamino-jupiter.md` §0.2 B3).
- **When this was written** (2026-12-05), no deploy key existed and the program ID was a placeholder. The program built for SBF (`make sbf`), but none of this had run on a cluster. It is on mainnet since 2026-12-06 (Refinements).
- **The tools.**
  - *Squads v4.* A multisig's vault, a PDA, can hold a program's upgrade authority. Each multisig has a `time_lock`: the seconds that must pass between a transaction's approval and its execution ([Squads, accounts reference](https://docs.squads.so/main/development/reference/accounts)). Squads v4 was audited ([Neodyme's report](https://www.neodyme.io/reports/Squads-Multisig-v4.pdf)), and Phoenix and Raydium hold their programs with it. Raydium's time lock is 24 hours ([Raydium, admin and multisig](https://docs.raydium.io/security/admin-and-multisig)).
  - *Verified builds.* The Solana Verify CLI builds a program in a pinned Docker image, so that anyone can rebuild it and compare hashes with the deployed program ([Solana docs, verified builds](https://solana.com/docs/programs/verified-builds)). A verification PDA records the repository, the commit and the build's arguments. The program's upgrade authority writes it, through the multisig when it is one. OtterSec's service then rebuilds independently, and explorers show the result.

## Decision

### Who can upgrade

- **The upgrade authority is a Squads v4 vault.** A key holder deploys the program with the deploy key, on a hardware wallet. Before anyone but the team's canary (ADR 0015) deposits, they hand the authority to the vault, and check that the vault belongs to the multisig with the agreed members, threshold and time lock. After that the deploy key holds nothing.
- **The multisig is autonomous.** It has no config authority. A change of members, threshold or time lock is itself a transaction of the multisig, and waits its time lock.
- **Members.** At least three, and a threshold of at least two. Proposed: 3 of 5. Each key is on a hardware wallet, with a different person, never on a server or in CI. Who they are is the team's decision.
- **Nothing else is privileged.** The program keeps no global account, no fee and no admin instruction (T-64). A guardian, a key that could pause, is a separate decision (threat model T-63). This ADR neither adds one nor needs one.

### The time lock

- **Every transaction of the vault waits it**, not only upgrades. Shortening it waits the current one.
- **Its length must exceed the time to notice an upgrade and exit before it takes effect (T-60).** Proposed:
  - 72 hours from the public launch;
  - during the closed beta, while amounts are capped and users invited (ADR 0015), 24 hours, so a fix lands sooner;
  - never less than 24 hours.
- **Why these numbers:**
  - *Notice.* When an upgrade is approved, the notifier tells every subscribed owner its due time and how to exit; the web shows a banner; the status page lists it (asked of the notifier and the web below). An owner who looks once a day sees it within a day.
  - *Exit.* Measured on the fork (Refinements, "the exit on the fork"): five transactions, each confirmed in seconds, when Phoenix pays the margin at once; one more, and a few slots, when the margin waits in Phoenix's queue. Behind other requests it waits longer: a run that queued all of Phoenix's vault drains in 5.3 hours on the snapshot, under a quarter of the shortest time lock. 72 hours leave the rest for notice.
  - *Fixes wait as long.* No bug is fixed faster than the time lock. Against that: limits in the beta (ADR 0015), an audit (`docs/security/audit-package.md`), and a pause if a guardian is ever adopted.

### Verifiable build

- The deployed program is built only by `solana-verify build`, from a tag of this repository, in the CLI's Docker image pinned by digest. The executable's hash goes in the release notes and in the upgrade's proposal.
- CI builds the same tag the same way and must reproduce the hash. The SBF build exists (`make sbf`, ADR 0004's refinements); this job is next. The verifier's image carries its own toolchain, so CI needs no Solana CLI on the runner. Adopting it is the team's decision, as the SBF toolchain was.
- After a deployment, the program's hash on the chain must equal the recorded one. The verification PDA is written through the multisig, and the rebuild is submitted to OtterSec's service. The web links the verified build.

### An upgrade's path

`docs/ops/program-upgrade.md` is the runbook. In short:
1. **Ready.** The threat model is updated, attack tests are written, and the diff is audited. The SDK and the keeper read the new version; any change of the contract is reviewed with the SDK. Migration is tested.
2. **Built.** A tag, the verifiable build, its hash.
3. **Staged.** A deployer writes the buffer and hands its authority to the vault. Anyone can check that the buffer's hash is the recorded one.
4. **Proposed.** A member proposes the loader's `Upgrade` from the buffer, with the tag and the hash in the proposal.
5. **Approved.** Each member checks the tag, the hash, the diff and the audit, then approves. At the threshold the time lock starts, and users are told what changes, when, and how to exit.
6. **Executed.** After the time lock, a member executes it. Then the program's hash on the chain is checked, the verification is written and submitted, and the keeper and the canary account are exercised (`docs/ops/canary.md`). The announcement says it is done.
7. **No rollback but another upgrade**, along the same path and through the same time lock. A version must read every layout the one before it wrote (T-62), and the previous release stays buildable from its tag.

### What the program already does for it

- Every account has a `version` field and reserved bytes that read as zero. PDA seeds never change (INV-9). A layout change comes with a migration instruction, which never changes the owner, the pinned venues or the settings in force (T-62).
- Events and error codes are stable, and the SDK is to follow semver once published (it is private, version 0.0.0, today).
- The program refuses to run under any address but its constant ID (T-61; `programs/ballast/tests/every_instruction.rs`).

### Watching

The monitoring alerts on:
- any deployment of the program, whoever made it: the deploy slot in its program data changes;
- any change of who may upgrade it;
- any proposal, approval, cancellation or execution in the multisig;
- any change of its members, threshold or time lock, which is a transaction of the multisig too.

The keepers do it (`apps/keeper/README.md`, "Watch"), and Prometheus pages on it, even for a change made while no keeper ran (`apps/keeper/prometheus/rules.yml`).

## Alternatives

- **The hackathon's team key, with no time lock** (T-59). It is an admin key over all funds, against the promise above. It is acceptable only at the hackathon, with small amounts, and said plainly. This is what the first deployment uses (Refinements).
- **An immutable program**: the upgrade authority set to none. This is the strongest promise, but the first venue change that breaks a CPI would leave it broken for good. That would stop not only the autopilot but the owner's exit too, since close-all's steps are CPIs. Revisit once the venues' interfaces have stood still for long, if ever.
- **A time lock in our own program.** It cannot be one: the loader performs upgrades, not our program. A time lock must sit with the authority, in Squads or in a timelock program of our own. A program of our own is more code to audit than Squads v4, which others audited and use.
- **Token governance** (Realms): there is no token, and it adds nothing a multisig with a time lock does not give.
- **A shorter time lock with a fast path for emergencies.** It would break the promise. The emergency tool, if any, is a pause that moves no money (T-63).

## Consequences

- **Easier.** The promise of no admin key and upgrades only with a delay rests on code others audited, and anyone can check the bytecode. Users learn of an upgrade before it can touch their funds.
- **Harder.** A critical fix waits the time lock. Members must be reachable within it. Each upgrade is a ceremony, a venue's breaking change included: when Phoenix's change breaks a CPI, the fix still waits.
- **Asked of the notifier and the web** (requests, not changes to the contract):
  - the notifier announces an approved upgrade with its due time and how to exit;
  - the web shows a banner while one is pending;
  - the status page lists pending and executed upgrades.
- **Waiting.**
  - The verifiable build and its CI job. The SBF build it needs exists since 2026-12-05.
  - The team decides the keys, the members, the threshold and the time lock.
  - The handover of the deployed program's upgrade authority to the vault (`docs/ops/program-upgrade.md`, "Once: the first deployment").
- **Revisit** the time lock before the public launch, and whenever a fresh snapshot breaks the bound on Phoenix's queue (Refinements, "the exit on the fork"). Revisit immutability once the venues' interfaces stop changing.

## Refinements

### 2026-12-05, the exit on the fork

The time lock was to be revisited once the fork measured the worst exit (T-60). `fork/tests/deployed/exit.rs` runs close-all's steps (ADR 0013) as the owner's transactions through the program's SBF build, from an account with 17,500 USDC of debt against 10,000 JLP and shorts on three of Phoenix's markets, to everything in the owner's wallet.

| Case | Transactions | Waited for Phoenix |
|---|---|---|
| Phoenix pays the margin at once | 5 | none |
| The same after a crash of 30% | 5 | none |
| Phoenix's budget spent: the margin queues | 6 | 6 slots, 2.4 s |
| Another trader's request ahead in the queue | 6, and someone's crank of the one ahead | until that crank |
| A run that queued Phoenix's whole vault | | 48,160 slots, 5.3 hours |
| Phoenix froze the trader | 4, the margin left on Phoenix | until Phoenix lifts it |

- **The bound comes from Phoenix's pace.** Its budget pays 2 million USDC at once and refills at 450 USDC a slot, and it pays its queue in order. Its vault held 23.7 million USDC on the snapshot of 2026-12-03, so a run that queued all of it drains in 5.3 hours, if someone cranks each request in turn. The test reads the vault and the pace from the snapshot and fails on one that breaks 24 hours, the shortest time lock.
- **What no time lock covers:**
  - a trader Phoenix froze keeps its margin until Phoenix lifts the freeze. Its positions still close, since the orders only reduce risk, and the collateral leaves once the owner's USDC repays the debt;
  - an owner without the USDC to repay keeps the collateral in, as without an upgrade;
  - a request ahead that no one cranks holds ours: Phoenix's crank pays only the head's request. Until close-all and the keeper crank the requests ahead themselves (proposed, ADR 0013 Refinements), the exit waits on Phoenix's crankers and the other traders.
- **So the proposal stands:** 24 hours in the closed beta and 72 from the public launch, never less than 24. The worst exit the venues bound is under a quarter of the shortest, and the rest of the 72 hours is for an owner to notice. The team still decides the length.

### 2026-12-06, the first deployment, without this record's path

The program went to mainnet on 2026-12-06 by the runbook `docs/ops/mainnet-launch.md`, not by "An upgrade's path" above. What it records:

- **Address** `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp`, declared in `programs/ballast/src/lib.rs` since `0230d45`.
- **Upgrade authority:** one key the team holds, as in the alternative "The hackathon's team key". No multisig, no time lock: T-59 and T-60 stand as that alternative describes.
- **The bytes** are a local `make sbf` build, compared with a dump of the program; not a verifiable build, and no verification is recorded (T-61).
- **One upgrade the same day** (`5b263e9`, ADR 0009, Refinements), through a buffer the key holder signed, after an extend of the program's data.
- **Watching:** the keepers' watch (`apps/keeper/README.md`, "Watch") alerts on a redeployment and a change of authority; with no multisig, `watch.multisig` stays empty.

Still to do: the verifiable build and its CI job; the multisig, its members, threshold and time lock; the handover of the authority to its vault (`docs/ops/program-upgrade.md`, "Once: the first deployment").
