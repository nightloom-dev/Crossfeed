# Runbook: incidents

What the team does when something threatens users' money, their way out, or what Ballast tells them: who leads, where people talk, the first hour, what to do for each kind of incident, what users are told, and how the team drills it.

**Status: not yet drilled as a whole.** Its keeper part was drilled from a clean clone on 2026-12-05 ("Drills"). The program is on mainnet since 2026-12-06, under one key the team holds and without the multisig (`docs/ops/mainnet-launch.md`). Not in place yet: Prometheus and Alertmanager running the keeper's rules, an on-call rota, the status page, the web's banner and a broadcast in the notifier ("What this runbook still lacks"). "Drills" below says what the first full drill covers.

## What the team can and cannot do

Ballast has no admin key over money (INV-6, `docs/security/audit-package.md` section 4). That is the promise, and it limits the response too.

**Nobody can freeze, pause or move users' funds.** The program keeps no global account, no fee and no admin instruction (threat model T-64). It has no guardian: whether to have one is open (threat model T-63, §8). The team's only lever on the program is an upgrade. Today one key the team holds makes it, at once and with no time lock (`docs/ops/mainnet-launch.md`, "To ship a fix"). Once ADR 0014 is in force, an upgrade waits the multisig's time lock (proposed: 24 hours in the beta, 72 from the public launch), and no incident shortens it.

**Owners can always act.** The owner's instructions that take risk away read no health, so the program blocks none of them (ADR 0008). The last steps of an exit, `withdraw_tokens`, `close_token_account` and `withdraw_lamports`, read neither the mode nor the venues (T-56). `finish_withdrawal` runs in every mode (ADR 0009). Close-all needs no server of ours: `scripts/close-all/` needs an RPC, the owner's key and this repository (ADR 0013, INV-8). Its `plan` sends nothing and shows what the next step would do.

**But an owner's instruction that reaches a venue is a CPI.** If a venue's change breaks our CPI, the owner's instructions for that venue fail too, close-all's steps for it included. The positions and the debt stay where they are until our fix lands: today once the key holder upgrades the program, and under ADR 0014 only after its time lock ("Consequences"). Say so plainly to users. Never promise an exit that the chain will refuse.

**Anyone can protect.** The remedies are permissionless (INV-3; `programs/ballast/tests/autopilot.rs` `anyone_may_call_a_remedy`), and `apps/keeper` is the reference keeper that anyone may run. It follows that stopping our keeper does not stop the remedies: anyone else can still call them.

**An owner can turn the autopilot off, but not at once.** Mode `Off` is a change toward risk, so it waits the settings delay, one hour (`SETTINGS_DELAY_SECONDS`; `ballast-math` `is_risk_increase_to`). Leaving the account is faster than waiting for that.

**What the team controls directly:**
- our keepers: stop, restart, rotate the key, change providers (`apps/keeper/README.md`);
- the web front end, its hosting on Vercel (`.github/workflows/deploy-web.yml`) and its DNS;
- the notifier (`services/notifier/`);
- the official accounts and the domain;
- the program's upgrade authority: today the key holder's key (`docs/ops/mainnet-launch.md`); once ADR 0014 is in force, the multisig, which proposes a fix or cancels a pending proposal (`docs/ops/program-upgrade.md`).

## Severity

Decide in the first minutes, and raise it as soon as the facts call for it. When unsure, choose the higher.

| Level | Means | Examples | Acknowledged within | First message to users within |
|---|---|---|---|---|
| SEV-1 | Money is being lost or can be within hours, or owners cannot leave | A program bug exploited or reported as exploitable; a compromised front end; a multisig transaction or deployment nobody expected; a venue hacked or stopped | 15 minutes | 1 hour |
| SEV-2 | The autopilot or what users read fails for many accounts, and no money is lost yet | A venue's change broke a remedy (`broken` on many accounts); our keepers down in a volatile market; a venue's prices stale; Phoenix's freeze or its queue holding margin; Kamino's USDC reserve dry | 1 hour | 4 hours, if users are affected |
| SEV-3 | One part is degraded and its redundancy holds | One RPC provider down; the keeper's `lowBalance`; one account `broken` by a table without its addresses; the notifier late | The next working day | None |

These times are proposed. The team sets them with the on-call rota, which does not exist yet.

## Roles

