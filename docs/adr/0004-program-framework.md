# 0004. Program framework: Pinocchio, at the version Phoenix's CPI crate uses

- Status: accepted
- Date: 2026-12-03

## Context

The on-chain program owns a Kamino obligation and a Phoenix trader account through its PDA and calls both venues by CPI. The working default was Pinocchio: the cost of the deploy was estimated on its smaller binary and lower compute. Anchor was the fallback if integrating the venues' crates on Pinocchio took too long. Both venues have now been tried on the fork, so the question can be answered from facts:

- **Phoenix's official CPI crate is a Pinocchio crate.** `phoenix-rise-ix` 0.15.0 (MIT) with the `cpi` feature depends on `pinocchio` 0.9.3. It has typed wrappers for the calls Ballast makes:
  - registering a trader, deposits and withdrawals;
  - market and limit orders, and cancels;
  - Ember wrap and unwrap;
  - Hawkeye `ViewMargin`, decoded from return data.

  Its low-level helpers invoke any other Phoenix instruction from raw accounts and data. In an SBF build, its Phoenix addresses are production constants: the `PHOENIX_ENV` switch only exists off-chain.
- **Pinocchio has moved on, Phoenix has not.** The current Pinocchio is 0.12.0 (2026-10-28). From 0.10 the ecosystem split its types into `solana-account-view` and `solana-instruction-view`. Phoenix's crate, published 2026-12-02, still uses 0.9. The companion crates of the 0.9 line are:
  - `pinocchio-token` 0.4.0;
  - `pinocchio-system` 0.4.0;
  - `pinocchio-associated-token-account` 0.2.0.
- **Kamino offers no Anchor or Pinocchio CPI crate.** klend is an Anchor program, and `klend-interface` 0.11 (BUSL-1.1) has no `anchor-lang`. Its builders return `solana_instruction::Instruction` (Solana 2.x types), and it ships Pod layouts and discriminators. ADR 0003 keeps it test-only and leaves the program's Kamino calls to this record. Every v2 operation Ballast makes takes an 8-byte discriminator and one `u64` (`docs/research/kamino-jupiter.md`, appendix B). Its license grant allows use "in unmodified form, as a dependency" by anything that is not a lending protocol.
- **Checked on the host** (Rust 1.100.1, a scratch crate): a Pinocchio 0.9.3 program compiles with `phoenix-rise-ix` (`cpi`) and the three companion crates, with one `pinocchio` in the tree. The program calls Hawkeye `ViewMargin` and decodes the result. It has not been built for SBF: no SBF toolchain was installed yet.
- **Compute is not the deciding cost.** On the fork's measurements, a composite transaction fits the 1.4M CU limit, and account count and size are the tighter limits (`docs/research/phoenix.md`, B6). Binary size is a cost: program data pays rent at 5,080 lamports per byte today, about 0.005 SOL per KB, and the deploy buffer needs as much again while deploying.

## Decision

- **The program (`programs/ballast/`) is written on Pinocchio, at the version `phoenix-rise-ix` uses**: 0.9.3 today, pinned exactly, with the 0.9 companions for SPL Token, the System program and associated token accounts. Pinocchio is upgraded only together with `phoenix-rise-ix`.
- **Phoenix:** `phoenix-rise-ix` with only the `cpi` feature. Instructions without a typed wrapper (`DelegateTrader`, `CloseTraderAccount`, `ConsumeWithdrawQueue`, the Flight proxy) go through the crate's low-level helpers. Their discriminators come from the crate and are checked against the IDL in unit tests, as the fork does for its hand-built instructions.
- **Kamino:** the program encodes its own v2 instructions and reads the obligation fields it needs at fixed offsets, in one `kamino` module. `klend-interface` stays a dev-dependency. Unit tests compare our instruction data, account lists and offsets with its builders and Pod layouts byte for byte. The fork tests run the same calls against mainnet's klend.
- **Account checks are our own layer.** Pinocchio validates no accounts. Before any CPI, one module checks every account the program reads or passes on:
  - owner, address or PDA seeds, signer and writable flags;
  - token mints and token-account owners.

  Instructions take checked types from it, not raw `AccountInfo`. This is the slot that Anchor's constraints would fill. It is required either way, and the attack tests run against it (`docs/security/threat-model.md`, the attack-test matrix).
- **State is zero-copy.** Ballast's accounts are `#[repr(C)]` plain-old-data structs read in place, each with a discriminator and a version.
- **Build:** `cargo build-sbf` with Anza's platform tools. The crate is a workspace member, so `make check` formats, lints and unit-tests it on the host like the rest. The fork tests load its SBF build into LiteSVM.

## Alternatives

