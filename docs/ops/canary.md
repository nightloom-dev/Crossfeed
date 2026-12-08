# Runbook: the canary

The canary is the team's own Ballast account, with real money within the beta's limits (ADR 0015, "The canary"). Its autopilot acts before any owner's, and one of our keepers simulates its owner's operations every few minutes. When a venue's change breaks a way in or out, it shows on the canary before an owner needs it (threat model T-39).

**Status: not yet created.** The program is on mainnet since 2026-12-06 (`docs/ops/mainnet-launch.md`), but no record shows the canary account created, and the beta's values (ADR 0015, proposed) are the team's to decide. The keeper's probe is built and tested on a fake chain (`apps/keeper/src/canary.ts`); it has not run against a cluster.

## Its shape

ADR 0015 opens it before anyone else's account, after the upgrade authority is handed to the multisig (`docs/ops/program-upgrade.md`, "Once: the first deployment"), and through the invitation path if there is one (ADR 0015, "Invitations"). Neither exists yet, and the program on mainnet takes accounts from anyone. It is not one of the invitations the beta counts.

- **Its owner** is a key the team keeps in a secrets manager, as the keepers' keys (`apps/keeper/README.md`, "Container"). It holds SOL: every probe is simulated with the owner paying the fee, and a payer with nothing fails every probe at once.
- **Both venues open:**
  - on Kamino, JLP as collateral, more receipts than a deposit of `canary.amount` adds, and a USDC debt of more than `canary.amount`;
  - on Phoenix, margin, and a short hedge on every pinned market, so that a reduction has a position to close ("Every week").
- **Idle tokens:** at least `canary.amount` of JLP in its JLP token account and of USDC in its USDC token account: the deposits, the repayment and the withdrawal of tokens move them in simulation. Keep twice as much, so that no probe is skipped between the weekly top-ups.
- **Its owner's USDC account:** the associated one, which the withdrawal of tokens pays into.
- **Its settings:** mode `Protect`, and bands inside the defaults (`docs/research/yield-backtest-results.md`, "Default settings"): a trading minimum above 600% of maintenance margin, a lending trigger below 85% of the liquidation debt. In a move, its autopilot acts before the autopilot of an owner who kept the defaults.
- **Its margin:** well above Phoenix's initial margin. Phoenix refuses an order or a withdrawal the initial margin does not cover, and the probe would read that as a break.
- **Its size:** within the limits (ADR 0015). Large enough to matter, small enough that the team can lose it.
- **Room under the limits,** once they exist: at least `canary.amount` under each of them. A deposit above a limit is refused (`AboveDepositLimit`), which the keeper reads as the canary's own state once the limits are in the program.

## Probing it

Set it in one keeper's configuration (`apps/keeper/README.md`, "Canary"):

```json
"canary": { "account": "<the canary's address>", "every": 300, "amount": 1000000 }
```

The keeper logs `the keeper probes the canary` at its first round. `/metrics` then shows, for eight operations, `keeper_canary_operation{operation,state}` and `keeper_canary_broken_rounds{operation}`, and `keeper_canary_rounds_total` rising. One keeper is enough. A second one, with another provider, gives a second opinion. Alertmanager groups their alerts by name.

Until the canary exists, `CanaryNotProbed` fires: silence it in Alertmanager, with the canary's creation as its end.

A round simulates each operation alone, in a transaction of its own, against the account as it stands, and sends nothing:

| Operation | What it simulates | Skipped when |
|---|---|---|
| `depositCollateral` | A deposit of `canary.amount` of JLP | The JLP token account holds less |
| `withdrawCollateral` | A withdrawal of the receipts `canary.amount` of JLP would add, at the reserve's rate | The obligation holds fewer receipts; `canary.amount` is worth no receipt |
| `repay` | A repayment of `canary.amount` of USDC | The debt, or the idle USDC, is less |
| `borrow` | A borrow of `canary.amount` of USDC | Never |
| `depositMargin` | A deposit of `canary.amount` of USDC as margin | The idle USDC is less |
| `withdrawMargin` | A withdrawal of `canary.amount` of USDC of margin | Never |
| `placeOrder` | On each pinned market, a buy of one lot at one tick, which fills nothing | Never |
| `withdrawTokens` | A withdrawal of `canary.amount` of USDC to the owner's own account | The idle USDC is less; the owner has no associated USDC account |

Alone, a withdrawal does not wait on a deposit: a venue's change that breaks both shows on both.

## Every week

- **Run `close-all plan` on the canary.** Also run it after each `VenueProgramChanged`.
  - Command: `node scripts/close-all/dist/main.js plan --owner <the canary's owner> --url <an RPC>`.
  - It sends nothing.
  - It simulates the next step of the way out. On the canary, that step is the reduction of its hedge, which the keeper's probe does not cover: a reduction needs the position's side.
  - The step's simulation must pass. If it fails, follow "An operation fails on the canary".
- **Review each autopilot action on it,** as every action in the beta (ADR 0015, "Context"):
  - Read the `Protected` events (`docs/reference/events.md`).
  - Check each against the rule (`crates/ballast-math/src/decide.rs`): with the settings in force, the event's `before` gives `decide()` the action that ran. Compare the health after.
  - Write down anything unexpected, as an incident if it moved money wrongly.
- **Top up what it moved:**
  - the idle tokens, back above twice `canary.amount`;
  - the owner's SOL;
  - the margin, if the autopilot drew on it.

## An operation fails on the canary

