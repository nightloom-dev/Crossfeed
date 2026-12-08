# Runbook: upgrading the program

How Ballast's program is to be upgraded under [ADR 0014](../adr/0014-program-upgrades.md) (proposed): a Squads v4 vault holds the upgrade authority, every upgrade waits the multisig's time lock, and the bytecode comes from a verifiable build.

**Status: not in force, and not rehearsed.** The program is on mainnet since 2026-12-06 with one key the team holds as its upgrade authority ([mainnet-launch.md](mainnet-launch.md)). The multisig handover and the verifiable build are still pending: no multisig or time lock exists, the deployed bytes come from a local `make sbf` build, CI has no job that reproduces a verifiable build's hash, and the members, threshold and time lock are the team's to decide (ADR 0014). Until the handover, a fix ships as [mainnet-launch.md](mainnet-launch.md), "To ship a fix", says, and takes effect at once.

Rehearse every step on devnet, with a devnet multisig and a short time lock, before the handover on mainnet. Rehearse every upgrade there before its mainnet proposal.

## Roles

| Role | Who | Holds |
|---|---|---|
| Key holder | The person who holds the upgrade authority until the handover ([mainnet-launch.md](mainnet-launch.md)) | The key that hands the authority to the vault, once |
| Member | Three of five people (proposed in ADR 0014; not chosen yet) | A hardware wallet, never a server or CI |
| Deployer | Any member, or a release engineer | A hot key with SOL for the buffer's rent and nothing else |
| Announcer | Whoever runs the notifier, and the status page once there is one | The message to users |

No one person can upgrade: the threshold takes two members or more, and the time lock binds them all.

## Commands and tools

- **Agave CLI** (`solana`) for buffers and authorities.
- **Solana Verify CLI** (`solana-verify`) for the build and its hashes. Pin a release at least two weeks old, the repository's rule for every dependency (`.github/dependabot.yml`). Its README says it picks its build image by the Solana version in the root `Cargo.toml` (`[workspace.metadata.cli]`, `solana = "…"`) unless given `--base-image`, and that images are selected by pinned digest. That table is not in the root `Cargo.toml` yet: add it with the version `make sbf` builds with (Agave 4.4.1, `scripts/toolchains.py`) before the first verifiable build, and check that the verifier has an image for it. Its README shows `build`, `verify-from-repo` and `remote submit-job`. The hash commands (`get-executable-hash`, `get-buffer-hash`, `get-program-hash`) and the multisig export (`export-pda-tx`) are not in it: check them with `solana-verify --help` on the pinned version before each use.
- **Squads' app or CLI** to propose, approve and execute the vault's transactions.

`$PROGRAM_ID` is Ballast's program, `$VAULT` the multisig's vault, `$BUFFER` a buffer account, `$URL` the cluster's RPC. `holder` stands for the current upgrade authority's signer, as in [mainnet-launch.md](mainnet-launch.md): `usb://ledger`, or the key file's path.

## Once: the first deployment

On mainnet, steps 1 to 3 were done another way: the program was deployed on 2026-12-06 under one key, from a local build ([mainnet-launch.md](mainnet-launch.md)). What remains there is to upgrade it to a verifiable build, through a buffer the key holder signs ("To ship a fix" in that runbook, from the build of "An upgrade", step 2), then steps 4 to 7. On devnet, the rehearsal starts at step 1.

1. Build from a tag, as in "An upgrade", step 2.
2. The key holder deploys from the hardware wallet: `solana program deploy target/deploy/ballast_program.so --program-id <the program's keypair> -k usb://ledger -u $URL`. The program's keypair is the key holder's and never in the repository. The program checks its own ID at run time (threat model T-61), so the ID is set in its code before this build.
3. Check what landed: `solana program show $PROGRAM_ID -u $URL`. The authority is the hardware wallet. The hash equals the build's (step 3 of "An upgrade", "Built").
4. Check the multisig before it receives anything. Squads' app shows its vault address, members, threshold and time lock. It must be autonomous: no config authority.
5. Hand over the authority: `solana program set-upgrade-authority $PROGRAM_ID --upgrade-authority holder --new-upgrade-authority $VAULT --skip-new-upgrade-authority-signer-check -u $URL`. The flag is needed because a vault is a PDA and cannot sign. Check the address twice: a wrong one loses the program for good.
6. `solana program show $PROGRAM_ID -u $URL` shows the vault as the authority. From here on, the key holder's key holds nothing.
7. Write the verification: see "After the upgrade", step 3.

ADR 0014 asks for all of this before anyone but the team's canary (ADR 0015) deposits. The program does not enforce it: there is no invitation gate, so anyone can open an account on mainnet today, and owners must be told that one key can upgrade it ([mainnet-launch.md](mainnet-launch.md)).

## An upgrade

### 1. Ready

Every box must be ticked, and each links its evidence in the proposal:
- the threat model updated in the same change, with attack tests for what changed (`docs/security/threat-model.md`, section 1.2);
- the diff audited, and the audit's findings closed (`docs/security/audit-package.md`);
- the account layout: the new version reads every layout the old one wrote, and a migration, if there is one, never changes the owner, the pinned venues or the settings in force (T-62);
- events and error codes unchanged, or changed in a new version reviewed with the SDK; the SDK updated for the new version (`packages/sdk/`);
- the keeper decodes the new version: an old keeper raises `unreadable` (`apps/keeper/README.md`, "Alerts"), so the keeper is upgraded first;
- `make check` green on the tag; the fork tests (`make fork`) and the end-to-end run (`make e2e`) green on a fresh snapshot.

### 2. Built

