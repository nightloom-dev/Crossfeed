# Indexer

Crossfeed's indexer and API ([ADR 0017](../../docs/adr/0017-indexer.md)). It reads the
program's events from the chain, keeps them in one SQLite file, folds each account's into its
history and figures, and serves them, with the product's global metrics, on a small read-only
HTTP API whose contract is [`openapi.json`](openapi.json). By default it indexes the program
on mainnet, `HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp`.

It never touches money and is on no safety path: it signs nothing, sends nothing, and holds
no key. The keeper, the web app and the notifier work without it.

## Run

From `services/indexer`, after `make install` at the repository's root:

```sh
cp .env.example .env                 # the RPC providers
cp indexer.example.json indexer.json
pnpm start                           # builds dist/main.js and runs it
```

`dist/main.js` needs Node 22.13 or later and nothing beside it but its configuration and
`.env`. Its commands:

| Command | What it does |
|---|---|
| `node dist/main.js` (or `run`) | Indexes the program from its first transaction, then follows it, and serves the API. SIGINT or SIGTERM stop it once the tick under way ends. |
| `node dist/main.js rebuild` | Empties the store and indexes the program again from its first transaction, then stops. For a store of another version, or one in doubt. |
| `node dist/main.js rederive` | Writes every account's derived data again from the events kept, without the chain and without RPC addresses. |

Exit codes: 0 stopped, 2 a command line or configuration it refused or a store of another
version (`rebuild` replaces it), 1 anything else. Stopping is safe at any moment, even by
`kill -9`: every write is whole or absent, and the next start goes on from what is kept.
Node prints a warning that `node:sqlite` is experimental; `start` and the image turn it off
(ADR 0017, "Storage").

| Variable | What it is |
|---|---|
| `INDEXER_RPC_URLS` | RPC providers, in order of preference, separated by commas or lines. `https://` only, but for `localhost`, `127.0.0.1` and `[::1]`. Required for `run` and `rebuild`, unless the next is set. |
| `INDEXER_RPC_URLS_FILE` | A file of the same addresses, one a line: how a secret manager hands them over. Not with `INDEXER_RPC_URLS`. |
| `INDEXER_CONFIG` | The configuration file. `indexer.json` by default. |

The providers' addresses hold their API keys: logs and metrics name a provider by its place
(`rpc1`, `rpc2`…), and every log line has the addresses replaced, whatever an error quoted.

## Configuration

A JSON file, checked at start: a key it does not know or a value out of range stop the
indexer with the reason. Every key has a default; durations are in seconds.

| Key | Default | What it is |
|---|---|---|
| `programAddress` | the SDK's: the program on mainnet | The program whose events it indexes. |
| `database` | `data/indexer.sqlite` | The SQLite file, made with its directory. |
| `poll` | 10 (1–300) | How long a tick waits after the last. |
| `limits.pageSize` | 1,000 (1–1,000) | Signatures one listing asks a node for. |
| `limits.fetchAtOnce` | 4 (1–32) | Transactions fetched at once. |
| `staleAfter` | 300 (3 × `poll` – 86,400) | `/health` fails when no tick ended well for this long. |
| `http.host`, `http.port` | `127.0.0.1`, 8080 | Where the API listens; port 0 takes a free one. |
| `http.allowOrigin` | `*` | `Access-Control-Allow-Origin` of every answer, for the web app on another origin; `null` sends none. |
| `rpcTimeout` | 10 (1–60) | How long one request to a provider may take. |

## API

`openapi.json` is the contract, OpenAPI 3.1; the contract tests hold real answers to it.
Everything is `GET` (and `HEAD`; other methods get 405), JSON but for `/metrics`,
`cache-control: no-store`, and never logged.