- **Signals.**
  - The keeper's log line `an owner's operation fails on the canary`, at level `alert`, in the first round an operation is broken. It names the `operation`, whether it is a step of the way out (`exit`), the `reason`, and an order's `market`. Alone, it may be one odd answer of a provider.
  - `CanaryExitBroken` pages on the second round in a row a step of the way out is broken: `withdrawCollateral`, `repay`, `withdrawMargin`, `withdrawTokens`. At the default `canary.every`, that is five to ten minutes after the break begins.
  - `CanaryBroken` opens a ticket for the others, on the same count.
  - `keeper_canary_broken_rounds{operation}` holds the count. A round that skips the operation leaves it, and a restarted keeper counts from 0.
- **Read the `reason`.** A name is one of the program's errors; a number in `Custom` is a venue's, from the venue's program the instruction called.
  1. **Every operation broken at once,** with the same reason from outside the programs (`AccountNotFound`, `InsufficientFundsForFee`, a blockhash). That is the owner's SOL, or the provider. Send the owner SOL, and compare with another provider.
  2. **klend's refusal of a price it could not check,** on `borrow` or `withdrawCollateral`: a number in `Custom` that klend's errors name `ReserveStale` or `ObligationStale`. klend checks every price before a borrow, and before a withdrawal while the obligation owes anything (`docs/research/kamino-jupiter.md`, "What v2 enforces instead"). Look at the age of Scope's prices for JLP and USDC.
     - Old: an oracle's outage, not a change. Follow `docs/ops/incident-response.md`, "A venue's price is stale or wrong". While it lasts, owners can repay, and once they owe nothing, withdraw collateral without a price: close-all's order (ADR 0013).
     - Fresh: klend checks prices otherwise than before. Follow 4.
  3. **A name of the program's errors** (`docs/reference/errors.md`). The program refused it otherwise than the canary's own state explains. `PriceChecksMissing` or `ObligationStale` after klend accepted the operation is the program misreading the obligation: a change of klend's layout, or the program's bug. Check whether the program changed (`BallastProgramChanged`), klend did (`VenueProgramChanged`), or the canary's account did.
  4. **A venue's error code.** That is the incident `docs/ops/incident-response.md`, "A venue's change broke a remedy or an owner's instruction (T-39, T-40)". Compare the venue's deployed slot (`keeper_program_deployed_slot{program=…}`) with the first failure.
- **Confirm before telling users.**
  - Run `close-all plan` on the canary.
  - Run the fork tests on a fresh snapshot (`make fork`).
  - What fails on the canary fails for every owner with the same shape.
- **Severity.**
  - A step of the way out broken for every owner is SEV-1: owners cannot leave by that venue.
  - A deposit, a borrow or an order is SEV-2 at most.
- **Done when:**
  - every operation runs, or is refused for the canary's own state, for two rounds, and `keeper_canary_broken_rounds` is 0 for each;
  - `close-all plan` passes;
  - the incident is closed.

## An operation is skipped

- **Signals.**
  - `CanaryOperationSkipped`: for an hour, an operation was skipped. A skipped operation is not probed: a break of it shows only once it runs again.
  - The keeper's log line `an owner's operation does not run on the canary`, with `state` `skipped` and the reason, once when the skip begins. It also says `brokenRounds` if the operation was broken before.
- **The reasons, and what to do:**

  | Reason | Do |
  |---|---|
  | `the canary's … token account holds …, less than the … a probe moves` | Top up the idle tokens ("Its shape"). |
  | `the canary owes …, less than the … a probe repays` | Borrow again, above `canary.amount`. |
  | `the canary's obligation holds … receipts, less than the … a probe withdraws` | Deposit collateral. |
  | `… of collateral is no receipt at the reserve's rate` | Raise `canary.amount`. |
  | `the owner has no associated USDC account` | Create it. |

- **Done when** the operation runs, or is refused for the canary's own state, and the alert resolves.

## The canary is not probed

- **Signals.**
  - `CanaryNotProbed`: for ten minutes, no keeper had finished a round in the thirty before.
  - An error `the canary cannot be probed`, with the reason: a person must look, and the keeper tries again a round later.
  - A warning `the canary was not probed`: the provider failed, and the keeper tries again within seconds. A round that does not finish changes no count.
- **The reasons, and what to do:**

  | Reason | Do |
  |---|---|
  | No keeper has `canary.account` | Set it, or keep the alert silenced until the canary exists. |
  | The keeper that probes it is down | `KeeperDown`, `KeeperStuck` (`apps/keeper/README.md`, "Monitoring"). |
  | `the canary's account does not exist`, `is not the program's` | The address in the configuration is wrong. |
  | `has not opened both venues` | Open the missing one (`open_kamino`, `open_phoenix`). |
  | `a reserve the canary pins does not exist` | Kamino closed a reserve: an incident for every owner who pins it. |
  | `the canary's obligation is closed` | klend closed it once everything was withdrawn. Deposit and borrow again. |
  | `the canary's account was not decoded` | A newer program than the keeper: upgrade the keeper (`AccountUnreadable` fires too). |
  | `the reserve … was not decoded`, `the canary's obligation was not decoded` | klend changed its accounts' layout. Nothing else fires for it: it is the incident "A venue's change broke a remedy or an owner's instruction" for every owner, and the SDK's decoders and the program's reads must follow. |

## What the canary does not cover

- **A reduction and a cancellation on Phoenix.** The weekly `close-all plan` covers them.
- **A claim of margin** (`claim_margin`). It has something to move only after Phoenix paid a queued withdrawal; close-all takes it when a withdrawal queued.
- **The remedies.** The keepers simulate a remedy whenever an account needs one, and the canary needs one first.
- **What the web builds.** The probe builds the SDK's instructions as the keeper does, not the web's own transactions.
- **A venue's change before it lands.** The nightly fork run on a fresh snapshot covers that (`.github/workflows/fork.yml`).
