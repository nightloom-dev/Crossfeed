<img src="apps/web/public/favicon.svg" alt="" width="64" height="64">

# Crossfeed

One Solana account across Kamino and Phoenix that keeps each venue solvent while the portfolio as a whole is healthy. No shared pool, no admin key over funds, withdrawals only to the owner.

The code, the packages and the documents call the project by its working name, Ballast.

![The home page: what goes wrong with a hedged position and what Crossfeed does, the example's numbers without it and with it, and a drawing of money flowing between Kamino and Phoenix](docs/screenshots/home.png)

Built for the Solana hackathon "Perps and Prediction Markets" (December 2026). Everything in this repository was written during it: the first commit is of 3 December 2026.

## The problem

A hedged position lives on two venues. JLP is collateral on Kamino with a USDC loan against it; shorts on Phoenix cancel JLP's exposure to crypto. The portfolio as a whole is neutral, but each venue sees only its half:

- crypto rises, the shorts lose, and Phoenix liquidates the hedge, although the collateral on Kamino has just gained as much;
- crypto falls, the collateral loses, and Kamino liquidates the loan, although the shorts are in profit.

Whoever runs this by hand watches two venues and moves USDC between them in time, at any hour.

## What Crossfeed does

Both positions belong to one program account. When a venue runs short while the other has room, the autopilot moves USDC between them: spare margin from Phoenix repays part of the Kamino loan, or a loan against the collateral tops up the margin on Phoenix. Anyone may send the autopilot's instructions, and the program itself checks that the move is due and how large it may be, so protection does not depend on a server of ours. The decision rule is one piece of Rust: the program runs it on chain and the site runs the same code as WebAssembly, so what the screen forecasts is what the program does.

![How money moves: on a fall of 18% the lines run from Phoenix, which has room, to Kamino, which runs short; a slider sets the price move](docs/screenshots/flow.png)

## Why Solana

One transaction touches Kamino and Phoenix from one program account, so a move between the venues is atomic: money never waits in between. Instructions that anyone can send are cheap enough to try on every price update.

## What to look at

| What | Where | State |
|---|---|---|
| The wallet check: any mainnet wallet's Kamino and Phoenix positions, at what price move each venue liquidates them, and what Crossfeed would change | `apps/web`, `/` | Reads mainnet, needs no wallet connection |
| The crash test: two identical accounts on one price history, with the autopilot and without it | `apps/web`, `/crash-test` | A model with the real decision rule; no chain |
| An account: headroom, where the money is, the venues' health, the autopilot's mode and settings, history, what closing everything returns | `apps/web`, `/account/example` | The example needs no chain; a real account is read from mainnet |
| The owner's actions: create an account in three steps (the account with Kamino, the Phoenix trading account registered through Phoenix's own API, then its markets), add and withdraw funds, the loan, the autopilot's mode and thresholds behind a time lock, opening the hedged JLP strategy step by step, closing everything with the command line tool's own run | `apps/web` | Built on the SDK's instruction builders, which are checked against the program's test vectors; not exercised on chain, since the program is not deployed |
| Notifications in Telegram: a bot tells an account's followers what the autopilot did, in the words of the history screen | `services/notifier` | Not hosted yet: it runs where it is started (`services/notifier/README.md`). It answers commands and plays the February 2026 example; it watches the chain once the program is deployed, and with the keeper's address it also tells what only the keeper knows: the autopilot needs help, or a reduction on Phoenix is delayed |
| Every flow end to end, with scenarios of a crash and of things going wrong | `apps/prototype` | A clickable prototype on the real decision rule; sends nothing |
| The program, the fork of mainnet, the backtest | `programs/ballast`, `fork/`, `crates/` | See "Status" and the sections below |

![The crash test: an invented 25% rise in 12 hours and the way back. Without Crossfeed the hedge is liquidated and $16,153 is left of $20,000; with Crossfeed the autopilot moves money six times and the account keeps its $20,000](docs/screenshots/crash-test.png)