| Path | What it answers |
|---|---|
| `/v1/metrics` | The product's metrics over every account, and the ones the events cannot give, with why (ADR 0017, "Global metrics"). 503 before the first tick. |
| `/v1/accounts` | Accounts by address, `?owner=` for one wallet's, paged by `?after=`. |
| `/v1/accounts/{address}` | An account's figures: owner, creation, settings, flows, the autopilot's work, withdrawals, gaps. 404 while none of its events is indexed. |
| `/v1/accounts/{address}/events` | Its events, newest first, paged by `?before=<seq>`, as are the next three. |
| `/v1/accounts/{address}/protections` | The remedies the autopilot ran on it. |
| `/v1/accounts/{address}/withdrawals` | The autopilot's withdrawals for it, and whether each was paid. |
| `/v1/accounts/{address}/settings` | Its settings changes. |
| `/health` | 200 while a tick ended well within `staleAfter`, 503 otherwise; with the finalized slot, what waits to finalize and what could not be read. |
| `/metrics` | Prometheus' text format: `indexer_ticks_total{result}`, `indexer_rpc_errors_total{provider}`, `indexer_rollbacks_total`, `indexer_quarantined_total`, `indexer_last_tick_timestamp_seconds`, `indexer_finalized_slot`, `indexer_transactions{status}`, `indexer_unsettled_transactions`, `indexer_dirty_accounts`, `indexer_accounts`, `indexer_incomplete_accounts`, and ADR 0015's totals: `indexer_collateral_net{mint}`, `indexer_margin_counter`, `indexer_autopilot_margin{direction}`. |

Every `/v1` answer takes `?commitment=finalized` for only what can no longer be rolled back;
the default, `confirmed`, holds everything landed, each item saying which it is. A list holds
50 items unless `?limit=` asks for 1 to 100, and is `{ "items": [...], "next": ... }`, where
`next` is the cursor of the following page, `null` on the last. A parameter it does not know
is refused with 400, never ignored. 64-bit integers are decimal strings. `/v1` changes only
by adding fields.

## What it keeps

The program's transactions (signature, slot, whether finalized, what they gave), their
events as the SDK decoded them, and what is derived from them. All of it is public on the
chain. Nothing about who reads the API is kept or logged: no address, no path, no header.
The file can be deleted at any time; `rebuild` makes it again from the chain.

## Container

`Dockerfile` makes an image of Node and `dist/main.js`, run as `node` (uid 1000), with a
volume at `/app/data` for the store. No test or CI job builds it. The build runs from the
repository's root; the rest from `services/indexer`, where git ignores `indexer.json` and
`secrets/`:

```sh
docker build -f services/indexer/Dockerfile -t crossfeed-indexer .
cd services/indexer
chown 1000:1000 secrets/rpc-urls && chmod 0400 secrets/rpc-urls
docker run -d --name crossfeed-indexer --restart unless-stopped \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  --volume crossfeed-indexer:/app/data \
  --volume "$PWD/indexer.json:/config/indexer.json:ro" \
  --volume "$PWD/secrets:/run/secrets:ro" \
  --env INDEXER_CONFIG=/config/indexer.json \
  --env INDEXER_RPC_URLS_FILE=/run/secrets/rpc-urls \
  --publish 127.0.0.1:8080:8080 crossfeed-indexer
```

In `indexer.json` there, `http.host` is `0.0.0.0` so that the API can be published, and
`database` stays `data/indexer.sqlite`, in the volume. `rebuild` and `rederive` run the same
way, the running container stopped first: `--rm` in place of `-d`, `--name` and `--restart`,
and `node main.js rebuild` (or `rederive`) after the image's name.

## Tests

```sh
pnpm --filter @ballast/indexer test
```

They run the indexer against a fake chain (`test/fake.ts`) that answers the four RPC methods
it reads, with transactions built from the program's event vectors: backfill and tail,
rollbacks, quarantine, rebuild and rederive. The contract tests hold real answers to
`openapi.json`. No test runs the indexer against the program's SBF build on the fork.

## Not here

Account snapshots over time, fills on Phoenix and anything else a venue's own events hold,
alerts on ADR 0015's totals (the metrics are there; the thresholds are the operator's), and
a provider's bulk history method in place of one `getTransaction` a transaction.
