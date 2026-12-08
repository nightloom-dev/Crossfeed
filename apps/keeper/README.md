# Keeper

Ballast's keeper ([ADR 0012](../../docs/adr/0012-keeper.md)). It asks the program, by
simulation, which remedy each account needs, and sends that one. It also applies settings
once their delay has passed, and runs a queued withdrawal's second step. The program decides
everything: a keeper that errs costs fees, never a wrong remedy, and anyone can run one. By
default it serves the program on mainnet, `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp`.

## Run

From `apps/keeper`, after `make install` at the repository's root:

```sh
cp .env.example .env                    # the RPC providers and the key's path
cp keeper.example.json keeper.json      # on mainnet, set table.markets ("Configuration")
pnpm run build                          # one file, dist/main.js
node --env-file=.env dist/main.js table # once: makes the lookup table, prints its address
# put that address in keeper.json as "lookupTable", then:
node --env-file=.env dist/main.js       # or: pnpm start
```

`dist/main.js` needs Node 22 and nothing beside it but its configuration, `.env` and the
key. SIGINT or SIGTERM stops it once the transactions it sent have landed or expired: at once
if none is in flight, 30 seconds at most. Exit codes: 0 stopped, 2 a command line or
configuration it refused, 1 anything else.

| Variable | What it is |
|---|---|
| `KEEPER_RPC_URLS` | RPC providers, in order of preference, separated by commas or lines. `https://` only, but for `localhost`, `127.0.0.1` and `[::1]`. Required, unless the next is set. |
| `KEEPER_RPC_URLS_FILE` | A file of the same addresses, one a line: how a secret manager hands them over ("Container"). Not with `KEEPER_RPC_URLS`. |
| `KEEPER_KEYPAIR` | The key's file, 64 numbers as `solana-keygen` writes them. Required. |
| `KEEPER_CONFIG` | The configuration file. `keeper.json` by default. |

The providers' addresses hold their API keys: logs and metrics name a provider by its place
(`rpc1`, `rpc2`…), and every log line has the addresses replaced, whatever an error quoted.

## Container

`Dockerfile` makes an image of Node and `dist/main.js`, nothing else. It runs as `node` (uid
1000), writes no file, and reads its configuration and secrets from files mounted at run
time. From the repository's root:

```sh
make keeper-image   # builds ballast-keeper:local, then runs it as below (test/image.test.ts)
docker build -f apps/keeper/Dockerfile -t ballast-keeper:local .   # the build alone
```

CI builds and runs the image the same way (the `keeper-image` job).

