<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
    <img src="docs/assets/logo-light.svg" alt="Crossfeed" width="440">
  </picture>
</p>

<h1 align="center">Liquidation protection for hedged positions</h1>

<p align="center">
  <strong>Keeps each venue of a hedged position solvent while the portfolio as a whole is healthy.</strong><br>
  One Solana account holds JLP and a USDC loan on Kamino and shorts on Phoenix; an on-chain autopilot moves USDC between them in one transaction.
</p>

<p align="center">
  Website: <a href="https://crossfeed-three.vercel.app/"><strong>crossfeed-three.vercel.app</strong></a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
  <a href="https://github.com/nightloom-dev/Crossfeed/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/nightloom-dev/Crossfeed/ci.yml?branch=main&label=CI" alt="CI status"></a>
  <a href="https://solscan.io/account/HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp"><img src="https://img.shields.io/badge/Solana-mainnet-9945FF?logo=solana&logoColor=white" alt="Program on Solana mainnet"></a>
  <a href="https://github.com/nightloom-dev/Crossfeed/commits/main"><img src="https://img.shields.io/github/last-commit/nightloom-dev/Crossfeed" alt="Last commit"></a>
</p>

<p align="center">
  <a href="#status">Status</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#testing-and-verification">Testing</a> ·
  <a href="#security">Security</a> ·
  <a href="#documentation">Documentation</a>
</p>

![The home page: "Hedged positions still get liquidated. Crossfeed moves the money in time." Beside it, the example Hedged JLP strategy at 2× on $20,000: without Crossfeed it withstands a rise of 14% and a fall of 46%, and keeps $16,153 after a 25% spike and back; with Crossfeed, 62%, over 90% and $20,000. Below, a drawing of USDC flowing from Phoenix, which has room, to Kamino, which runs short, on an 18% fall.](docs/screenshots/home.png)

The code, the packages and the documents use the project's working name, Ballast. Built for the Solana "Perps and Prediction Markets" hackathon, December 2026.

## Status

