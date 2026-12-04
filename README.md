# Ballast

One Solana account across Kamino and Phoenix that keeps each venue solvent while the portfolio as a whole is healthy. No shared pool, no admin key over funds, withdrawals only to the owner.

Status: early development. The risk math and the decision rule (phase 1) are in place, with a backtest on price history that chose their default settings. The mainnet fork for tests is in place (phase 0.2). The on-chain program waits on the Solana (SBF) toolchain.

## Documents

| Document | What it is | Language |
|---|---|---|
| [`ballast.md`](ballast.md) | Product: problem, users, scenarios, security model | Russian |
| [`ballast-tech.md`](ballast-tech.md) | Architecture skeleton, invariants, open questions, decision journal | Russian |
| [`ballast-plan.md`](ballast-plan.md) | Full implementation plan by phases, quality bar, test strategy | Russian |
| [`docs/decision-rule.md`](docs/decision-rule.md) | The autopilot's decision rule in plain language, with examples | Russian |
| [`docs/adr/`](docs/adr) | Architecture decision records | English |
| [`docs/research/`](docs/research) | Verified facts about external protocols; the backtest of the decision rule | English |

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
packages/sdk/              TypeScript SDK shared by every client
fork/                      the mainnet fork for tests: snapshot script and LiteSVM harness (ADR 0003)
docs/adr/                  architecture decision records
docs/research/             research notes on Kamino, Phoenix, Jupiter, and the backtest
```

The on-chain program, keeper and web app are added in later phases (see `ballast-plan.md`).
