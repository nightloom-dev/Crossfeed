# 0002. The decision rule in TypeScript: WebAssembly with a flat ABI

- Status: accepted
- Date: 2026-12-03

## Context

The keeper, the SDK and the web app must decide exactly as the program does (`ballast-plan.md`, 3.2), so that the UI shows what the program will do. The plan allows either WebAssembly or a TypeScript port checked against test vectors (phase 1.6).

The rule is a handful of functions over integers: a portfolio (nine money values), settings (ten numbers), an action (a kind and one value). Money is `i64` micro-dollars, which JavaScript numbers cannot hold exactly; `BigInt` can.

## Decision

- **WebAssembly from the same Rust code.** A thin crate, `ballast-math-wasm`, compiles `ballast-math` to `wasm32-unknown-unknown`. There is one implementation of the rule.
- **A flat ABI, no generated glue.** The module exports one array of 64-bit slots and a few functions. The caller writes numbers into fixed slots, calls a function, and reads numbers back. Money is micro-dollars (`BigInt` on the JS side), fractions are basis points, enums are small integers. Every function returns a status: zero or more on success, negative on error. The module allocates nothing and never grows its memory.
- **A typed TypeScript package, `@ballast/math`,** wraps the module. The `.wasm` bytes are embedded in the package as base64, so it works the same in Node and in browsers with no bundler configuration. It is loaded once, asynchronously (`await loadBallastMath()`), which works the same in every runtime. The package checks only that each value can be written (a typed array silently wraps a `bigint` wider than 64 bits); whether the values make sense is the module's job, as in Rust.
- **Golden vectors.** A Rust test writes `crates/ballast-math/vectors/decisions.json`: fixed-seed random portfolios covering every branch of the rule and their expected results. The test fails if the committed file is stale (`make vectors` regenerates it). The TypeScript test runs every vector through the WebAssembly module and must match exactly. Any change in behaviour therefore shows up as a diff in review.

## Alternatives

- **A TypeScript port with `BigInt`.** No WebAssembly toolchain, but two implementations to keep in step forever, and vectors only check the inputs they sample. Rejected: the rule is the core of the product and must have one source.
- **`wasm-bindgen`.** Richer types and generated JavaScript glue. But its CLI must match the crate version exactly, it adds a build tool, and it generates glue that a dozen number-only functions do not need. Can be revisited if the interface grows beyond numbers.

## Consequences

- The binding crate uses `unsafe` only for `#[unsafe(no_mangle)]`, which gives exports stable names. It is allowed per export, nowhere else. The shared slots are atomics, so the crate needs no `static mut`.
- `make ts-check` builds the WebAssembly module first. The pinned Rust toolchain includes the `wasm32-unknown-unknown` target (`rust-toolchain.toml`), so CI's TypeScript job needs Rust as well.
- The embedded module (`packages/math/src/generated/`) is not committed: `make wasm` builds and embeds it, and `make ts-check` and `make test` run it first. Running `pnpm` alone on a fresh clone fails until then.
- A change to the rule that changes any output requires regenerating the vectors, and the diff is reviewed like code.