| Role | Does | Who |
|---|---|---|
| Lead | Owns the incident: names the severity, decides, hands over explicitly, ends it | The person on call until they hand over |
| Communications | Writes every message to users from "Messages to users", posts it in every channel, keeps the status page once there is one | Another person than the lead from SEV-2 up |
| Operator | Runs the keepers, the front end's switches and the RPC providers; gathers evidence | An engineer |
| Key holder | Signs an upgrade while one key holds the program's upgrade authority | The person who holds it (`docs/ops/mainnet-launch.md`) |
| Members | Approve or cancel multisig transactions, once the multisig holds the authority | The multisig's members (ADR 0014) |
| Scribe | Keeps the timeline | Anyone; the lead if alone |

One person may hold several roles at SEV-3. At SEV-1, the lead and communications are two people.

## Channels

- **The team.** One private channel per incident, holding its timeline: UTC times, what was seen, what was done and by whom. A call for SEV-1. The team chooses the tools.
- **Users.**
  - A status page, the source every message links to. Not built yet.
  - A banner on the web while the incident lasts. Not built yet.
  - The notifier: today it writes to an account's followers about that account (`services/notifier/README.md`). A message to every follower is not built yet (ADR 0014 asks the same for upgrades).
  - The official accounts.
- **Venues.** Kamino's and Phoenix's security contacts, for a break of ours they caused, or one of theirs we found.
- **Researchers.** A way to report a vulnerability privately, and its rules, come with a bug bounty, which does not exist yet. The repository has no `SECURITY.md` yet.

Contacts live in a private list the lead keeps: members, venues, hosting, the DNS registrar, RPC providers. Never in this repository.

## The first hour

1. **Acknowledge.** The lead says in the channel that they have it, and names the severity.
2. **Open the timeline.** Every entry has a UTC time.
3. **Find the facts on the chain, not on our servers.**
   - Our program: `solana program show $PROGRAM_ID` — its authority, and its last deployed slot.
   - The multisig: proposals, approvals and executions in Squads' app.
   - The venues: their programs' last deployed slots, and their announcements.
   - Accounts: the explorer's history of the accounts concerned.
   - Our keepers: `/health`, `/metrics` and the log lines at level `alert` (`apps/keeper/README.md`, "Endpoints", "Alerts").
   - What an owner can do now: `node scripts/close-all/dist/main.js plan --owner <address>`, on the team's canary account (`docs/ops/canary.md`) or an affected owner's, shows the next step and its simulation, and sends nothing.
4. **Ask: is money leaving accounts in a way their owners did not sign?** If so, it is SEV-1, whatever it looked like at first.
5. **Stop the harm we control.** Take the front end down if it may be compromised. Stop our keepers if their transactions do harm. Revoke a leaked key.
6. **Tell users**, within the severity's time: "Investigating" below. Never wait to know everything.
7. **Decide whether the fix needs an upgrade.** While one key holds the authority, the key holder ships it as `docs/ops/mainnet-launch.md`, "To ship a fix", says. Once the multisig holds it, start `docs/ops/program-upgrade.md` now: the time lock starts only at the threshold's approval.
8. **Update users on a clock:** every hour at SEV-1, every four at SEV-2, and whenever the facts change.

## Playbooks

### A venue's change broke a remedy or an owner's instruction (T-39, T-40)

- **Signals.**
  - `CanaryExitBroken` or `CanaryBroken`: an owner's operation fails on the canary (`docs/ops/canary.md`).
  - Our keepers' `broken` alerts on many accounts with the same `reason`, a venue's error code.
  - The nightly fork run, on a fresh snapshot of the venues' programs and state, fails (`.github/workflows/fork.yml`).
  - The venue's announcement.
  - `VenueProgramChanged`: the keepers saw the venue's program deployed again (`apps/keeper/README.md`, "Watch"). For `lighthouse`, no venue changed: Lighthouse only runs beside `finish_withdrawal`, and nobody could upgrade it. The keeper's README says what to do ("Alerts", `programChanged`).
  - Phoenix upgrades about once a week, with no time lock (`docs/research/phoenix.md`, section 7).
- **Check.**
  - The venue program's last deployed slot is just before the first `broken`.
  - The fork tests on a fresh snapshot (`make fork`) fail in the same place.
  - Which instructions fail: remedies, owners' instructions, close-all's steps. `close-all plan` on the canary shows the next step's simulation.
- **What already happens.** The keeper sends only what passes simulation. A remedy that fails is not sent: the keeper alerts and checks again every `intervals.due` (`apps/keeper/src/keeper.ts`). The account stays as it was. Nothing moves, and nothing protects it.
- **Do.**
  1. Ask the venue whether it will roll back or fix it on its side. That is the fastest way back.
  2. On the fork, with the new binary: find the change, fix the adapter, test it, and test the old binary still passes too, since a rollback is possible.
  3. Upgrade, as step 7 of "The first hour" says. Once the multisig holds the authority, the fix waits the time lock like any other (ADR 0014).