| | |
|---|---|
| Program | On Solana mainnet since 2026-12-06 at [`HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp`](https://solscan.io/account/HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp); upgraded once the same day. Record of both: [`docs/ops/mainnet-launch.md`](docs/ops/mainnet-launch.md). |
| Upgrade authority | One key held by the team. It can replace the program at once and without notice, so today it is in effect an admin key over every account's funds (threat model T-59). The multisig with a time lock and the verifiable build are pending ([ADR 0014](docs/adr/0014-program-upgrades.md)). The deployed bytes are a local `make sbf` build, compared byte for byte with a dump of the program. |
| Audit | No external audit. One internal review against a 25-item checklist found no critical, high or medium issue; its one low finding is fixed ([`docs/security/`](docs/security)). |
| Deposits | Open to any wallet; the program sets no caps. |
| Services | The [keeper](apps/keeper/README.md), the [indexer](services/indexer/README.md) and the Telegram [notifier](services/notifier/README.md) run against mainnet. |
| Web app | [crossfeed-three.vercel.app](https://crossfeed-three.vercel.app/), deployed to Vercel from `main` once CI passes ([`deploy-web.yml`](.github/workflows/deploy-web.yml), [`apps/web/vercel/`](apps/web/vercel/README.md)). |

## How it works

**The problem.** A hedged JLP position lives on two venues that do not see each other. JLP is collateral on Kamino with a USDC loan against it; shorts on Phoenix cancel JLP's exposure to SOL, ETH and BTC. The whole is neutral, but each venue judges only its half:

- crypto rises: the shorts lose, and Phoenix liquidates the hedge, although the collateral on Kamino gained as much;
- crypto falls: the collateral loses, and Kamino liquidates the loan, although the shorts are in profit.

Held by hand, the position needs someone to move USDC between the venues in time, at any hour.

**The mechanism.**

- **One account per owner.** A program-derived account (PDA) owns the owner's Kamino obligation and Phoenix trader. The program signs every CPI as that PDA.
- **One decision rule.** `decide()` ([`crates/ballast-math/src/decide.rs`](crates/ballast-math/src/decide.rs)) maps both venues' health and the owner's settings to one action. The program runs it on chain; the clients run the same Rust compiled to WebAssembly, and golden vectors pin both ([ADR 0002](docs/adr/0002-decision-rule-in-typescript.md)).
- **Remedies anyone may send.** Each remedy is one instruction that reads and acts on both venues by CPI, so a borrow on Kamino and the margin deposit on Phoenix land together or not at all. It takes no arguments: it reads both venues' health, runs the rule, refuses unless the rule names its own action, takes the amount from the rule, and then checks the effect: the protected venue is healthier, no position grew, no money left the account ([ADR 0009](docs/adr/0009-autopilot-instructions.md)).

  | Instruction | When the rule calls for it | What it does |
  |---|---|---|
  | `top_up_trading` | Phoenix margin below the band's minimum, and Kamino can lend | Borrows USDC on Kamino and deposits it as Phoenix margin |
  | `repay_lending` | Kamino's debt above its trigger | Withdraws free Phoenix margin and repays the Kamino loan with it |
  | `return_excess` | Phoenix margin above the band's maximum | The same, for the excess |
  | `reduce_trading` | Moving USDC cannot restore a venue | Reduce-only orders close a share of every position |
  | `finish_withdrawal` | Phoenix queued a withdrawal instead of paying it | Repays Kamino with what Phoenix paid later |

- **A permissionless keeper.** [`apps/keeper`](apps/keeper/README.md) asks the program by simulation which remedy each account needs, and sends it. The program decides, so a keeper that errs costs fees, never a wrong remedy, and anyone can run one ([ADR 0012](docs/adr/0012-keeper.md)).
- **The owner's control.** Every owner instruction needs the owner's signature; the remedies can only move USDC between the venues and reduce positions. Tokens and lamports leave the account only to the owner. The autopilot's mode is off, warn only or protect. A settings change toward risk waits one hour; one toward safety applies at once ([ADR 0008](docs/adr/0008-owner-instructions.md)).
- **No admin key in the program.** No global account, no fee, no admin instruction. Venue program IDs are constants, and the venues' accounts are pinned when the owner opens them. The upgrade authority is the one exception (see Status).
- **A way out without us.** [`scripts/close-all`](scripts/close-all/README.md) closes the positions, repays the debt and returns the collateral, tokens and SOL to the owner's wallet, with an RPC and the owner's key: no Crossfeed server, keeper or indexer. On the fork it takes five transactions from debt and shorts on three markets when Phoenix pays the margin at once ([ADR 0013](docs/adr/0013-close-all-cli.md), [ADR 0014](docs/adr/0014-program-upgrades.md)).

![The crash test, simulated: SOL rises 25% over 12 hours and returns. Hedged without Crossfeed, Phoenix liquidates the hedge 7 hr 16 min in, with a $143 penalty, and $16,153 of $20,000 is left. Hedged with Crossfeed, the autopilot acts six times and the account keeps $20,000.](docs/screenshots/crash-test.png)

## Architecture

```mermaid
flowchart LR
  subgraph mainnet["Solana mainnet"]
    program["Ballast program<br/>one PDA per owner<br/>runs ballast-math"]
    kamino["Kamino Lend<br/>JLP collateral, USDC loan"]
    phoenix["Phoenix perps<br/>shorts, USDC margin"]
    program -->|"CPI signed by the PDA"| kamino
    program -->|"CPI signed by the PDA"| phoenix
  end
  owner["Owner's wallet<br/>(web app, close-all)"] -->|"owner instructions"| program
  keeper["Keeper<br/>(anyone may run one)"] -->|"remedies, no arguments"| program
  program -->|"tokens and lamports, only to the owner"| owner
  program -.->|"events"| readers["Indexer, notifier"]
```

| Component | What it is |
|---|---|
| [`programs/ballast`](programs/ballast) | The on-chain program: Pinocchio, no Anchor ([ADR 0004](docs/adr/0004-program-framework.md)); 23 instructions, Kamino and Phoenix adapters, events by self-CPI ([ADR 0005](docs/adr/0005-program-events.md)) |
| [`crates/ballast-math`](crates/ballast-math) | Risk math and the decision rule: pure integer Rust, no chain dependencies |
| [`crates/ballast-math-wasm`](crates/ballast-math-wasm) | The rule as WebAssembly with a flat ABI ([ADR 0002](docs/adr/0002-decision-rule-in-typescript.md)) |
| [`crates/ballast-backtest`](crates/ballast-backtest) | The rule replayed on minute prices with models of both venues; no chain |
| [`fork`](fork) | Mainnet fork in LiteSVM: the venues' mainnet programs and accounts from a snapshot, with control over prices and time ([ADR 0003](docs/adr/0003-mainnet-fork.md)); `ballast-fork-rpc` serves it as a JSON-RPC node ([ADR 0018](docs/adr/0018-fork-json-rpc.md)) |
| [`fork/e2e`](fork/e2e) | The SDK, the keeper and close-all end to end against the program's SBF build on that node |
| [`packages/sdk`](packages/sdk/README.md) | `@ballast/sdk`: account decoding, transaction building and risk math for every client; never signs ([ADR 0007](docs/adr/0007-sdk-solana-library.md)) |
| [`packages/math`](packages/math) | `@ballast/math`: the WebAssembly rule with a typed API |
| [`packages/copy`](packages/copy) | `@ballast/copy`: every word a user reads, in English and Russian, the glossary and number formats |
| [`packages/tokens`](packages/tokens) | `@ballast/tokens`: design tokens for both themes, with contrast checks |
| [`packages/ui`](packages/ui) | `@ballast/ui`: components and styles shared by the web app and the prototype |
| [`apps/web`](apps/web) | The web app: a Vite and React single-page app ([ADR 0010](docs/adr/0010-web-stack.md)) |
| [`apps/keeper`](apps/keeper/README.md) | The reference keeper, with metrics, alert rules and a container image ([ADR 0012](docs/adr/0012-keeper.md)) |
| [`apps/preflight`](apps/preflight/README.md) | Read-only checks before a live run: the program, the venues, the keeper and the owner's wallet |
| [`apps/prototype`](apps/prototype) | A clickable prototype for usability tests, on the real decision rule; sends nothing |
| [`services/indexer`](services/indexer/README.md) | The program's events in SQLite, served by a read-only HTTP API; on no path of money ([ADR 0017](docs/adr/0017-indexer.md)) |
| [`services/notifier`](services/notifier/README.md) | A Telegram bot that tells an account's followers what the autopilot did |
| [`scripts/close-all`](scripts/close-all/README.md) | The owner's way out from the command line ([ADR 0013](docs/adr/0013-close-all-cli.md)) |
| [`scripts`](scripts) | `toolchains.py` (Solana's tools and Kani, pinned and checked by hash), `mutants.py`, `coverage_gate.py` |

### The web app

Without a wallet:
- `/`: the home page and the wallet check, which reads any mainnet wallet's Kamino and Phoenix positions, says at what price move each venue liquidates them, and what Crossfeed would change;
- `/crash-test`: two identical accounts on one price history, with the autopilot and without it, on the real decision rule;
- `/account/example`: the account screens, on an example account;
- `/help`.

With a wallet (any that speaks the Wallet Standard): creating an account, adding and withdrawing funds, the loan, the autopilot's mode and settings, opening the strategy, rebalancing the hedge, and closing everything. Each transaction is simulated before the wallet is asked to sign. The app reads the chain through `/rpc` on its own origin; on Vercel that is a function that passes only the app's own methods to an RPC named by a server-side variable.

| | |
|---|---|
| ![The example account's overview: healthy, with headroom of over 90% on a fall and 62% on a rise, a net value of $20,000, and about $19,875 if closed now.](docs/screenshots/account.png) | ![Close everything, for the example account: 11,520.74 JLP comes back to the wallet against 20,125 USDC sent to repay the loan, about $19,875 after fees and slippage, in four steps of one signature each.](docs/screenshots/close.png) |

## Getting started

**Prerequisites**

| Tool | Version | Notes |
|---|---|---|
| Rust | 1.100.1, with `wasm32-unknown-unknown` | rustup installs it on first use from [`rust-toolchain.toml`](rust-toolchain.toml) |
| Node.js | 22 | [`.nvmrc`](.nvmrc); `engines` in [`package.json`](package.json) |
| pnpm | 10.28.0 | `packageManager` in [`package.json`](package.json); `corepack enable` provides it |
| GNU Make | | |
| Python | 3.11 or newer | Standard library only: the fetchers, the toolchain installer, the mutants and the coverage gate |
| Linux x86-64 | | For `make sbf`, `make kani` and every target that needs the SBF build |
| Docker | | For `make keeper-image` |
| cargo-llvm-cov, llvm-tools | | For `make coverage` |

**Build and check everything**

```bash
corepack enable
make check
```

`make check` formats, lints (clippy warnings are errors), typechecks and tests the Rust and TypeScript code. It installs the JS dependencies from the lockfile and builds the decision rule as WebAssembly first. CI runs the same targets.

**Run the web app**

```bash
make install wasm
pnpm --filter @ballast/web dev
```

It serves on `http://localhost:5173` and reads mainnet. The development server passes `/rpc` to Solana's public RPC, which limits requests; `BALLAST_DEV_RPC` names another. Against the fork instead (after `make fork-snapshot`, then `make fork-rpc` in another shell):

```bash
BALLAST_DEV_RPC=http://127.0.0.1:8899 VITE_PHOENIX=chain pnpm --filter @ballast/web dev
```

`VITE_PHOENIX=chain` reads Phoenix from the chain alone, since Phoenix's API knows only mainnet.

**Make targets.** `make help` lists every target with a line each.

| Purpose | Targets |
|---|---|
| Everyday | `check` (`rust-check` and `ts-check`), `test`, `fmt`, `install`, `wasm` |
| Program | `sbf` (Solana's tools, downloaded once and checked against pinned hashes) |
| Verification | `stress`, `fuzz`, `mutants`, `mutants-fork`, `coverage`, `kani`, `ux-check` |
| Mainnet fork | `fork`, `fork-snapshot`, `fork-test`, `fork-fuzz`, `fork-rpc`, `e2e` |
| Studies | `backtest-data`, `backtest`, `backtest-history`, `backtest-crashes`, `backtest-rates`, `backtest-yields` |
| Generated files | `vectors`, `copy`, `tokens`, `prototype-data`, `keeper-rules`, `compute-reference`, `replay-data` |
| Packaging | `keeper-image`, `prototype-html` |

The files these targets write are committed and rewritten only after an intended change; review the diff. The tests compare each with what its source gives, except the compute reference and the replay prices, which depend on fetched data. Snapshots and price data are fetched and never committed.

## Testing and verification

Counts as listed on 2026-12-07 by `cargo test --workspace -- --list`, `vitest list` and `playwright test --list`.

| What | Tests | Run | In CI |
|---|---|---|---|
| Program on the host: every instruction, events, settings, attacks, golden vectors; the runtime modeled behind a trait | 571 | `make rust-check` | Every pull request |
| `ballast-math`: unit, scenario, extreme-input and property tests | 74 | `make rust-check`; `make stress` runs each property on a million cases | Every pull request |
| Coverage gate on `ballast-math` | | `make coverage` | Every pull request |
| Kani proofs on `ballast-math`: no panic or overflow for every input, the rule's bounds ([ADR 0016](docs/adr/0016-model-checking-with-kani.md)) | 29 harnesses | `make kani` | On changes to `ballast-math` |
| Random instruction sequences on the host, every invariant the host can see checked after each step ([ADR 0011](docs/adr/0011-fuzzing-instruction-sequences.md)) | | `make stress` (10,000), `make fuzz` (200,000 by default) | 10,000 on every pull request; 200,000 nightly |
| Mutation testing: the program's checks that guard an invariant, each broken in turn; the sequences must catch every one | 18 mutations | `make mutants`; `make mutants-fork` on the SBF build | No |
| Mainnet fork: the venues' own behaviour, the adapters against their mainnet programs, and every instruction through the SBF build: crash and rally scenarios, the exit, outages, compute and transaction size | 172, of which 69 on the SBF build | `make fork` (fresh snapshot) or `make fork-test` | Pull requests on the cached snapshot; nightly on a fresh one |
| Random instruction sequences on the SBF build | | `make fork-fuzz` | Nightly |
| End to end through the fork's JSON-RPC: the SDK, the keeper and close-all from a new account to everything back in the owner's wallet | 1 scenario, 8 steps | `make e2e` | With the fork tests |
| TypeScript: SDK, keeper, close-all, indexer, notifier, web app, prototype and packages | 1,023 | `make ts-check` | Every pull request |
| In Chromium with axe (WCAG 2.2 A and AA): layout on a phone, a tablet and a desktop, keyboard and focus, target sizes, motion, contrast themes, the content security policy, the owner's flows on a test chain | 166 prototype, 102 web | `make ux-check` | Every pull request |
| Backtests: the rule on minute prices with venue models | 98 in the crate | `make backtest`, `make backtest-crashes`, `make backtest-yields` | The crate's tests that need no fetched data |

CI also builds the program for SBF, builds and runs the keeper's image, and audits dependencies (`cargo deny`, `pnpm audit`). Workflows: [`.github/workflows`](.github/workflows).

What the fork does not cover: LiteSVM is not a validator, so contention, priority fees and landing times are untested, and no test runs against a cluster ([audit package, section 7](docs/security/audit-package.md)).

The backtest chose the default settings. On minute prices from January 2024 to October 2026, with them, none of 144 windows of 30 days was liquidated at 1× or 2× JLP ([`docs/research/backtest.md`](docs/research/backtest.md)).

## Security

- **Invariants**, each with the tests that hold it: per-owner funds with no shared vault, withdrawals only to the owner, permissionless instructions that only reduce risk and check their result, no oracle of our own, no admin key over money in the program (the upgrade authority aside, see Status), close-all without our server ([audit package, section 4](docs/security/audit-package.md)).
- **Threat model**: assets, trust boundaries, 87 threats with their mitigations, tests and status, accepted risks, open decisions, and an attack-test matrix per instruction ([`threat-model.md`](docs/security/threat-model.md)).
- **Internal review**: a 25-item checklist read against every instruction's code ([`review.md`](docs/security/review.md)). It is not an external audit.
- **For auditors**: scope, build, invariants, where to look hardest, known limits and how to run every test ([`audit-package.md`](docs/security/audit-package.md)).

## Documentation

| Where | What |
|---|---|
| [`docs/adr/`](docs/adr) | Architecture decision records 0001 to 0018: tooling, the rule in TypeScript, the fork, the program's framework, events, venues, owner and autopilot instructions, the web stack, fuzzing, the keeper, close-all, upgrades, the closed beta, Kani, the indexer, the fork's JSON-RPC |
| [`docs/reference/`](docs/reference) | The program's interface, generated from its source: [instructions](docs/reference/instructions.md), [accounts](docs/reference/accounts.md), [events](docs/reference/events.md), [errors](docs/reference/errors.md), the venues' data it reads in place ([venues](docs/reference/venues.md)), and each instruction's cost on the fork ([compute](docs/reference/compute.md)) |
| [`docs/research/`](docs/research) | Verified facts on [Kamino and JLP](docs/research/kamino-jupiter.md) and [Phoenix](docs/research/phoenix.md); the [backtest](docs/research/backtest.md), [crash scenarios](docs/research/crash-scenarios.md) and [yield backtest](docs/research/yield-backtest.md), each with generated results |
| [`docs/ops/`](docs/ops) | Runbooks: [the mainnet deployment](docs/ops/mainnet-launch.md), [program upgrades](docs/ops/program-upgrade.md), [incidents](docs/ops/incident-response.md), [the canary](docs/ops/canary.md) |
| [`docs/security/`](docs/security) | [Threat model](docs/security/threat-model.md), [internal review](docs/security/review.md), [audit package](docs/security/audit-package.md) |
| Component READMEs | [SDK](packages/sdk/README.md), [keeper](apps/keeper/README.md), [close-all](scripts/close-all/README.md), [indexer](services/indexer/README.md), [notifier](services/notifier/README.md), [preflight](apps/preflight/README.md), [web app on Vercel](apps/web/vercel/README.md) |

## License

[MIT](LICENSE).
