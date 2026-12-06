# Notifier

Crossfeed's Telegram bot (`ballast-plan.md`, 6.4). It tells the chats that follow an account
what the autopilot did on it, in the words the site's history uses, and plays the crash
test of 5–6 February 2026 as an example of those messages.

## Run

```sh
cp .env.example .env   # then put the bot's token in it
pnpm --filter @ballast/notifier start
```

`start` builds one file, `dist/main.js`, and runs it with Node 22. The file needs nothing
beside it but `.env`.

| Variable | What it is |
|---|---|
| `TELEGRAM_BOT_TOKEN` | The bot's token from @BotFather. Required. |
| `RPC_URL` | A Solana RPC endpoint. Without it the bot answers commands and plays the example, and reads no account. |
| `SITE_URL` | The site's address, `https://…`. With it a message links the account's history or overview; the bot links nothing else. |
| `NOTIFIER_STORE` | Where subscriptions are kept. `data/subscriptions.json` by default. |
| `KEEPER_URL` | The keeper's address, `http://…` (`apps/keeper`, `http.host` and `http.port`). With it followers are told what only the keeper knows, once for each time an account needs something done: the autopilot needs help, the reduction on Phoenix is delayed by a crossed book, a remedy waits on a pending withdrawal, a venue refuses a remedy. Without it they are told what the chain's events say. |

Neither the token nor the RPC's or the keeper's address is written to the log.

The bot's picture is [`avatar.png`](avatar.png), Crossfeed's mark: send it to @BotFather with
`/setuserpic`. Telegram keeps it, so the bot doesn't set it itself.

What the keeper's withdrawal step reports (`queued`, `windowOpen`) is not relayed yet, and a
wait on a pending withdrawal is rarely seen: the keeper writes both into one field
(`ballast-tech.md`, remark B13.1).

## Run on a server

The image builds (checked on 5 December 2026: 240 MB, one file and Node, run as `node`,
with no `.env` in any stage) and, started without a token, stops and says so. It has not
run with a token in a container yet.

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

- `/watch <address>` follows an account, and so does the site's link `t.me/<bot>?start=<address>`.
  Following takes no signature: a chat asks for itself, and what it is told is what anyone
  reads on the chain.
- Every 20 seconds it reads the followed accounts' new transactions (`readHistory` of the
  SDK, no indexer) and sends a message for each action of the autopilot, each finished or
  unpaid withdrawal of its, and each change of settings that waits or took effect on its own.
- At the same check it reads how each followed account stands (`readAccount` and
  `readingState` of the SDK) and tells its followers when its health changed: for the worse,
  before the autopilot or a liquidator acts on it, and back.
- `/status` answers with the health and the headroom of the chat's accounts, or of the one
  named after it, in the words of the account's header on the site.
- Until the program is on the chain the RPC reads, it reads nothing and says so.
- `/example` sends the messages the crash test's account would have produced. Each says it
  is an example.

## What it keeps

A chat's number, the accounts it follows, and per account the last transaction and the last
health told, in one JSON file only the service's user can read. `/stop` deletes everything about a chat, and a
chat that blocks the bot is forgotten.

## Not here yet

Email and push, the choice of events, a threshold of headroom the follower sets (health
is told by the levels the site shows), and subscription by a wallet's signature for
channels where it matters.
