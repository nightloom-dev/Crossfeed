# 0001. Repository tooling

- Status: accepted
- Date: 2026-12-03

## Context

The plan (`ballast-plan.md`, section 2) asks for one command that checks everything on a clean machine, pinned toolchains and strict linting. The repo holds Rust (math crate, on-chain program) and TypeScript (SDK, keeper, web).

## Decision

- **Rust:** one Cargo workspace. Toolchain pinned in `rust-toolchain.toml`. Lints are set once in `[workspace.lints]`: clippy `all` is an error, `pedantic` a warning, and money-safety lints are errors (`unwrap_used`, `expect_used`, `panic`, `indexing_slicing`, `arithmetic_side_effects`, lossy casts, `float_arithmetic`). Tests may unwrap/index/panic (`clippy.toml`). Release profile keeps `overflow-checks = true`.
- **TypeScript:** pnpm workspaces (`packages/*`, `apps/*`, `services/*`), pnpm version pinned through `packageManager`, Node major pinned in `.nvmrc`. Strict `tsconfig.base.json` (including `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`). Exact dependency versions (`save-exact`).
- **Lint and format for TS/JSON:** Biome (one tool instead of ESLint + Prettier). Markdown is excluded: Biome reformatted the product documents, and they are written by hand.
- **Tests for TS:** Vitest.
- **Task runner:** `make` (present everywhere; no extra install). `make check` is the single entry point and CI runs the same targets.
- **Dependency policy:** `cargo-deny` (advisories, bans, sources) and `pnpm audit` in CI.

## Alternatives

- `just` instead of `make`: nicer syntax, but one more tool to install on every machine and in CI.
- ESLint + Prettier instead of Biome: more plugins (e.g. React-specific rules); can be added for `apps/web` later if Biome's React rules are not enough.

## Consequences

- Any new crate inherits the strict lints automatically (`[lints] workspace = true`). A crate that needs `unsafe` (zero-copy access in the program) allows it in one module with `SAFETY:` comments.
- Toolchain upgrades are deliberate commits that change `rust-toolchain.toml`, `packageManager` or `.nvmrc`.