- **Tell users.**
  - The autopilot cannot act on that venue since the time; the accounts are intact.
  - Which actions of theirs still work, and which fail until the fix; the due time of the fix.
  - That the market still moves their positions, and the venue's liquidators can still act.
- **Done when.** The fix is executed, every operation of the canary runs again or is refused for its own state (`keeper_canary_broken_rounds` at 0 for each), `close-all plan` on it passes, and the keepers report no `broken`.

### A venue's price is stale or wrong (T-34, T-36, T-37)

- **Signals.** Remedies `broken` with a venue's price error as their `reason`, or `outOfBand` while the keepers send. Close-all waits for a fresh index price. The venue's announcement.
- **Facts.** Ballast has no oracle (INV-5): the venues' prices are its prices. Which remedies still run depends on which check fails, and the keepers' `reason` names it. Measured on the fork (`fork/tests/deployed/outages.rs`):
  - *Kamino's prices stale:* klend refuses borrowing and withdrawing collateral (`ReserveStale`, 6009) and takes deposits and repayments. The rule reads lending as no position, so in a rally it reduces the hedge instead of topping it up (T-36).
  - *Phoenix's mark older than 50 slots (about 20 s):* every remedy fails reading the trader's health (`OracleMarkPriceUnavailable`, 12289), and nothing moves. The owner can still deposit, reduce and cancel; withdrawals and orders that add risk fail. Phoenix's liquidators are refused on the same rule, so the account cannot be liquidated on Phoenix while the autopilot cannot read it (T-37).
- **Do.** Nothing in our code. Watch, and tell the venue if it does not know.
- **Tell users.** Which actions wait for the price, and that their account's numbers are the venue's.
- **Done when.** The venue's prices are fresh, and no account stays out of band.

### Phoenix stopped accounts, or holds margin (T-41, T-42)

- **Facts.**
  - *Frozen:* deposits and withdrawals fail with Phoenix's 16385 (`TraderCapabilityDenied`); reductions pass, the autopilot's `reduce_trading` among them. The autopilot does not see a freeze yet (ADR 0009): in a rally the rule still chooses a top-up, which fails whole, and no reduction runs in its place; the keeper alerts. A request queued before the freeze is dropped by the crank (`CapabilityRevoked`): the margin stays on Phoenix, and an autopilot's record of it clears after the payout window (ADR 0009, Refinements, "a trader Phoenix stopped").
  - *Reduce-only:* margin moves, but no new risk.
  - *The exchange halted,* in maintenance or after a cluster restart until Phoenix acknowledges the restart slot: Phoenix refuses everything but cancellations (`ExchangeStateDisallowsAction`, 8193), every remedy among them, whole; Kamino works as usual. The rule still chooses, so the keeper reports the same remedy refused each round, and it lands once the exchange resumes. The crank drops every queued request (`ExchangeInactive`): the margin stays on Phoenix, and an autopilot's record clears after the payout window, as under a freeze (`fork/tests/deployed/outages.rs`).
  - *The withdrawal queue* pays when its crank runs and the budget covers it. The keeper's `waiting` alert means a remedy waits on it.
- **Do.** Nothing on chain is ours to do. Ask Phoenix how long it lasts.
- **Tell users.** What works: reductions, closing positions with close-all. What waits: margin out, so close-all cannot finish under a freeze (T-56). Under a freeze in a rally the autopilot cannot add margin, so the owner's own reduction is the protection left. Under a halt nothing on Phoenix moves but cancellations, the owner's reductions and close-all's included, and a withdrawal queued before it has to be asked for again once Phoenix resumes.
- **Done when.** Phoenix lifts it.

### Kamino's USDC reserve is dry (T-44)

- **Facts.** The rule reads a dry reserve as no capacity and reduces instead of topping up (ADR 0009). That is protection working, at the cost of positions.
- **Do.** Watch the reserve's utilization and the `outOfBand` alerts.
- **Tell users.** Only if it lasts: why the autopilot reduces rather than tops up.

### Our keepers are down or behind (T-65, T-66)

