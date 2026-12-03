# Single entry point for every check. CI runs exactly these targets.
# `make check` must pass on a clean machine before any merge.

.PHONY: help check rust-check ts-check fmt install test stress coverage wasm vectors fork fork-snapshot fork-test backtest backtest-data

# The decision rule as WebAssembly for the TypeScript clients (ADR 0002).
WASM_TARGET := wasm32-unknown-unknown
WASM := target/$(WASM_TARGET)/release/ballast_math_wasm.wasm

help: ## List targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-14s %s\n", $$1, $$2}'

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

wasm: ## Build the decision rule as WebAssembly and embed it in @ballast/math
	cargo build --package ballast-math-wasm --release --locked --target $(WASM_TARGET)
	node packages/math/scripts/embed-wasm.mjs $(WASM)

vectors: ## Rewrite the golden vectors after an intended change to the rule; review the diff
	BALLAST_UPDATE_VECTORS=1 cargo test --package ballast-math --locked --test vectors

stress: ## Property tests of ballast-math on a million cases each
	PROPTEST_CASES=1000000 cargo test --package ballast-math --release --locked --test properties

COVERAGE_JSON := target/llvm-cov/ballast-math.json

# Only deterministic tests (unit and scenario) count toward the gate, so it never
# depends on which random cases the property tests happened to draw.
coverage: ## ballast-math coverage gate (needs cargo-llvm-cov and rustup's llvm-tools)
	mkdir -p $(dir $(COVERAGE_JSON))
	cargo llvm-cov --package ballast-math --locked --lib --test scenarios --json --output-path $(COVERAGE_JSON)
	python3 -I scripts/coverage_gate.py $(COVERAGE_JSON) crates/ballast-math/src

# The mainnet fork (ADR 0003). Its tests need a snapshot, which is fetched, never
# committed; `make check` skips them. Set BALLAST_FORK_RPC to use a private RPC.
fork: fork-snapshot fork-test ## Fetch a fresh mainnet snapshot and run the fork tests on it

fork-snapshot: ## Fetch the mainnet state the fork loads into fork/snapshot/
	python3 -I fork/snapshot.py

fork-test: ## Run the fork tests on the snapshot in fork/snapshot/
	cargo test --package ballast-fork --locked --tests -- --include-ignored

# The backtest of the decision rule on price history (docs/research/backtest.md). Its
# prices are Binance's market data: fetched, never committed. The months are pinned so
# that `make backtest` reproduces the committed results; override them to extend.
BACKTEST_FROM := 2024-01
BACKTEST_TO := 2026-10

backtest-data: ## Fetch the minute prices the backtest replays into crates/ballast-backtest/data/
	python3 -I crates/ballast-backtest/fetch_prices.py --from $(BACKTEST_FROM) --to $(BACKTEST_TO)

backtest: ## Replay the decision rule on the fetched prices; rewrites docs/research/backtest-results.md
	cargo run --package ballast-backtest --release --locked -- --out docs/research/backtest-results.md

test: wasm ## Tests only
	cargo test --workspace --locked
	pnpm -r --if-present run test

fmt: ## Apply formatting
	cargo fmt --all
	pnpm run format
