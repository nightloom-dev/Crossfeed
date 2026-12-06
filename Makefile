# Single entry point for every check. CI runs exactly these targets.
# `make check` must pass on a clean machine before any merge.

.PHONY: help check rust-check ts-check ux-check fmt install test stress fuzz mutants mutants-fork coverage wasm vectors copy tokens prototype-data prototype-html sbf kani fork fork-snapshot fork-test fork-fuzz fork-rpc e2e compute-reference backtest backtest-data backtest-history backtest-crashes backtest-rates backtest-yields replay-data keeper-image keeper-rules

# The decision rule as WebAssembly for the TypeScript clients (ADR 0002).
WASM_TARGET := wasm32-unknown-unknown
WASM := target/$(WASM_TARGET)/release/ballast_math_wasm.wasm

help: ## List targets
	@grep -E '^[a-z0-9-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-14s %s\n", $$1, $$2}'

install: ## Install JS dependencies from the lockfile
	pnpm install --frozen-lockfile

check: rust-check ts-check ## Format, lint, typecheck and test everything

rust-check: ## Rust: format, clippy (warnings are errors), tests
	cargo fmt --all -- --check
	cargo clippy --workspace --all-targets --locked -- -D warnings
	cargo clippy --package ballast-math-wasm --target $(WASM_TARGET) --locked -- -D warnings
	cargo test --workspace --locked

ts-check: install wasm ## TypeScript: lint/format, typecheck, tests
	pnpm run check

# The prototype and the web app in a real browser (docs/ux/accessibility.md, "Как
# проверяем"). Chromium is downloaded once; CI installs it with the system libraries it needs.
ux-check: install wasm ## Prototype and web app in Chromium: axe (WCAG A/AA), layout, keyboard and focus, targets, motion, contrast themes, one file
	pnpm --filter @ballast/prototype exec playwright install chromium
	pnpm --filter @ballast/prototype run ux-check
	pnpm --filter @ballast/web run ux-check

wasm: ## Build the decision rule as WebAssembly and embed it in @ballast/math
	cargo build --package ballast-math-wasm --release --locked --target $(WASM_TARGET)
	node packages/math/scripts/embed-wasm.mjs $(WASM)

vectors: ## Rewrite the golden vectors and the program's references after an intended change; review the diff
	BALLAST_UPDATE_VECTORS=1 cargo test --package ballast-math --locked --test vectors
	BALLAST_UPDATE_VECTORS=1 cargo test --package ballast-program --locked --test golden
	BALLAST_UPDATE_SDK=1 pnpm --filter @ballast/sdk run test

copy: ## Rewrite the files generated from the messages (argument types, glossary page); review the diff
	BALLAST_UPDATE_COPY=1 pnpm --filter @ballast/copy run test

tokens: ## Rewrite the files generated from the design tokens (tokens.css, colors page); review the diff
	BALLAST_UPDATE_TOKENS=1 pnpm --filter @ballast/tokens run test

prototype-data: wasm ## Rewrite the prototype's scenarios from the model and the decision rule; review the diff
	BALLAST_UPDATE_PROTOTYPE=1 pnpm --filter @ballast/prototype exec vitest run test/data.test.ts

prototype-html: install ## The prototype as one HTML file for usability sessions: apps/prototype/dist/ballast-prototype.html
	pnpm --filter @ballast/prototype run build:single

stress: ## Property tests of ballast-math on a million cases each; ten thousand instruction sequences
	PROPTEST_CASES=1000000 cargo test --package ballast-math --release --locked --test properties
	PROPTEST_CASES=10000 cargo test --package ballast-program --release --locked --test sequences

# Random sequences of the program's instructions, every invariant checked after each step
# (ADR 0011). Nightly in CI; before a release: make fuzz FUZZ_SEQUENCES=2000000.
FUZZ_SEQUENCES ?= 200000

fuzz: ## The long run of instruction sequences on the host: FUZZ_SEQUENCES of them
	PROPTEST_CASES=$(FUZZ_SEQUENCES) cargo test --package ballast-program --release --locked --test sequences

mutants: ## Break each of the program's checks in turn: the sequences must catch every one (about ten minutes)
	python3 -I scripts/mutants.py

mutants-fork: ## The same mutations on the SBF build: the fork's sequences must catch every one
	python3 -I scripts/mutants.py --fork