- **Signals.** `NoKeeperProtecting` pages; `KeeperDown`, `KeeperStuck`, `KeeperUnhealthy` or `KeeperRpcErrors` for one keeper (`apps/keeper/README.md`, "Monitoring"); `/health` 503 or Docker's `unhealthy`; `lowBalance`; `outOfBand`.
- **Do.** The table in `apps/keeper/README.md`, "Alerts":
  - send the key SOL;
  - restart;
  - change providers;
  - start a second keeper with another provider and in another region ("Several keepers").
- **If it lasts in a volatile market,** remind users that anyone may run the keeper, and that close-all needs no server of ours.
- **Done when.** `/health` passes and no account stays out of band.

### The program has a bug, reported or exploited

- **Signals.** A researcher's report; an audit finding; the fuzzer or an invariant test fails; accounts change in a way their owners did not sign and the rule does not explain.
- **First questions.**
  - Can it be exploited now, and by whom: anyone, or only an owner against themselves?
  - Which accounts, and how much?
  - Does leaving protect the owner? Check that close-all's steps do not trigger it.
- **Do.**
  1. Keep the details private until the fix is executed. Users are told that a vulnerability exists, its date of fix, and what to do: the upgrade runbook's security exception.
  2. If the bug is in a remedy, stop our keepers. Others can still call it (INV-3), so if it hurts users, tell them to leave.
  3. Write the fix, an attack test that fails without it, and the threat model's row. Upgrade, as step 7 of "The first hour" says.
  4. There is no pause. Whether one is worth a guardian's key is open (threat model T-63, §8); this is the case it would serve.
- **Tell users.**
  - Exploited: SEV-1. Say at once what to do, usually "leave now with close-all".
  - Not exploited: a message that the fix is pending, with its due time.
- **Done when.** The fix is executed and verified, the canary passes, and the post-mortem is published.

### The front end is compromised (T-57, T-70)

- **Signals.** Users report odd requests to sign. The served files differ from the release's build. The DNS records changed.
- **Do.**
  1. Take the site down, or point the domain at a static page that says so.
  2. Compare the served files with the release's.
  3. Rotate the hosting's, the DNS's and the registrar's credentials.
- **Tell users.**
  - Sign nothing on the site until told; close-all needs no site.
  - Check their wallet's approvals and delegations (T-57).
  - The official addresses and the program's ID, `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp`.
- **Done when.** The site is served from a release that matches its build, and the cause is closed.

### Fake notifications or a fake bot (T-71)

- **Tell users.** Our notifications never ask for a signature or an action, and link only to the official domain. Name the official bot. Report the fake to its platform.

### A secret leaked (T-65, T-74)

| What leaked | Do |
|---|---|
| A keeper's key | Rotate it (`apps/keeper/README.md`, "The key"), then move the old key's SOL away. It can call only what anyone may call, and holds only fees. |
| An RPC provider's key | Revoke it with the provider, write the new address in the secret's file, restart the keeper. |
| The notifier's bot token | Revoke it with @BotFather, put the new one in the notifier's `.env` (`TELEGRAM_BOT_TOKEN`), and restart it (`services/notifier/README.md`). |
| The upgrade authority's key, while one key holds it (`docs/ops/mainnet-launch.md`) | SEV-1. Whoever holds it can replace the program at once and take every account's funds. Tell everyone to leave with close-all now. If the key still works for the key holder, move the authority to a fresh key at once (`solana program set-upgrade-authority`), then check with `solana program show` who holds it. |
| A multisig member's key | Replace the member by the multisig's config transaction, which waits the time lock (`docs/ops/program-upgrade.md`, "When it goes wrong"). |
| As many members' keys as the threshold | SEV-1. Whoever holds them can approve an upgrade, and the honest members cannot cancel it: a cancellation needs the threshold too. The time lock is then the users' time to leave. Tell everyone at once. |
| The deployer's key or the program's keypair | Nothing to do: neither holds any power now. The deployer handed the upgrade authority to the key holder (`docs/ops/mainnet-launch.md`, step 6), and the program's keypair signed only the first deployment. |

### The multisig or the program changed when nobody expected it

- **Signals.** `UpgradeMultisigActive`, `BallastProgramChanged` or `BallastUpgradeAuthorityChanged` pages (`apps/keeper/README.md`, "Monitoring"); the keepers' alerts `multisig` and `programChanged` name the transaction, the slot and the authority. The multisig's alert covers a proposal, an approval, a cancellation, an execution, and a change of its members, threshold or time lock.
- **This is SEV-1** until every member, or while one key holds the authority the key holder, confirms through a second channel what they did.
- **Do.**
  - A proposal nobody stands behind: the members cancel it. Compare its buffer's hash with the releases', then find whose key proposed it.
  - A deployment with no executed proposal behind it means the vault does not hold the upgrade authority. Tell everyone to leave.
  - While one key holds the authority: a deployment or a change of authority the key holder did not make means the key is in other hands. Tell everyone to leave, and follow "A secret leaked".
