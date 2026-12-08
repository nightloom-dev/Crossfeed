# 0003. Mainnet fork: LiteSVM in process, surfpool for RPC clients later

- Status: accepted. Its line on RPC clients (surfpool) is superseded by ADR 0018.
- Date: 2026-12-03

## Context

Kamino's lending program has no devnet, so the program's CPI tests, the crash test and the daily compatibility check run against mainnet's programs and state. The fork must:

- load mainnet's program binaries and the accounts Ballast touches (Kamino's JLP market, reserves, Scope prices and farms; Phoenix's exchange, its views and markets; Jupiter Perps);
- move the price both venues read, consistently, and keep it fresh as time moves;
- move time at mainnet's pace;
- record where and when its state was taken;
- be fast and cheap to reset, so that hundreds of tests can each start from the same state.

Two tools were tried before choosing. Both were run from the same mainnet snapshot (slot 477 121 887, node 4.4.2):

- **LiteSVM 0.18.3 in process:** the `ballast-fork` crate in this repository.
- **surfpool 1.9.0:** a spike, not committed. It started surfpool offline from the snapshot and drove it over JSON-RPC only.

| | LiteSVM in process (`ballast-fork`) | surfpool 1.9 over RPC |
|---|---|---|
| Engine | LiteSVM 0.18.3 | The same LiteSVM 0.18.3 behind a JSON-RPC server |
| Start from the snapshot | 1.2 s in a debug build; each test then clones the loaded fork in 0.1 ms | 0.12 s start plus 0.34 s to write the programs |
| Kamino refresh of the JLP and USDC reserves | Passes with all six price flags | Passes in 2.6 ms per transaction |
| JLP price −20% in Scope | Kamino prices exactly 0.8000 of before | The same, through `surfnet_setAccount` |
| One hour later, no oracle updates | Kamino fails the age check; Phoenix refuses its stale market | The same, through `surfnet_timeTravel` |
| Hawkeye `ViewMargin`, trader with 91 positions | 519 539 CU | 519 539 CU, 3.5 ms through `simulateTransaction` |
| Programs as mainnet runs them | Loaded from the snapshot with their own loaders | Its own SPL programs are preloaded. `writeProgram` takes upgradeable programs only; the rest go in as raw executable accounts |
| Signatures and blockhashes | Checked | Not checked |
| Runtime features | The live mainnet set from the snapshot | LiteSVM's built-in list plus deltas: 63 live features are missing from it |
| Who can use it | Rust tests | Any language: the TypeScript SDK, the keeper, browser end-to-end tests |

The two give identical results because they run the same engine. They differ in what sits around it.

## Decision

- **Rust tests use LiteSVM in process, through `ballast-fork`.** The crate:
  - loads a snapshot and checks every file against its manifest;
  - controls prices: Kamino through its Scope price chains, Phoenix through each market's whole price state;
  - controls time.

  The program's CPI tests, scenario tests and the crash test build on it. Every test starts from a clone of one loaded fork.
- **RPC-level clients use surfpool, when they exist.** That means the SDK, the keeper and the web end-to-end tests. They start it from the same snapshot under the same rules:
  - programs written as the raw accounts mainnet holds, overriding surfpool's own SPL programs;
  - the live feature set, given as deltas;
  - the snapshot's clock, restored by time travel.

  Nothing of surfpool is committed until then.
- **The snapshot is fetched, not committed.**
  - `make fork-snapshot` runs `fork/snapshot.py` over the list in `fork/accounts.toml`.
  - The manifest records the RPC origin (scheme and host only, so no API key leaks), the node version, the slot and clock, every file's size and SHA-256, each program's loader, deploy slot and upgrade authority, and the live runtime features.
  - `$BALLAST_FORK_RPC` selects a private RPC.
- **Tests assert relations, not mainnet's numbers.** For example: "a 25% shock raises the maintenance margin", "a stale price is refused". Where a test needs something of the state, it says what to change when mainnet no longer has it ("the snapshot does not carry the ETH market's order book: add it to fork/accounts.toml"). Tests that need a trader or an obligation open their own rather than borrow a live one, whose positions change.
- **CI.**
  - The `fork` job restores the latest cached snapshot for the current `accounts.toml` and `snapshot.py`, and fetches one if there is none.
  - A nightly run always fetches a fresh snapshot and runs the same tests. This is the daily compatibility check against the venues' current binaries and state: Phoenix deploys about weekly, without a timelock.

## Alternatives

- **surfpool for everything.** One tool for Rust and TypeScript. But:
  - Rust tests over RPC are slower, need a server per test or shared state, and cannot clone a state.
  - Signature checks are off.
  - Its preloaded programs must be overridden.

  It is the same engine, so it gains no fidelity.
- **`solana-test-validator` with `--clone`.** It is the real validator. But it starts in seconds, changing accounts mid-scenario means restarting it, and the clock follows wall time. Price shocks and staleness cannot be scripted step by step.
- **Committing the snapshot.** Tests would be deterministic forever. But it would redistribute third-party binaries from a public repository: Phoenix and Jupiter Perps are closed source, and the Kamino program is BUSL-1.1. A frozen state would also hide the venues' upgrades, which is what the fork is for.

## Consequences

- **Tests that need the snapshot.** They are `#[ignore]`d, so `make check` needs neither network nor snapshot. `make fork-test` runs them, and `make fork` fetches a fresh snapshot first.
- **Results follow mainnet.** A test that holds today may fail tomorrow because mainnet changed. That is the compatibility check working: the failure says what changed, in the venue's own words where possible.
- **Venue facts found while building this:**
  - Phoenix's price freshness rule and the layout of its price state (`docs/research/phoenix.md`, section 4.3; `fork/src/phoenix/mod.rs`);
  - mainnet's SPL Token being p-token (`fork/accounts.toml`);
  - which programs are SBPF v3 (the snapshot's manifest records each program's loader and the live features; ADR 0004, Refinements).
- **Moving time.** A test that warps time must restamp prices: `Kamino::restamp` and `Phoenix::restamp`. Phoenix refuses a market whose oracles are 50 slots old (about 20 s). Phoenix's restamp keeps how much older each part of a price is than the mark.
- **Kamino's crate is test-only.** `klend-interface` (BUSL-1.1) is a dependency of the test crate only, which is not published. The program will encode its own CPI calls into Kamino (ADR 0004).
- **Builtins.** These come from LiteSVM, while mainnet now runs some builtins as core BPF programs. If a test touches one, load mainnet's binary from the snapshot, as is done for SPL Token.
- **Phoenix liquidations** turned out to be permissionless (2026-12-03): any wallet can liquidate a trader below maintenance margin, and any trader with margin to spare can take over a position below backstop margin. The fork runs both as a third party would, with no Phoenix authority replaced (`fork/tests/phoenix_trading.rs`; `docs/research/phoenix.md`, section 6). This record had expected otherwise.

## Refinements

- **2026-12-05, RPC clients** (Decision, "RPC-level clients use surfpool"). They do not: the fork serves JSON-RPC itself (ADR 0018), so that RPC clients run against the same fork as the Rust tests, with signatures and blockhashes checked and mainnet's features. Nothing of surfpool is committed.