![An account's overview](docs/screenshots/account.png)

![What closing everything would return, step by step](docs/screenshots/close.png)

## Status

Early development. The risk math and the decision rule (phase 1) are in place, with a backtest on price history that chose their default settings. The mainnet fork for tests is in place (phase 0.2). The on-chain program has begun (phase 2): accounts, settings with a time lock and events, tested on the host. It builds for Solana (SBF), and the fork runs every instruction through that build, beside the venues' mainnet programs; it is not deployed to any cluster. The UX groundwork (phase 7) is in place: users, principles, screens, copy, risk visualization, design tokens, accessibility requirements, and a clickable prototype checked for accessibility in a browser. Usability tests and the global update of the interface come after the implementation.

## Documents

| Document | What it is | Language |
|---|---|---|
| [`ballast.md`](ballast.md) | Product: problem, users, scenarios, security model | Russian |
| [`ballast-tech.md`](ballast-tech.md) | Architecture skeleton, invariants, open questions, decision journal | Russian |
| [`ballast-plan.md`](ballast-plan.md) | Full implementation plan by phases, quality bar, test strategy | Russian |
| [`docs/decision-rule.md`](docs/decision-rule.md) | The autopilot's decision rule in plain language, with examples | Russian |
| [`docs/ux/`](docs/ux) | Users and their tasks, UX principles, screens, flows, voice and tone, the glossary, risk visualization, the design system, accessibility | Russian |
| [`docs/adr/`](docs/adr) | Architecture decision records | English |
| [`docs/research/`](docs/research) | Verified facts about external protocols; the backtest of the decision rule | English |
| [`docs/security/threat-model.md`](docs/security/threat-model.md) | Threat model: assets, trust boundaries, threats with their mitigations and tests, open decisions, the attack-test matrix | English |
| [`docs/ops/`](docs/ops) | Runbooks: [the first mainnet deployment, for the hackathon](docs/ops/mainnet-launch.md), [program upgrades](docs/ops/program-upgrade.md), [incidents](docs/ops/incident-response.md), [the canary](docs/ops/canary.md) | English |
| [`docs/reference/`](docs/reference) | The program's interface, generated from its source: [instructions](docs/reference/instructions.md), [accounts](docs/reference/accounts.md), [events](docs/reference/events.md), [errors](docs/reference/errors.md), and the venues' data it reads in place, [venues](docs/reference/venues.md); what each instruction costs on the fork, [compute](docs/reference/compute.md) | English |

## Quick start

Prerequisites:
- [rustup](https://rustup.rs). The pinned toolchain from `rust-toolchain.toml`, with its WebAssembly target, installs itself on first use.
- Node.js 22 with corepack: `corepack enable`. The pnpm version comes from `package.json`.
- `make`.
- Python 3.11 or newer, only to fetch the mainnet snapshot (`make fork-snapshot`) and the backtest's prices (`make backtest-data`).

```bash
make check
```

`make check` formats, lints, typechecks and tests everything. CI runs the same targets. Other targets: `make help`.

## Program

The on-chain program (`programs/ballast/`) is written with Pinocchio (ADR 0004). `make sbf` builds it for Solana, with Solana's own tools: `scripts/toolchains.py` downloads them once and checks them against pinned hashes. Its tests run on the host: a harness hands each instruction the loader's input, and the runtime is modeled behind a trait, `Env`: time, rent, addresses, the System program and events. `make rust-check` runs the tests. On the fork, every instruction runs through the SBF build, its calls into Kamino and Phoenix reaching their mainnet programs (`fork/tests/deployed/`), and what each costs is written to [compute](docs/reference/compute.md); `make fork-test` builds the program first. The program's interface is written down from its source: vectors of every instruction, account, event and error for the SDK (`programs/ballast/vectors/`, ADR 0004 and 0005) and references for people (`docs/reference/`). `make vectors` rewrites them after an intended change, and the tests fail while one is stale.

## Web app

The app (`apps/web/`) reads the chain through `/rpc` on its own origin. The development server passes that to the public mainnet RPC, which is slow and limits requests; `BALLAST_DEV_RPC` names another one. An RPC's key stays on the server: it never goes into a `VITE_*` variable, which would put it into the bundle. Against the fork's node (`make fork-rpc`), set `BALLAST_DEV_RPC=http://127.0.0.1:8899` and `VITE_PHOENIX=chain`: the app then reads Phoenix from the chain alone, since Phoenix's API knows only mainnet.

```bash
pnpm install
pnpm --filter @ballast/web dev
```

The site is in English. Without a wallet it shows the wallet check, the crash test and the example account. With a wallet (any that speaks the Wallet Standard and signs Solana transactions) it adds the owner's screens; they simulate each transaction before the wallet is asked to sign.

It deploys to Vercel as static files and one function, `/rpc`, which passes only the clients' own calls on to the RPC named by a server-side variable (`apps/web/vercel/README.md`). Before a live run on mainnet, `apps/preflight` checks, reading only, that the program, the venues, the keeper and the owner's wallet are ready.

## Prototype

A clickable prototype of the app for usability tests (`apps/prototype/`). Its numbers come from the real decision rule on a model of the strategy, and no transaction is sent anywhere. A bar at the top lets the facilitator pick a scenario, the language and the theme, and make things go wrong: data out of date, a venue with problems, a wallet that refuses to sign.

```bash
pnpm --filter @ballast/prototype dev
```

```bash
make ux-check
```

`make ux-check` builds the prototype and checks it in Chromium on every screen of every scenario: axe against WCAG 2.2 A and AA, layout at 320, 768 and 1280 px, the keyboard and focus, target sizes, reduced motion and contrast themes (`docs/ux/accessibility.md`, «Как проверяем»). It then builds the web app and checks its screens the same way: axe in both themes, layout at the three widths, what a visitor without a wallet does, the content security policy and the first screen's budget of code, all with the network closed. CI runs it on every pull request. The first run downloads Chromium for Playwright. On Linux without the libraries Chromium needs, `pnpm --filter @ballast/prototype exec playwright install --with-deps chromium` installs them too.

For a usability session (phase 7) the prototype is one HTML file that opens from disk or any static host, offline. `make ux-check` opens it from disk with the network off and goes through a session in it.

```bash
make prototype-html
```

## Mainnet fork

Tests of how Ballast meets Kamino and Phoenix run on a fork of mainnet: the venues' own programs and accounts, loaded from a snapshot into LiteSVM, with control over prices and time (ADR 0003). On it, a plain Kamino account deposits JLP, borrows USDC and is liquidated when JLP crashes, which is what the crash test compares Ballast with. The snapshot is fetched, never committed:

```bash
make fork
```

`make fork` fetches a snapshot into `fork/snapshot/` (`make fork-snapshot`, about 17 MB, from the public RPC unless `BALLAST_FORK_RPC` is set) and runs the fork tests on it (`make fork-test`). `make check` skips these tests. What the snapshot holds is listed in `fork/accounts.toml`; its manifest records where and when it was taken. `make fork-fuzz` runs the long run of random instruction sequences on the program's SBF build, every invariant checked after each step (ADR 0011), and `make mutants-fork` breaks each of the program's checks in turn to show the sequences catch it. `make fork-rpc` serves the fork, the program's build deployed, as a JSON-RPC node on `http://127.0.0.1:8899` (ADR 0018), so that the SDK, the keeper, close-all and the site run against the program as against mainnet; its own `fork_` methods move time and prices, set token balances and onboard a Phoenix trader. `make e2e` runs the SDK, the keeper and close-all through that node, as an owner and a keeper would, from a new account to everything back in the owner's wallet.

## Backtest

The decision rule replayed on minute prices of SOL, ETH and BTC since 2024, with models of Kamino and Phoenix and no chain. It answers how often the autopilot should check the account and which band to keep on Phoenix (`docs/research/backtest.md`). The prices are Binance's market data, fetched and never committed:

```bash
make backtest-data
```

```bash
make backtest
```

`make backtest-data` fetches about 230 MB into `crates/ballast-backtest/data/`. `make backtest` runs the study and rewrites `docs/research/backtest-results.md`.

## Layout

```
crates/ballast-math/       risk math and the autopilot decision rule (pure Rust, no chain dependencies)
crates/ballast-math-wasm/  the same rule as WebAssembly for TypeScript (ADR 0002)
crates/ballast-backtest/   the rule replayed on price history, with models of the venues (no chain)
packages/math/             @ballast/math: the WebAssembly rule with a typed API, checked against golden vectors
packages/copy/             @ballast/copy: every word the user reads, in Russian and English, with the glossary and number formats
packages/tokens/           @ballast/tokens: colors for both themes, type, spacing and motion, as TypeScript and CSS variables, with contrast checks
packages/sdk/              TypeScript SDK shared by every client
packages/ui/               @ballast/ui: the components and styles the prototype and the web app share
apps/web/                  the web app: the wallet check, the account's screens, the crash test
apps/prototype/            the clickable prototype for usability tests, and its checks in a browser
apps/preflight/            read-only checks before a live run on mainnet
services/notifier/         the Telegram bot: what the autopilot did, told to an account's followers
programs/ballast/          the on-chain program (Pinocchio, ADR 0004), tested on the host
fork/                      the mainnet fork for tests: snapshot script and LiteSVM harness (ADR 0003)
docs/adr/                  architecture decision records
docs/ux/                   users, UX principles, screens, flows, voice and tone, the glossary, design system, accessibility
docs/research/             research notes on Kamino, Phoenix, Jupiter, and the backtest
docs/security/             the threat model
docs/reference/            the program's instructions, accounts, events and errors, generated from its source
```

The keeper is added in a later phase (see `ballast-plan.md`).