COVERAGE_JSON := target/llvm-cov/ballast-math.json

# Only deterministic tests (unit, scenario and extremes) count toward the gate, so it never
# depends on which random cases the property tests happened to draw.
coverage: ## ballast-math coverage gate (needs cargo-llvm-cov and rustup's llvm-tools)
	mkdir -p $(dir $(COVERAGE_JSON))
	cargo llvm-cov --package ballast-math --locked --lib --test scenarios --test extremes --json --output-path $(COVERAGE_JSON)
	python3 -I scripts/coverage_gate.py $(COVERAGE_JSON) crates/ballast-math/src

# The keeper's image (apps/keeper/README.md, "Container"), run by test/image.test.ts as the
# README says: with docker run, and with compose.example.yaml. Behind a proxy that inspects
# TLS, give the build its CA: make keeper-image KEEPER_BUILD_CA=proxy-ca.crt
KEEPER_IMAGE ?= ballast-keeper:local
comma := ,

keeper-image: install ## Build the keeper's image and run it with docker run and Compose (needs Docker)
	docker build $(if $(KEEPER_BUILD_CA),--secret id=ca$(comma)src=$(KEEPER_BUILD_CA)) --file apps/keeper/Dockerfile --tag $(KEEPER_IMAGE) .
	KEEPER_IMAGE=$(KEEPER_IMAGE) pnpm --filter @ballast/keeper exec vitest run test/image.test.ts

keeper-rules: install ## Rewrite the keeper's Prometheus rules from apps/keeper/src/rules.ts; review the diff
	BALLAST_UPDATE_RULES=1 pnpm --filter @ballast/keeper exec vitest run test/rules.test.ts

# The program for SBF, which the fork runs (plan 2.6, 3.6), built with Solana's own tools:
# downloaded once into .cache/sbf/, checked against the sizes and SHA-256 pinned in
# scripts/toolchains.py, never committed. `make check` does not need them; CI builds the
# program in a job of its own.
sbf: ## Build the program for SBF into target/deploy/ballast_program.so (Linux x86-64)
	python3 -I scripts/toolchains.py sbf

# The proofs of ballast-math (plan 1.5), with Kani: its driver from crates.io at the pinned
# version, its bundle checked like Solana's tools, into .cache/kani/. More flags for
# `cargo kani` go in KANI_ARGS, for example KANI_ARGS="--harness name".
kani: ## Prove ballast-math's harnesses with Kani (Linux x86-64)
	python3 -I scripts/toolchains.py kani -- $(KANI_ARGS)

# The mainnet fork (ADR 0003). Its tests need a snapshot, which is fetched, never
# committed; `make check` skips them. Set BALLAST_FORK_RPC to use a private RPC. The tests
# of fork/tests/deployed/ run the program's SBF build, which `make fork-test` builds first.
fork: fork-snapshot fork-test ## Fetch a fresh mainnet snapshot and run the fork tests on it

fork-snapshot: ## Fetch the mainnet state the fork loads into fork/snapshot/
	python3 -I fork/snapshot.py

fork-test: sbf ## Run the fork tests on the snapshot in fork/snapshot/, the program's SBF build among them
	cargo test --package ballast-fork --locked --tests --no-fail-fast -- --include-ignored

# Random sequences of the program's instructions on its SBF build (ADR 0011): FORK_SEQUENCES
# of them from FORK_SEED; a failure's log names the seed and the sequence to rerun. Nightly in
# CI, from the day's date.
FORK_SEQUENCES ?= 256
FORK_SEED ?= 0x11BA11A575EED5

fork-fuzz: sbf ## The long run of instruction sequences on the fork: FORK_SEQUENCES of them from FORK_SEED
	BALLAST_FORK_SEQUENCES=$(FORK_SEQUENCES) BALLAST_FORK_SEED=$(FORK_SEED) cargo test --package ballast-fork --locked --test deployed sequences -- --include-ignored --nocapture

# The program's address, as the program declares it.
PROGRAM_ID := $(shell sed -n 's/.*declare_id!("\([1-9A-HJ-NP-Za-km-z]*\)").*/\1/p' programs/ballast/src/lib.rs)
FORK_RPC_PORT ?= 8899

