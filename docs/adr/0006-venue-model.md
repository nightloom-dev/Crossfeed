# 0006. Venue model: one slot per role, adapters own their configuration

- Status: accepted
- Date: 2026-12-04

## Context

A Ballast account pairs a lending venue with a trading venue: today a Kamino obligation that borrows USDC against JLP, and a Phoenix trader account that holds the hedge. The design must give:

- an adapter per venue with a common interface, so that the core and the decision rule do not know whether the lending venue is Kamino;
- a small fixed number of venue slots in the account, the number chosen by compute and transaction size;
- a new venue as a new adapter, tests and an ADR, with no change to the core.

What constrains the choice:

- **The decision rule is already venue-neutral.** `ballast-math` takes `LendingHealth` and `TradingHealth` in micro-dollars. Each adapter's job is to produce them from the venue's own numbers.
- **Accounts, not compute, are the tight limit.** A composite transaction fits 1.4M CU on the fork; the account count and the transaction size are the limits (`docs/research/phoenix.md`, B6). Every account a design adds to each instruction costs more than the compute does.
- **Addresses are pinned once.** Venues and markets are program constants or are fixed in the account by the owner's signature when it is created; no key may change them later (invariant 6; the invariants are numbered as in `docs/security/audit-package.md`, "Invariants"). The account's PDA seeds never change, because Phoenix's trader authority cannot be moved (invariant 9).
- **The program is `no_std`, without a heap, and reads its state in place** (ADR 0004). Instruction lists and account lists have fixed sizes.
- **The venues differ in shape.** Kamino's operations each take a discriminator and one amount, and its health is read from the obligation after a refresh in the same transaction. Phoenix's health comes back as return data from a CPI to Hawkeye, and a withdrawal may be paid at once or queued for a crank (`docs/research/phoenix.md`, 3.3). An interface written before either adapter exists would guess at account lists and at the multi-step withdrawal.
- **The account's first layout reserved the space:** `BallastAccount` (`programs/ballast/src/state/account.rs`) is 1,024 bytes with two 264-byte venue slots; 363 bytes were reserved when this was written. ADR 0005's event counter and ADR 0009's withdrawal record have since taken 40 of them, which leaves 323.

## Decision

**Two slots, one per role.** The account has a `lending` slot and a `trading` slot. A slot holds the venue's kind (`VenueKind`, 0 while empty), the version of the configuration layout, and 256 configuration bytes. The product pairs one loan with one hedge, so one venue per role is what it needs. More slots come only with a new account version and its migration. The 363 reserved bytes fit a third slot without growing the account.

**The adapter owns its configuration.** A configuration is a `VenueConfig`: a `#[repr(C)]` plain-old-data type, alignment 1, exactly 256 bytes, ending in reserved zero bytes. It names its venue (`KIND`) and its layout version (`VERSION`). The slot reads it in place, and a type of another size or alignment does not compile.

- **Opened once.** A venue opens only in an empty slot (`VenueAlreadyOpen`), so the addresses in its configuration are pinned by the owner's signature (invariant 6).
- **Each role in its own slot.** `BallastAccount::open_venue` and `venue::<C>()` pick the slot from the venue's role, so a configuration cannot land in the other role's slot.
- **Checked on every read.** Reading checks the kind and the version: `VenueNotOpen`, `WrongVenue`, `UnsupportedVenueConfig`. A new layout gets a new version, and the adapter migrates slots written with the old one.

**An adapter is one module, `venues::<venue>`, and it owns:**

- **Its account checks.** Each operation takes the venue's accounts as a slice in an order the adapter documents. The adapter checks them into typed wrappers:
  - owner programs;
  - addresses equal to its configuration or to what a checked venue account says;
  - token mints and token-account owners;
  - writable and signer flags.

  The core never looks inside them.
- **Its instructions.** Instruction data and account lists are built by pure functions, separate from the thin function that sends them by CPI. Host tests compare the bytes with the venue's own crate: `klend-interface` for Kamino, `phoenix-rise-ix` and the IDL for Phoenix (ADR 0004). Off-chain a CPI does nothing, so the bytes are what the host can check. The fork runs the same instructions against the venues' mainnet binaries.
- **Its health reader.** A pure function from the venue's bytes (Kamino's obligation, Phoenix's `ViewMargin` return data) to the `ballast-math` health type. It rounds toward less room: values that protect the account round down, debt and margin requirements round up. It refuses data that is not fresh for the operation, given the slot or time as an input.
- **Its errors.** Its own error type, in its own block of codes: Kamino `0xBA11_04xx`, Phoenix `0xBA11_05xx`. Blocks `0x06xx` and `0x07xx` stay with the core, for postconditions and autopilot preconditions. The next venue takes the next free block. A test in the core checks that no code repeats across the types.

