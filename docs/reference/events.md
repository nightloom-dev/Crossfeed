# Events

_Generated from the program's source by `programs/ballast/tests/golden`. Do not edit: run `make vectors`._

Events: what each instruction did, recorded as a call from this program to itself
(ADR 0005).

An instruction emits its event as its last step: a CPI to this program whose data is
[`TAG`](#constants) and then the event, signed by [`AUTHORITY`](#constants). Only this program can sign as
[`AUTHORITY`](#constants), and only in a call it makes itself, so an inner instruction to this program
signed by it was written by this program. Readers find events among a transaction's inner
instructions, which are never cut short. Logs are, silently, so events are not logged.

The format is Anchor's, so tools that read Anchor events from an IDL can read these: the
tag is Anchor's `EVENT_IX_TAG` in little-endian order, and each event begins with the first
eight bytes of sha256("event:&lt;Name>"). The fields follow packed and little-endian, which is
how Borsh lays out fixed-size fields.

Every event begins with a `Header`. A new field goes at the end of an event and raises
its `Event::VERSION`; any other change makes a new event under a new name. Values of the
enumerations in events are only ever appended.

## Constants

| Name | Value | What it is |
| --- | --- | --- |
| `TAG` | `e4 45 a5 2e 51 cb 9a 1d` | The first bytes of an event's CPI data: sha256("anchor:event")[..8] sent little-endian, as Anchor sends its `EVENT_IX_TAG`. No instruction tag is `0xE4`. |
| `AUTHORITY` | `B4cBfcrD6f1MdU4PVRrHXZewnuUZEQrhzKqBhXSJMUpi` | The event authority: the program address that signs every event. Nothing creates it. |
| `AUTHORITY_SEED` | `"__event_authority"` | The seed of [`AUTHORITY`](#constants). |
| `AUTHORITY_BUMP` | 255 | The bump of [`AUTHORITY`](#constants), the canonical one under `ID`. It changes with the program's address; a test checks it. |

## `SettingsChanged`

An account's settings changed, or will once their delay has passed.

- **Discriminator:** `f9 cf a3 02 75 6f 1d d6`, the first eight bytes of sha256("event:SettingsChanged").
- **Version:** 1.
- **Size:** 120 bytes with the tag.

| Offset | Size | Field | Type | What it is |
| --- | --- | --- | --- | --- |
| 0 | 8 | `tag` | bytes | [`TAG`](#constants). |
| 8 | 65 | `header` | `Header` | The header. |
| 8 | 8 | `header.discriminator` | bytes | `Event::DISCRIMINATOR` of the event. |
| 16 | 1 | `header.version` | u8 | `Event::VERSION` of the event. |
| 17 | 32 | `header.account` | pubkey | The Ballast account the event is about. |
| 49 | 8 | `header.seq` | u64 | The account's events so far, this one included: 1 for its first. There are no gaps, so a reader knows when it has missed one. |
| 57 | 8 | `header.slot` | u64 | The slot of the instruction. |
| 65 | 8 | `header.unix_timestamp` | i64 | The Unix time the instruction's rules used. |
| 73 | 1 | `change` | u8 | [`SettingsChange`](#settingschange). |
| 74 | 8 | `effective_at` | i64 | From when the settings may be in force: the event's own time for [`SettingsChange::Created`](#settingschange) and [`SettingsChange::Applied`](#settingschange), the end of the delay for [`SettingsChange::Scheduled`](#settingschange) and [`SettingsChange::AppliedAfterDelay`](#settingschange). |
| 82 | 38 | `settings` | `SettingsData` | The settings, as the account stores them. |
| 82 | 1 | `settings.mode` | u8 | `Mode`: 0 off, 1 warn only, 2 protect. |
| 83 | 1 | `settings.deleverage_order` | u8 | `DeleverageOrder`: 0 trading first, 1 lending first. |
| 84 | 4 | `settings.trading_min` | u32 | Trading band minimum, in basis points of maintenance margin. |
| 88 | 4 | `settings.trading_target` | u32 | Trading band target, in basis points of maintenance margin. |
| 92 | 4 | `settings.trading_max` | u32 | Trading band maximum, in basis points of maintenance margin. |
| 96 | 4 | `settings.lending_target` | u32 | Lending band target, in basis points of the liquidation debt. |
| 100 | 4 | `settings.lending_trigger` | u32 | Lending band trigger, in basis points of the liquidation debt. |
| 104 | 4 | `settings.borrow_cap_ltv` | u32 | Borrow cap, as an LTV in basis points of collateral. |
| 108 | 4 | `settings.max_slippage` | u32 | Maximum slippage for automatic reductions and swaps, in basis points. |
| 112 | 8 | `settings.return_threshold` | i64 | Smallest excess worth returning from the trading venue, in micro-dollars. |

### `SettingsChange`

How an account's settings changed. The values are stable: new ones are appended, and none
is reused.

| Value | Name | What it means |
| --- | --- | --- |
| 1 | `Created` | The account was created with these settings. |
| 2 | `Applied` | The owner sent settings that do not increase risk. They are in force at once, and any pending change is cleared. |
| 3 | `Scheduled` | The owner sent riskier settings. They wait for the delay. |
| 4 | `AppliedAfterDelay` | Pending settings were put in force after their delay. |