1. Tag the release commit: `git tag -s vX.Y.Z`.
2. Build it in a clean clone of the tag: `solana-verify build`.
3. Take the executable's hash with the verifier (its `get-executable-hash` on `target/deploy/ballast_program.so`). Write it in the release notes.
4. A second machine builds the same tag the same way and must print the same hash: CI, once it has the job (ADR 0014, "Verifiable build"); until then, another person's machine. Two machines, one hash, or stop.

### 3. Staged

1. The deployer writes the buffer: `solana program write-buffer target/deploy/ballast_program.so -u $URL`. It prints `$BUFFER`.
2. The deployer checks it while the buffer is still theirs: the verifier's hash of the buffer (`get-buffer-hash`) equals the release's. If it does not, they close it (`solana program close $BUFFER`) and write it again. Once the vault holds it, closing it is a multisig transaction, and waits the time lock.
3. The deployer hands the buffer to the vault: `solana program set-buffer-authority $BUFFER --new-buffer-authority $VAULT -u $URL`. From now on only the vault can write to it.
4. Anyone checks it again: `solana program show $BUFFER` names the vault as its authority, and its hash is still the release's.

### 4. Proposed

A member proposes, in Squads, the upgradeable loader's `Upgrade` of `$PROGRAM_ID` from `$BUFFER`, with the vault as the spill account, so the buffer's rent returns to it. The proposal's memo names the tag, the hash and the release notes.

### 5. Approved

Each member checks, then approves:
- the tag is the reviewed commit, and its signature is a member's;
- the buffer's hash equals the release's, which two builds agree on;
- the audit covers this diff;
- the boxes of step 1 are ticked.

At the threshold, the time lock starts. The announcer tells users at once (below). Until execution, a member who finds a problem proposes to cancel, and the members vote it through.

### 6. While it waits

- Users are told. ADR 0014 ("Consequences") asks the notifier to write to every subscribed owner, the web to show a banner with the due time, and a status page to list the upgrade. None of the three is built: the notifier writes only about each follower's own account (`services/notifier/README.md`), and there is no banner or status page. Until they exist, the announcer posts the message by hand.
- The message says what changes, why, when it takes effect, and how to leave before then: close-all in the web or the CLI (`scripts/close-all/`, which needs no server of ours).
- Nothing about it is secret. A security fix is the exception: its message names the date and that it fixes a vulnerability, and the details follow after execution (`docs/ops/incident-response.md`).

### 7. Executed

After the time lock, a member executes the proposal.

## After the upgrade

1. `solana program show $PROGRAM_ID`: the authority is still the vault; "Last Deployed In Slot" is the execution's slot.
2. The verifier's hash of the program on the chain (`get-program-hash`) equals the release's.
3. Write the verification for the explorers and OtterSec. `verify-from-repo` (`solana-verify verify-from-repo -u $URL --program-id $PROGRAM_ID <the repository's URL>`, at the tag's commit) uploads the build's data on chain. The upgrade authority must sign it, so the vault does: the verifier exports the transaction (its `export-pda-tx`), and the members approve and execute it like any other. Then queue OtterSec's rebuild: `solana-verify remote submit-job -u $URL --program-id $PROGRAM_ID --uploader $VAULT`. OtterSec's servers are `https://verify.osec.io` for mainnet and `https://verify-devnet.osec.io` for devnet.
4. Exercise the program: the team's canary account takes a deposit and a withdrawal (`docs/ops/canary.md`), and the keeper follows every account with no `broken` or `unreadable` alert (`apps/keeper/README.md`, "Alerts").
5. Tell users it is done, with the verified build's link.
6. Record it in the tag's release notes: the version, the hash, the proposal, the time lock and the execution's slot.

## When it goes wrong

| What | What to do |
|---|---|
| The two builds' hashes differ | Stop. Nothing is staged until they agree: a build that is not reproducible cannot be verified. |
| The buffer's hash is not the release's | Never propose it. While it is the deployer's, they close it and stage again; once it is the vault's, propose nothing from it, and close it with the next multisig transaction. |
| A problem is found while the time lock runs | The members cancel the proposal. Tell users the upgrade is off. |
| The upgrade breaks something after execution | There is no instant rollback. Go back by an upgrade to the last good tag along this same path, through the same time lock. Meanwhile the incident runbook applies (`docs/ops/incident-response.md`). Owners can still leave: their instructions run in every mode. |
| A venue's upgrade broke our CPIs | The keeper's `broken` alert, then the incident runbook. The fix is an upgrade of ours, and it waits the time lock like any other. |
| A member's key is lost or exposed | The multisig replaces the member by a config transaction, which waits the time lock. With a threshold of 3 of 5, one key lost or exposed neither stops nor takes the vault. |

## Changing the multisig

Members, threshold and time lock change only by the multisig's own config transaction, which waits the current time lock. Announce it like an upgrade. Never shorten the time lock below 24 hours (ADR 0014).

## Watching

The keepers watch the program and the multisig (`apps/keeper/README.md`, "Watch"), and Prometheus pages (`apps/keeper/prometheus/rules.yml`) on:
- any change of the program's deploy slot, or its data closed (`BallastProgramChanged`);
- any change of who may upgrade it (`BallastUpgradeAuthorityChanged`);
- any transaction of the multisig: a proposal, an approval, a cancellation, an execution, or a change of its members, threshold or time lock (`UpgradeMultisigActive`).

The keepers need `watch.multisig` set to the multisig's address. A change made while no keeper ran is told once one runs again, within the seven days Prometheus keeps.

An alert nobody expected is an incident (`docs/ops/incident-response.md`).
