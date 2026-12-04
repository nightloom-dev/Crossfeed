# 0007. The SDK's Solana library: `@solana/kit`

- Status: accepted
- Date: 2026-12-04

## Context

The SDK decodes Ballast's accounts and events, builds its instructions, and later reads Kamino and Phoenix and builds whole transactions (`ballast-plan.md`, phase 4). It needs base58 addresses, program-derived addresses, instruction and transaction types, and an RPC client. `ballast-tech.md` section 7 asks for one copy of the web3 library in the web bundle, chosen for compatibility with the venues' SDKs.

On npm on 2026-12-04:
- Phoenix's TypeScript SDK `@ellipsis-labs/rise` 0.12.1 depends on `@solana/kit` `^8.4.0`.
- Kamino's `@kamino-finance/klend-sdk` 14.0.1 depends on `@solana/kit` `8.3.0` exactly, plus `@coral-xyz/anchor` `^0.28.0`.
- `@solana/kit` 8.6.0 was published on 2026-10-28, so it passes the workspace's two-week `minimumReleaseAge`.

## Decision

- **`@solana/kit` 8.6.0, pinned exactly,** for every Solana type and codec in the SDK. It satisfies Rise's range. It is tree-shakable, so the web bundle takes only what it uses.
- **Ballast's own layouts are decoded by hand** with `DataView` (`packages/sdk/src/core.ts`), as ADR 0005 specifies for events, and checked byte for byte against `programs/ballast/vectors/`. Kit gives the addresses and base58.
- **The program's error table is generated** from `programs/ballast/vectors/errors.json` into `packages/sdk/src/errors.generated.ts`. `make vectors` rewrites it with the program's vectors, and the SDK's test fails while it is stale.
- **Kamino's SDK is not a dependency for now.** Its exact pin on kit 8.3.0 would put a second copy of kit in the bundle, and it brings Anchor 0.28. The SDK reads Kamino's accounts with its own decoders, checked against the fork, like the program's encoders (ADR 0004). This is revisited when the venue modules are written.

## Alternatives

- **`@solana/web3.js` 1.x.** The legacy library. Neither venue SDK uses it any more, `number` amounts invite mistakes with 64-bit values, and it does not tree-shake. Rejected.
- **Codama-generated clients from an IDL.** The program has no IDL yet, and the golden vectors already pin every byte. Can be revisited once an IDL exists, for third-party clients.

## Consequences

- Every Ballast client (web, keeper, indexer) uses kit's types: `Address`, `Instruction`, kit's RPC.
- A kit upgrade is a deliberate change: the version is pinned, and the venue SDKs' ranges are checked first.