fork-rpc: sbf ## Serve the fork with the program's SBF build as a JSON-RPC node on 127.0.0.1:FORK_RPC_PORT (ADR 0018)
	cargo run --package ballast-fork --locked --bin ballast-fork-rpc -- --port $(FORK_RPC_PORT) --deploy $(PROGRAM_ID)=target/deploy/ballast_program.so

# The TypeScript clients end to end (plan 0.4): the SDK, the keeper and close-all against the
# program's SBF build on the snapshot in fork/snapshot/, through the node of `make fork-rpc`,
# which the tests start on a free port. Without the snapshot or the build they skip.
e2e: sbf install ## Run the SDK, the keeper and close-all against the program's SBF build on the fork's JSON-RPC node
	cargo build --package ballast-fork --locked --bin ballast-fork-rpc
	pnpm --filter @ballast/e2e test

# What each instruction costs on the fork (plan 2.6). The numbers move with the snapshot, so
# `make check` does not compare them; the fork tests hold each instruction to its ceiling.
compute-reference: sbf ## Rewrite docs/reference/compute.md from the fork tests on the snapshot in fork/snapshot/; review the diff
	BALLAST_UPDATE_REFERENCE=1 cargo test --package ballast-fork --locked --test deployed budget -- --include-ignored

# The backtest of the decision rule on price history (docs/research/backtest.md). Its
# prices are Binance's market data: fetched, never committed. The months are pinned so
# that `make backtest` reproduces the committed results; override them to extend.
BACKTEST_FROM := 2024-01
BACKTEST_TO := 2026-10

backtest-data: ## Fetch the minute prices the backtest replays into crates/ballast-backtest/data/
	python3 -I crates/ballast-backtest/fetch_prices.py --from $(BACKTEST_FROM) --to $(BACKTEST_TO)

backtest: ## Replay the decision rule on the fetched prices; rewrites docs/research/backtest-results.md
	cargo run --package ballast-backtest --release --locked -- --out docs/research/backtest-results.md

# The crashes and rallies of 2021–2026 that the strategies of phase 9 must survive
# (docs/research/crash-scenarios.md) start before the backtest's months: their older
# prices go to a directory of their own.
BACKTEST_HISTORY_FROM := 2020-09
BACKTEST_HISTORY_TO := 2023-12

backtest-history: ## Fetch the minute prices of 2020–2023 into crates/ballast-backtest/data-history/
	python3 -I crates/ballast-backtest/fetch_prices.py --from $(BACKTEST_HISTORY_FROM) --to $(BACKTEST_HISTORY_TO) --out crates/ballast-backtest/data-history

backtest-crashes: ## Run the strategies' scenario tests on both price histories; rewrites docs/research/crash-scenarios-results.md
	cargo test --package ballast-backtest --release --locked --test history -- --ignored
	cargo run --package ballast-backtest --release --locked -- crashes --out docs/research/crash-scenarios-results.md

# What the same strategies earn (docs/research/yield-backtest.md): Kamino's daily rates
# and prices of its reserves, and Binance's funding, over the backtest's months. Fetched,
# never committed, into a directory of their own.
backtest-rates: ## Fetch Kamino's rates and Binance's funding into crates/ballast-backtest/data-rates/
	python3 -I crates/ballast-backtest/fetch_rates.py --from $(BACKTEST_FROM) --to $(BACKTEST_TO) --out crates/ballast-backtest/data-rates

backtest-yields: ## Hold the strategies on the fetched prices and rates; rewrites docs/research/yield-backtest-results.md
	cargo test --package ballast-backtest --release --locked --test yields -- --ignored
	cargo run --package ballast-backtest --release --locked -- yields --out docs/research/yield-backtest-results.md

# The two days the wallet check replays (docs/ux/flows.md, 2): 5 and 6 February 2026, as
# levels of their opening price, from the fetched minute prices. Committed, unlike the
# backtest's data: the check must not depend on an external API.
replay-data: ## Rewrite packages/sdk/src/risk/feb2026.generated.ts from the fetched minute prices
	python3 -I packages/sdk/scripts/replay_prices.py

test: wasm ## Tests only
	cargo test --workspace --locked
	pnpm -r --if-present run test

fmt: ## Apply formatting
	cargo fmt --all
	pnpm run format
