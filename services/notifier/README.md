# Notifier

Crossfeed's Telegram bot. It tells the chats that follow an account what the autopilot did on
it, in the words the site's history uses, and plays the crash test of 5–6 February 2026 as an
example of those messages. It reads the chain through the SDK, without the indexer, and holds
no key.

## Run

From `services/notifier`, after `make install` and `make wasm` at the repository's root (the
bot bundles the decision rule):

```sh
cp .env.example .env   # then put the bot's token in it
pnpm start
```

`start` builds one file, `dist/main.js`, and runs it with Node 22. The file needs nothing
beside it but `.env`.

| Variable | What it is |
|---|---|
| `TELEGRAM_BOT_TOKEN` | The bot's token from @BotFather. Required: without it the process exits with 1. |
| `RPC_URL` | A Solana mainnet RPC endpoint. Without it the bot answers commands and plays the example, and reads no account. |
| `SITE_URL` | The site's address, `https://…`. With it a message links the account's history or overview; the bot links nothing else. |
| `NOTIFIER_STORE` | Where subscriptions are kept. `data/subscriptions.json` by default. |
| `KEEPER_URL` | The keeper's endpoints, `http://…` or `https://…` (`apps/keeper`, `http.host` and `http.port`, 9464 by default). With it followers are told what only the keeper knows, once for each time an account needs something done: the autopilot needs help, the reduction on Phoenix is delayed by a crossed book, a remedy waits on a pending withdrawal, a venue refuses a remedy. Without it they are told what the chain's events say. |

Neither the token nor the RPC's or the keeper's address is written to the log.

The bot's picture is [`avatar.png`](avatar.png), Crossfeed's mark: send it to @BotFather with
`/setuserpic`. Telegram keeps it, so the bot doesn't set it itself.

## Run on a server

The image holds Node and one file, runs as `node`, and keeps the subscriptions in a volume at
`/app/data`; `.env` files stay out of the build (`Dockerfile.dockerignore`). Started without a
token, it stops and says so. No test or CI job builds it.

```sh
docker build -f services/notifier/Dockerfile -t crossfeed-notifier .
docker run -d --name crossfeed-notifier --restart unless-stopped \
  --env-file services/notifier/.env -v crossfeed-notifier:/app/data crossfeed-notifier
docker logs -f crossfeed-notifier
```

The build needs nothing installed but Docker: it compiles the decision rule and bundles the
service itself. Docker takes the values of `.env` as they are written, so no quotes around
them. One process reads a bot's messages at a time: stop the service wherever else it runs
with the same token before starting it here.

## What it does

- `/watch <address>`, or an address alone, follows an account, and so does the site's link
  `t.me/<bot>?start=<address>`. A chat follows five accounts at most. Following takes no
  signature: a chat asks for itself, and what it is told is what anyone reads on the chain.
- Every 20 seconds it reads the followed accounts' new transactions (`readHistory` of the
  SDK) and sends a message for each action of the autopilot, each finished or unpaid
  withdrawal of its, and each change of settings that waits or took effect on its own. What
  an account did before it was followed is not told.
- At the same check it reads how each followed account stands (`readAccount` and
  `readingState` of the SDK) and tells its followers when its health changed: for the worse,
  before the autopilot or a liquidator acts on it, and back.
- `/status` answers with the health and the headroom of the chat's accounts, or of the one
  named after it, in the words of the account's header on the site.
- `/unwatch <address>` stops following one, `/list` names the chat's accounts, `/test` sends a
  test message, `/help` lists the commands.
- `/example` sends the messages the crash test's account would have produced. Each says it
  is an example.
- If the program is not on the chain the RPC reads, it reads no account and says so.

## What it keeps

A chat's number, the accounts it follows, and per account the last transaction and the last
health told, in one JSON file only the service's user can read. `/stop` deletes everything
about a chat, and a chat that blocks the bot is forgotten.

## Limits

- At most 100 of an account's transactions between two checks are read; older ones in a
  larger burst are skipped.
- What the keeper's withdrawal step reports (`queued`, `windowOpen`) is not relayed, and a
  remedy waiting on a pending withdrawal is rarely told: the keeper reports both in the one
  `outcome` of `/accounts/{address}`, and the step replaces the wait within seconds.
- Telegram only: no email or push, no choice of events, no headroom threshold the follower
  sets (health is told by the levels the site shows), and no subscription by a wallet's
  signature.

```sh
pnpm --filter @ballast/notifier test
```