**Static dispatch, in the venue layer.** The core asks the venue layer for a role ("lending health", "repay"), and `venues` matches on the slot's kind to call the adapter. There are no trait objects: there is no heap, a vtable buys nothing for two known venues, and a `match` is what the compiler would produce anyway. A new venue adds a module, a `VenueKind` value, an error block and a match arm in `venues`, not a change to the core.

**The role interfaces come from the adapters, not before them.** The `LendingVenue` and `TradingVenue` traits are extracted later, from the two working adapters, when the first owner instructions use them. They cover: health, deposit, withdraw, borrow and repay; margin in, margin out in one or two steps, reducing positions. They will be recorded as an amendment to this ADR. Until then, the adapters expose plain functions.

## Alternatives

| Option | For | Against | Verdict |
|---|---|---|---|
| **A separate account per venue position** (a PDA for the Kamino side, another for Phoenix) | Any number of venues; the core account never changes for a new venue | One more account in every instruction that reads both sides, and that limit is already the tight one; more rent; two accounts to keep consistent | Rejected |
| **Venue fields directly in `BallastAccount`** (obligation, trader account and markets as named fields) | Simplest code today | Every new venue changes the core layout and the account version, against a new venue leaving the core unchanged | Rejected |
| **More slots now** (two trading venues) | Ready for a strategy that hedges on two venues | No product needs it; each slot is checked on every read and costs bytes in every account; a new account version can add one into the reserved bytes | Rejected until a strategy needs it |
| **Trait objects** (`&dyn LendingVenue`) | Open set of venues without a central `match` | Vtables in a `no_std` program with no heap, configurations borrowed from the account across calls; the set of venues is closed and known at compile time | Rejected |
| **Variable-length configuration** (type-length-value entries) | No fixed 256-byte budget | Parsing on every read and more ways to be malformed, in the code that pins the addresses | Rejected |
| **Traits designed now** | One interface from the start | They would be guessed from documents: account lists and the queued withdrawal differ by venue, and a wrong interface would push venue logic into the core | Rejected; extracted from the working adapters |

## Consequences

- **Easier:**
  - a venue is a self-contained module, tested on the host and on the fork apart from the core;
  - the account layout and the core do not change when a venue's configuration does;
  - a configuration's size and alignment errors fail at compile time.
- **Harder:**
  - 256 bytes is a hard budget per venue: about seven addresses with a little room. A venue that needs more keeps the rest derivable from what it pins, or waits for a new account version;
  - every adapter writes pure encoders and readers, not only calls into a venue crate, and tests them against that crate;
  - until the role interfaces are extracted, the core's callers of the two adapters are written per venue.
- **Revisit when:**
  - a venue's configuration does not fit 256 bytes;
  - a strategy needs two venues of one role;
  - the role traits are extracted: amend this record with them.

## Amendment: the roles are enumerations, not traits

- Date: 2026-12-04, with the first owner operations on Kamino.

The first instructions that use a role came before the planned extraction, so the lending role was extracted with them, and not as a trait.

**A role is a module of plain types and functions** (`programs/ballast/src/venues/lending.rs`):

- `Operation`: what the core asks of the role, and whether it can add risk.
- `Outcome`: what the venue did. The mint and the amount that moved, measured from the account's token account, and the health read after an operation that can add risk.
- `Venue`: an enumeration with one variant per venue of the role, holding its configuration copied out of the slot.
  - `Venue::of` reads the slot. It refuses an empty slot (`VenueNotOpen`), the other role's venue (`WrongVenue`) and a slot it cannot read.
  - `Venue::operate` matches on the variant and calls the adapter's operation (`venues::kamino::ops`).

**The core sees only the role.** One handler serves the four lending instructions (`programs/ballast/src/instructions/lending.rs`). It reads the venue from the slot and runs the operation. If the operation can add risk, it checks the envelope on the health it got back. Then it emits the event. It names no venue.

**Why not a trait.**
- With one venue per role, a trait has one implementation, called through the same `match` this enumeration is.
- The venues' account lists differ, so a trait method would take an untyped slice anyway, and each adapter checks it into its own groups.
- A trait would make the core's handler generic over the venue for no gain in a `no_std` program without a heap.

A second venue of the role adds a variant, an arm in `of` and in `operate`, and an account list per instruction (ADR 0008); the core does not change. The trading role follows the same shape when the Phoenix operations land: it does (`programs/ballast/src/venues/trading.rs`).