| Option | For | Against | Verdict |
|---|---|---|---|
| **Anchor** | Account constraints, an IDL and a TypeScript client come with the framework. `declare_program!` could generate Kamino calls from klend's IDL. | Phoenix's typed CPI targets Pinocchio, so Anchor would use the crate's off-chain builders (heap-allocated instructions) and `invoke_signed`. For Kamino, generated calls would replace about ten small encoders, most of them a discriminator and one `u64`. The binary is larger (generated dispatch, Borsh account handling), and so is the compute of each instruction. | Rejected. The reason for the Anchor fallback, venue integration, points the other way. The safety it adds, the account layer and its tests, is required anyway. |
| **Pinocchio 0.12, the current line** | The newer API, which Phoenix will move to eventually. | Phoenix's wrappers accept 0.9's types only. Every Phoenix call would be hand-encoded, for a venue that upgrades weekly. | Rejected until `phoenix-rise-ix` moves. |
| **Plain `solana-program`, no framework** | One less dependency to track. | Neither venue's crate helps more than with Pinocchio, and the binary is larger. | Rejected. |
| **`klend-interface` inside the program** | Its license allows it; it would save about ten small encoders. | It brings a second set of Solana types (2.x), Borsh 0.10 and `fixed` into the SBF binary: untested size and build risk. It also puts BUSL code into the deployed program while the repository has no license chosen. | Rejected. Its dev-dependency tests catch drift in our encoders. |

## Consequences

- **Easier:** Phoenix calls go through Phoenix's own wrappers. The binary and its rent stay small. State reads cost no copies.
- **Harder:** every account check is ours. The account layer and the attack tests per instruction are part of the definition of done, not extras. Two things a framework would provide must be built:
  - **Events.** A choice between self-CPI events and log data, made in ADR 0005. Self-CPI events are what Phoenix's log authority and Anchor's `emit_cpi` use, and logs cannot truncate them.
  - **An IDL.** Instruction and account formats are defined once, in the program crate. A generator writes JSON vectors of their encodings, and the TypeScript SDK's encoders are tested against them, as ADR 0002 does for the rule. Whether to also publish a Codama IDL for third parties is left to the SDK (ADR 0007).
- **Lockstep with Phoenix.** When `phoenix-rise-ix` moves to Pinocchio 0.10 or later, the account layer and the adapters migrate in one change. Keeping `AccountInfo` inside those two places keeps that change small. The daily fork run (ADR 0003) catches a Phoenix change that breaks a call.
- **Toolchain.** The SBF build needs Anza's platform tools, which were not installed yet (see Refinements). Their `rustc` may be older than the workspace's 1.100. The program crate and `ballast-math`, which it uses and which inherits the workspace's `rust-version`, must build with that compiler. When the tools are installed, set those two crates' `rust-version` to it and keep them within it.
- **Revisit if:**
  - the SBF build of `phoenix-rise-ix`'s dependencies (Borsh 1, `solana-pubkey` with `serde`) makes the binary too large. Then encode the Phoenix calls Ballast makes by hand and drop the crate; the fork's `fork/src/phoenix/instructions.rs` shows the pattern.
  - Phoenix stops publishing the crate.

## Refinements

- **2026-12-05, the SBF build.** Solana's tools are installed now, pinned and checked.
  - **How.** `make sbf` runs `scripts/toolchains.py`:
    - it downloads Agave 4.4.1's release and platform tools v1.57 into `.cache/sbf/`, never committed;
    - it checks each archive's size and SHA-256 before extracting anything. Each hash was compared between two sources when it was pinned;
    - it runs `cargo-build-sbf --tools-version v1.57 --arch v3 -- --locked`. The versions are passed, not defaulted, so a newer `cargo-build-sbf` changes nothing by itself.
  - **The compiler.** The platform tools' Rust is 1.95.0. As this ADR's consequences asked, the program crate and `ballast-math` now say `rust-version = "1.95"`.
    - Clippy's `incompatible_msrv`, part of `make rust-check`, refuses any API stabilized after 1.95, in their tests too.
    - It found one: `Option::map_or_default`, stable since 1.98, in a golden test.
  - **SBPF v3.** Mainnet has run v3 programs since slot 428,976,000: the feature `enable_sbpf_v3_deployment_and_execution` in the fork snapshot's manifest.
  - **The binary.** 272,032 bytes.
    - `phoenix-rise-ix` and its dependencies build for SBF beside Pinocchio 0.9.3. The binary's size gives no reason to drop the crate yet ("Revisit if").
    - A clean rebuild here gives the same SHA-256. The binary holds no path of this machine.
    - CI's job shows whether another machine reproduces the hash. The hash that gets published is the verifiable build's (ADR 0014).
  - **LTO.** The crate keeps `lib` beside `cdylib` for the host tests, and `cargo-build-sbf` warns that this rules out link-time optimization. Whether LTO is worth it is for the compute measurements to say.
- **2026-12-05, the compute measurements and LTO.** The fork now measures what each instruction costs on the SBF build (`docs/reference/compute.md`). No build with link-time optimization has been measured to compare with them, so whether LTO is worth it stays open.
- **2026-12-06, the deployed builds.** The program on mainnet is the build `make sbf` makes, not a verifiable one (ADR 0014): commit `0230d45`, 277,768 bytes, then the upgrade of the same day, commit `5b263e9`, 284,104 bytes. The bytes on chain equal the local build's (`docs/ops/mainnet-launch.md`). Pinocchio is still 0.9.3 beside `phoenix-rise-ix` 0.15.0.
