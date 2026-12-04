# Ballast

One Solana account across Kamino and Phoenix that keeps each venue solvent while the portfolio as a whole is healthy. No shared pool, no admin key over funds, withdrawals only to the owner.

Status: early development. The risk math and the decision rule (phase 1) are in place, with a backtest on price history that chose their default settings. The mainnet fork for tests is in place (phase 0.2). The on-chain program has begun (phase 2): accounts, settings with a time lock and events, tested on the host. Building it for Solana (SBF), and every instruction that calls a venue, wait on the SBF toolchain. The UX groundwork (phase 7) is in place: users, principles, screens, copy, risk visualization, design tokens, accessibility requirements, and a clickable prototype checked for accessibility in a browser. Usability tests and the global update of the interface come after the implementation.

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
| [`docs/reference/`](docs/reference) | The program's interface, generated from its source: [instructions](docs/reference/instructions.md), [accounts](docs/reference/accounts.md), [events](docs/reference/events.md), [errors](docs/reference/errors.md), and the venues' data it reads in place, [venues](docs/reference/venues.md) | English |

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

The on-chain program (`programs/ballast/`) is written with Pinocchio (ADR 0004). Until it builds for Solana here, its tests run on the host: a harness hands each instruction the loader's input, and the runtime is modeled behind a trait, `Env`: time, rent, addresses, the System program and events. Instructions that call Kamino or Phoenix are tested on the fork once the program builds for SBF. `make rust-check` runs the tests. The program's interface is written down from its source: vectors of every instruction, account, event and error for the SDK (`programs/ballast/vectors/`, ADR 0004 and 0005) and references for people (`docs/reference/`). `make vectors` rewrites them after an intended change, and the tests fail while one is stale.

## Prototype

A clickable prototype of the app for usability tests (`apps/prototype/`). Its numbers come from the real decision rule on a model of the strategy, and no transaction is sent anywhere. A bar at the top lets the facilitator pick a scenario, the language and the theme, and make things go wrong: data out of date, a venue with problems, a wallet that refuses to sign.

```bash
pnpm --filter @ballast/prototype dev
```

```bash
make ux-check
```

`make ux-check` builds the prototype and checks it in Chromium on every screen of every scenario: axe against WCAG 2.2 A and AA, layout at 320, 768 and 1280 px, the keyboard and focus, target sizes, reduced motion and contrast themes (`docs/ux/accessibility.md`, «Как проверяем»). CI runs it on every pull request. The first run downloads Chromium for Playwright. On Linux without the libraries Chromium needs, `pnpm --filter @ballast/prototype exec playwright install --with-deps chromium` installs them too.

For a usability session (phase 7) the prototype is one HTML file that opens from disk or any static host, offline. `make ux-check` opens it from disk with the network off and goes through a session in it.

```bash
make prototype-html
```

## Mainnet fork

Tests of how Ballast meets Kamino and Phoenix run on a fork of mainnet: the venues' own programs and accounts, loaded from a snapshot into LiteSVM, with control over prices and time (ADR 0003). On it, a plain Kamino account deposits JLP, borrows USDC and is liquidated when JLP crashes, which is what the crash test compares Ballast with. The snapshot is fetched, never committed:

```bash
make fork
```

`make fork` fetches a snapshot into `fork/snapshot/` (`make fork-snapshot`, about 17 MB, from the public RPC unless `BALLAST_FORK_RPC` is set) and runs the fork tests on it (`make fork-test`). `make check` skips these tests. What the snapshot holds is listed in `fork/accounts.toml`; its manifest records where and when it was taken.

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
apps/prototype/            the clickable prototype for usability tests, and its checks in a browser
programs/ballast/          the on-chain program (Pinocchio, ADR 0004), tested on the host
fork/                      the mainnet fork for tests: snapshot script and LiteSVM harness (ADR 0003)
docs/adr/                  architecture decision records
docs/ux/                   users, UX principles, screens, flows, voice and tone, the glossary, design system, accessibility
docs/research/             research notes on Kamino, Phoenix, Jupiter, and the backtest
docs/security/             the threat model
docs/reference/            the program's instructions, accounts, events and errors, generated from its source
```

The keeper and web app are added in later phases (see `ballast-plan.md`).