Behind a proxy that inspects TLS, the build needs the proxy's CA: `make keeper-image
KEEPER_BUILD_CA=proxy-ca.crt`. It is used while the dependencies are fetched, and kept in no
layer.

The secrets are files. `KEEPER_RPC_URLS_FILE` names a file of the providers' addresses, one a
line, in place of `KEEPER_RPC_URLS`; `KEEPER_KEYPAIR` names the key's file. A secret manager
that mounts secrets as files serves both: Docker's and Compose's secrets, Kubernetes'
Secrets, the Secrets Store CSI driver (Vault, AWS, Google Cloud, Azure), Vault Agent,
systemd's `LoadCredential=`. Each file belongs to uid 1000, readable by it alone. In
`keeper.json`, `http.host` is `0.0.0.0`, so that the endpoints can be published, and
`http.port` stays 9464, the port the image's health check asks. Keep `keeper.json` and
`secrets/` in `apps/keeper`, where git ignores them, and run from there:

```sh
chown 1000:1000 secrets/* && chmod 0400 secrets/*
docker run --detach --name keeper --restart unless-stopped \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  --volume "$PWD/keeper.json:/config/keeper.json:ro" \
  --volume "$PWD/secrets:/run/secrets:ro" \
  --env KEEPER_RPC_URLS_FILE=/run/secrets/rpc-urls \
  --env KEEPER_KEYPAIR=/run/secrets/keypair.json \
  --publish 127.0.0.1:9464:9464 --stop-timeout 40 \
  ballast-keeper:local
```

`keeper table` runs the same way, once: `docker run --rm` with the same files and variables,
and `table` after the image's name. `compose.example.yaml` runs the keeper under Docker
Compose. `docker ps` shows the health check's verdict, `healthy` once the accounts are
listed; `docker stop` sends SIGTERM, and the keeper exits with 0. Under Kubernetes:
`runAsUser` and `fsGroup` 1000, `readOnlyRootFilesystem`, no privilege escalation, every
capability dropped, the secrets mounted from a Secret, `terminationGracePeriodSeconds: 40`,
and `/health` as the readiness probe, not the liveness one: it fails while the key is low on
SOL, which a restart does not mend.

## Configuration

A JSON file, checked at start: a key it does not know, a value out of range or a missing
secret stop the keeper with the reason. Every key has a default; durations are in seconds.

| Key | Default | What it is |
|---|---|---|
| `programAddress` | the SDK's: the program on mainnet | The program whose accounts it serves. |
| `lookupTable` | none | The table `keeper table` made. The keeper does not run without one. |
| `table.market` | the JLP market | The klend market `keeper table` puts in the table. |
| `table.reserves` | JLP and USDC | Its reserves the accounts pin, up to 8. |
| `table.markets` | none | Phoenix markets the accounts trade, by order book, up to 8. On mainnet, list the SOL, BTC and ETH books (`PHOENIX_ORDERBOOKS` in `packages/sdk/src/venues/phoenix.ts`): without them the table misses their addresses. |
| `intervals.check` | 30 (5–60) | How often every account is checked. The threat model's AS-9 assumes a minute at most. |
| `intervals.due` | 5 (1–`check`) | How soon an account is asked again after a failure that may pass. |
| `intervals.pending` | 5 (1–20) | How often a withdrawal's record is checked for its payout, within its window of about a minute. |
| `intervals.discover` | 300 (30–3,600) | How often the program's accounts are listed again. |
| `intervals.resend` | 2 (1–10) | How often a transaction is sent again while it waits to land. |
| `intervals.tick` | 1 (0.1–5) | How long the loop sleeps between two looks at what is due. |
| `limits.maxInFlight` | 8 (1–64) | Transactions waiting to land at once. |
| `limits.maxProbes` | 8 (1–64) | Accounts checked at once. |
| `limits.maxPriorityPrice` | 50,000 (0–1,000,000) | The most it offers, in micro-lamports per compute unit. |
| `limits.rentBudget` | 2 (0–10) | Token accounts it creates for one account in a UTC day. |
| `alerts.dueAfter` | 120 (10–3,600) | An account out of band longer than this is an alert. |
| `alerts.pendingAfter` | 600 (60–86,400) | A remedy waiting on a withdrawal longer than this is an alert. |
| `alerts.minBalance` | 50,000,000 (0.05 SOL) | Below it, in lamports, the key is an alert and `/health` fails. |
| `http.host`, `http.port` | `127.0.0.1`, 9464 | Where the endpoints listen; port 0 takes a free one. |
| `rpcTimeout` | 10 (1–60) | How long one request to a provider may take. |
| `watch.every` | 60 (10–3,600) | How often the watch reads the programs and the multisig ("Watch"). |
| `watch.programs` | none | More programs to watch, by name: `{ "oracle": "<address>" }`, up to 16. A name is a letter, then up to 31 letters or digits; neither it nor the address may be one the watch reads already. |
| `watch.multisig` | none | The upgrade multisig (ADR 0014): every transaction it takes part in is an alert. Leave it empty while one key holds the program's upgrade authority, as now (`docs/ops/mainnet-launch.md`). |
| `canary.account` | none | The canary (ADR 0015, `docs/ops/canary.md`): the team's account whose owner's operations this keeper simulates ("Canary"). One keeper is enough. |
| `canary.every` | 300 (60–600) | How often a round of the canary's probes runs: ten minutes at most, so that the thirty minutes `CanaryNotProbed` looks back over hold three rounds. |
| `canary.amount` | 1,000,000 (1,000–10⁹) | What each probe deposits, borrows or withdraws, in base units of the token it moves: one JLP, one USDC. A thousand at least, so that the collateral it withdraws is worth a receipt. |

## The lookup table

A remedy names up to 42 accounts, more than a transaction holds by address. `keeper table`
makes one table of the addresses every account's remedies share: the programs, the
sysvars, the klend market and the configured reserves with their mints, vaults, oracles and
farms, Phoenix's global accounts, the mints, and each configured market's order book and
splines. It creates the table with the keeper's key, fills it, reads it back, and freezes it,
so no one can change or close it. Its rent, under 0.02 SOL, stays in it for good: a frozen
table cannot be closed. It prints the address to put in `keeper.json`. A new market or
reserve needs a new table: make one and change `lookupTable`.

## Endpoints

| Path | What it answers |
|---|---|
| `GET /health` | 200 once the accounts were listed, while every account was checked within twice `intervals.check` and the key holds at least `alerts.minBalance`; 503 with the reasons otherwise. |
| `GET /metrics` | Prometheus' text format: `keeper_ticks_total`, `keeper_accounts{state}`, `keeper_simulations_total{answer}`, `keeper_transactions_total{what,status}`, `keeper_due_to_landed_seconds`, `keeper_oldest_check_seconds`, `keeper_healthy` (1 while `/health` passes), `keeper_balance_lamports`, `keeper_rpc_errors_total{provider}`, `keeper_token_accounts_created_total`, `keeper_alerts_total{kind}`; the watch's `keeper_program_deployed_slot{program}`, `keeper_program_authority{program,authority}`, `keeper_multisig_latest_slot`, `keeper_multisig_transactions_total` and `keeper_phoenix_arenas{group}`; the canary's `keeper_canary_operation{operation,state}`, `keeper_canary_broken_rounds{operation}` and `keeper_canary_rounds_total`. |
| `GET /accounts/{address}` | The account as the keeper last found it: its outcome, what was sent or why not, since when, and since when it has been out of band (`outOfBandSince`, `null` in band). 404 for an account it does not follow. |

They tell nothing the chain does not; they listen on `127.0.0.1` unless configured.

## Alerts

Log lines at level `alert`, counted in `keeper_alerts_total{kind}`: an account's at most once in
ten minutes per account and kind, the watch's once per change, the canary's once when an
operation breaks. What to do:

| `kind` | What happened | What to do |
|---|---|---|
| `lowBalance` | The key holds less than `alerts.minBalance`. | Send it SOL. Every remedy costs a fee, and a token account it creates costs about 0.002 SOL. The keeper reads its balance every minute: `/health` passes again within one, without a restart. |
| `broken` | A remedy or a withdrawal's second step fails in simulation otherwise than the program says it should: a venue changed, or a transaction too large for the table. | Read the log line's `reason`. A venue's error is an incident: compare with the venue's announcements. A size is a table without the addresses: make a new one. |
| `outOfBand` | An account stays out of band past `alerts.dueAfter` while the keeper sends. | Look at `keeper_transactions_total` for failures and expiries: congestion (raise `limits.maxPriorityPrice`), or a provider dropping sends. Many with `what="uncross"`: a reduction keeps running out of compute on Phoenix's crossed books, and the keeper keeps sending the uncross crank on each pinned market (ADR 0012, Refinements, "a crossed book"). Read the books on Phoenix: a crossing deeper than the cranks clear between probes, or a reduction that runs out for another reason, which the log's `reason` shows. |
| `noInstruction` | The rule names an action no instruction runs (`ReduceLending`, `NoRemedy`) past `alerts.dueAfter`. | Nothing the keeper can do: the owner must act. The notifier tells them. |
| `waiting` | A remedy waits on a pending withdrawal past `alerts.pendingAfter`. | Check the withdrawal's step in the log: Phoenix's queue may be slow to pay. |
| `rentBudget` | An account's token accounts were closed again after the keeper created them `limits.rentBudget` times today. | Nothing: the owner keeps closing them, which turns their own autopilot off. It resumes the next UTC day. |
| `unreadable` | An account the program owns does not decode. | A newer program than this keeper: upgrade the keeper. |
| `programChanged` | A watched program was deployed again, its data closed, or who may upgrade it changed ("Watch"). The line names the program and its slot and authority, before and now. | Ballast's: expected right after an upgrade the team made (`docs/ops/mainnet-launch.md`), or one the multisig executed after its time lock once it holds the authority (`docs/ops/program-upgrade.md`); anything else is SEV-1 (`docs/ops/incident-response.md`, "The multisig or the program changed when nobody expected it"). A venue's: run the fork tests on a fresh snapshot now (the `fork` workflow, "Run workflow"), and watch for `broken`. Lighthouse's: nobody could upgrade it when Ballast's program let it in beside `finish_withdrawal`, so a change means the reasons for that (ADR 0009, refinement of 2026-12-05) may no longer hold. Read what changed, and ship an upgrade that takes Lighthouse off the guard's list (`programs/ballast/src/guard.rs`) unless its code is still the one reviewed and nobody can change it. |
| `multisig` | The upgrade multisig took part in a transaction: a proposal, an approval, a cancellation, an execution, or a change of its members, threshold or time lock. The line names the signature and whether it failed. | Match it with a change the members planned (`docs/ops/program-upgrade.md`). One nobody planned is SEV-1: the members cancel the proposal within the time lock. |
| `phoenixArenas` | One of Phoenix's groups of accounts (the global trader index, the active trader buffer) spans more arenas than the one Ballast's program passes ("Watch"). The line names the group and its count, before and now. | Every call of the program that names the group now fails, the remedies on Phoenix among them: SEV-1 (`docs/ops/incident-response.md`). Ship a version of the program that passes the group's arenas (`programs/ballast/src/venues/phoenix/address.rs`). |
| `canary` | An owner's operation failed in simulation on the canary otherwise than the program may refuse it for the canary's own state ("Canary"). The line names the `operation`, whether it is a step of the way out (`exit`), the `reason`, and an order's `market`. | `docs/ops/canary.md`, "An operation fails on the canary". A step of the way out broken for every owner is SEV-1. |

## Watch

Beside the accounts, each keeper reads, every `watch.every`:

- **The programs:** Ballast's, the ones it calls (klend, Kamino's farms, Phoenix's three, SPL
  Token), Lighthouse and `watch.programs`. A program's data names the slot of its last
  deployment and who may make the next one; a change of either is `programChanged`. A venue's
  deployment is how a change that breaks the adapters starts (threat model T-39): the keepers'
  `broken` tells when a remedy fails, and the fork tests on a fresh snapshot tell what else
  does. Lighthouse is not a venue: wallets add its assertions to what they sign, and Ballast's
  program lets them run beside `finish_withdrawal` because nobody can upgrade it (ADR 0009;
  threat model T-86). Its alerts are a venue's; its data names slot 294,179,293 (2024-10-07)
  and no authority. A program not on the upgradeable loader is not watched, and one that does
  not exist is looked for again at each read.
- **The upgrade multisig,** once `watch.multisig` names it: every transaction that names it,
  which every proposal, approval, cancellation and execution of Squads does. What happened
  before the keeper started is not told.
- **Phoenix's arenas:** the count of arenas in the header of the global trader index and of the
  active trader buffer, `keeper_phoenix_arenas{group}`. Ballast's program passes each group as
  its header alone; a count other than one is `phoenixArenas`, told at the first read too.
  Phoenix adds an arena with `InitializeArena`, which a redeploy of Eternal (`programChanged`)
  may precede: on mainnet (2026-12) each group spans one, and the trader index holds 170 of
  its 163,838 nodes, the buffer 810 of 119,155.

A keeper remembers nothing across a restart: its alerts tell what one run saw change. The
metrics are state, and Prometheus keeps them: its rules ("Monitoring") compare the slots and
the authority now with the last ones before, so a change while no keeper ran is told once one
runs again.

## Canary

A keeper with `canary.account` also probes the canary (ADR 0015): the team's own account,
with real money (`docs/ops/canary.md`). Every `canary.every` it reads the account, its
venues, its obligation and its idle tokens, then simulates each of its owner's operations
alone, in a transaction of its own, as an owner sends it: the owner pays the fee, and no lookup
table shortens it.

- a deposit of collateral, and a withdrawal of the receipts as much would add;
- a repayment, and a borrow;
- a deposit of margin, and a withdrawal of as much;
- on each pinned market, an order no book reaches;
- a withdrawal of USDC to the owner.

Alone, a withdrawal meets the account as it stands: a venue's change that breaks a deposit and
its withdrawal both shows on both. It sends nothing: it holds no owner's key, and a simulation
checks no signature. A reduction, a cancellation and a claim of margin are not probed: a
reduction needs the position's side, and a claim has nothing to move until Phoenix pays a
queued withdrawal. The runbook covers them with `close-all plan` (`docs/ops/canary.md`,
"Every week").

Each operation ends a round in one state:

| State | When |
|---|---|
| `runs` | Its simulation passed. |
| `refused` | The program refused it for the canary's own state: an envelope it checks after the venue acted, or the autopilot's pending withdrawal. An owner would meet the same, and the keepers' other alerts tell of it. |
| `skipped` | It was not asked: the canary lacks the idle tokens, the debt or the receipts it moves, or the owner's USDC account. |
| `broken` | Anything else: a venue's error, klend's refusal of stale prices, an error of the program's that its state does not explain, or the transaction's own. |

- **`broken` is the alert `canary`,** once when the break begins.
- **`keeper_canary_operation{operation,state}`** is 1 for the state each operation is in.
- **`keeper_canary_broken_rounds{operation}`** counts the rounds in a row each operation was broken. A round that runs it, or in which it is refused, sets it to 0; a round that skips it, or does not finish, leaves it as it was. The rules page on the second round ("Monitoring"), so one odd answer of a provider pages nobody. A keeper that restarts counts from 0 again.
- **`keeper_canary_rounds_total`** counts the rounds finished.
- **A canary the keeper cannot read** is logged as an error with the reason, and tried again a round later: its account missing, a venue not open, its obligation closed, an account that does not decode.
- **A failed RPC** is logged as a warning, and tried again sooner.

What the canary must hold, and what to do when it fails: `docs/ops/canary.md`.

## Monitoring

`prometheus/rules.yml` holds the alerting rules, written from `src/rules.ts` by
`make keeper-rules`; the tests check that each expression parses and reads only what the
keeper exports. To use them:

- scrape every keeper's `/metrics` as the job `ballast-keeper`, and load the file with
  `rule_files`;
- keep seven days of data: the rules on state look a week back;
- route by the `severity` label: `page` to whoever is on call now, `ticket` to the queue;
- group by `alertname` and `program`: several keepers fire the same alert.

| Alert | Severity | What fired it |
|---|---|---|
| `NoKeeperProtecting` | page | For two minutes, no keeper was healthy and ticking. |
| `KeeperDown`, `KeeperStuck`, `KeeperUnhealthy` | ticket | One keeper does not answer, has stopped its loop, or fails `/health`, for five minutes. |
| `KeeperRpcErrors` | ticket | A provider failed a request every ten seconds or more often, for ten minutes. |
| `RemedyBroken`, `AccountOutOfBand`, `AccountUnreadable` | page | The alerts `broken`, `outOfBand` and `unreadable` ("Alerts"). |
| `OwnerMustAct`, `RemedyWaiting` | ticket | The alerts `noInstruction` and `waiting`. |
| `BallastProgramChanged`, `BallastUpgradeAuthorityChanged` | page | Ballast's program was deployed, its data closed, or who may upgrade it changed. |
| `VenueProgramChanged`, `VenueUpgradeAuthorityChanged` | ticket | The same for a program Ballast calls, or Lighthouse ("Watch"). |
| `UpgradeMultisigActive` | page | The multisig's newest transaction is not the one before. |
| `PhoenixArenaAdded` | page | A Phoenix group spans other than one arena: the alert `phoenixArenas`. |
| `CanaryExitBroken` | page | Two rounds in a row, a step of the way out was broken on the canary: a withdrawal of collateral, margin or tokens, or a repayment ("Canary"). |
| `CanaryBroken` | ticket | The same for the canary's other operations: a deposit, a borrow, an order. |
| `CanaryNotProbed` | ticket | For ten minutes, no keeper had finished a round of the canary's probes in the thirty before. Silence it while no keeper has `canary.account` set. |
| `CanaryOperationSkipped` | ticket | For an hour, an operation was skipped on the canary: it lacks what the operation moves. |

The rules on the programs and the multisig fire for fifteen minutes after the change; the
canary's, while the break or the skip lasts. `rentBudget` needs no one, and `lowBalance` is one of
`KeeperUnhealthy`'s reasons. No test in this repository runs the rules in Prometheus: run
`promtool check rules prometheus/rules.yml`, and unit tests of the rules if you keep them,
where Prometheus runs.

## The key

It pays fees and rent and signs only its own transactions, as fee payer and as the
remedies' caller: it holds no one's funds and can send no owner instruction. It needs SOL:
under 0.02 SOL for the lookup table's rent, then the fees, and about 0.002 SOL for each token
account it creates; 0.1 SOL is a comfortable start, and `lowBalance` says when to send more.
Keep its file readable by the keeper's user only. The program stores no keeper, so rotating
the key is: start with a new key, then move the old one's SOL to it. In a container, that is
the new key's file in place of the old one, and a restart (`docker compose restart keeper`);
the log's `the keeper started` names the key it runs with. A frozen table needs no key.

## Several keepers

Several instances, in several regions or with different providers, are safe: a remedy the
first one landed changes what the rule decides, so another's fails its precondition and
costs only its fee. The keeper keeps nothing that matters: a restart learns everything from
the chain, and runs a withdrawal's second step at once.

## Tests

`@ballast/keeper/cli` exports the commands, `main(argv, io)`, for the end-to-end test
(`fork/e2e`, `make e2e`), which runs `keeper table` and `keeper run` in-process against the
program's SBF build on the fork's JSON-RPC node (ADR 0018) and sees the keeper top up the
trading venue after a rally. Nothing else imports the keeper.

```sh
pnpm --filter @ballast/keeper test
```

They run the keeper against a fake chain (`test/fake.ts`): it decodes what the keeper signs,
checks the payer's signature and the preflight, and models the program's answers, Phoenix's
crank and its uncross crank on crossed books, the associated token program and the lookup
table program. On the fork, with the program's SBF build, a reduction that runs out of
compute on crossed books lands after the uncross crank the keeper sends
(`fork/tests/deployed/autopilot.rs`).

`make keeper-image` builds the image and runs it as "Container" says, against a fake RPC
(`test/image.test.ts`): with `docker run`, and with `compose.example.yaml`, where the first
provider is down, the key is rotated and the new one is low on SOL. Without `KEEPER_IMAGE`,
`pnpm test` skips them.