- **Done when.** Every transaction is explained, or cancelled and its keys replaced.

### An upgrade went wrong

`docs/ops/program-upgrade.md`, "When it goes wrong". There is no rollback but another upgrade, through the same time lock once there is one.

## Messages to users

Here is what each message must say; the final texts are not written yet. A crash, a liquidation or a top-up is not an incident: the notifier already tells the account's followers about their own account.

**Every message:**
- what happened, since when, in UTC;
- who is affected, and who is not;
- what the funds can and cannot do now: what the autopilot does, what the owner's actions do, and what close-all can do;
- what we do not know yet;
- when the next update comes;
- a link to the status page.

**Never:**
- ask for a signature, a wallet's connection, or a transfer;
- link anywhere but the official domain;
- promise compensation or a date we cannot keep;
- give an exploit's details before its fix is executed.

| Message | When | Also says |
|---|---|---|
| Investigating | Within the severity's time | What we have seen, and that owners can leave without our servers |
| Identified | When the cause is known | The cause in a sentence; which actions work and which do not; the plan and its timing |
| Leave now | When staying costs more than leaving | How: close-all on the web and in the CLI; what close-all cannot finish now and why |
| Upgrade scheduled | At the threshold's approval (ADR 0014) | What changes, why, the due time, and how to leave before it |
| Resolved | When the cause is closed | What changed, and whether anyone has something to do |
| Post-mortem | Within seven days of the resolution | The link to it |

## After the incident

- **A post-mortem within seven days:**
  - the timeline;
  - the cause, and the impact: accounts and amounts;
  - what worked and what did not;
  - each action with an owner and a date.
  
  It blames no one. It is published when users were affected.
- **A test that would have caught it:** an attack test, a fork test or a chaos test.
- **The threat model:** a new threat or a changed status.
- **The record:** the fix's pull request links the post-mortem, and an upgrade it caused is recorded like any other (`docs/ops/mainnet-launch.md` while one key holds the authority; `docs/ops/program-upgrade.md`, "After the upgrade", after).
- **This runbook** is corrected where it misled.

## Drills

Hold a full drill before the beta, then every quarter, and after any change of members or on-call.

- **Done.**
  - *The keeper's drill* (2026-12-05), on a fake RPC from a clean clone:
    - the secrets' ownership;
    - `/health` and Docker's health check;
    - `lowBalance`, then the top-up;
    - the key's rotation;
    - the stop.
    
    It found two faults, both fixed: the stop waited out its 30 seconds with nothing in flight, and an unreadable file gave no reason.
- **The first full drill** takes half a day. The lead does not know the scenario in advance.
  - *On the table:*
    - a compromised front end;
    - members' keys at the threshold leaked;
    - an exploited bug.
    
    Each is walked through this runbook against the clock: time to acknowledge, to the first message, to the decision.
  - *On the fork*, which runs the program's SBF build beside the venues' mainnet binaries: a venue binary that breaks a remedy.
    - The keepers alert `broken`.
    - Close-all's `plan` shows what still works.
    - The fix is written, tested on the fork, and rehearsed on devnet through a devnet multisig: proposal, cancellation, approval, time lock, execution.
- **Each drill ends with** a timeline, the measured times, and fixes to this runbook in the same week.

## What this runbook still lacks

- **Monitoring:**
  - Prometheus and Alertmanager, and where a page reaches the person on call;
  - the alerting rules have not run in Prometheus: `promtool` checks and unit tests of them, where Prometheus runs (`apps/keeper/README.md`, "Monitoring");
  - the nightly fork run covers the venues and our program's SBF build, but its failure reaches no one on call (`.github/workflows/fork.yml`).
- **People:**
  - the on-call rota and the response times;
  - the private contacts;
  - the official accounts;
  - a vulnerability reporting channel (`SECURITY.md`) and a bug bounty.
- **Telling users:**
  - the status page and the web's banner;
  - a broadcast to every follower in the notifier;
  - the final texts of the messages.
- **The program:**
  - the multisig and its time lock (ADR 0014); until then one key upgrades the program at once;
  - the guardian's decision (threat model T-63, §8);
  - the program on devnet, with a devnet multisig, for the drills there.
