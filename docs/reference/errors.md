# Errors

_Generated from the program's source by `programs/ballast/tests/golden`. Do not edit: run `make vectors`._

Errors of the program, each with a code that never changes.

Every failure returns `ProgramError::Custom(code)`. Codes are `0xBA11_0000`
(`CODE_BASE`) plus an offset, grouped by area in blocks of 0x100, so a code read in a
transaction log (`custom program error: 0xba110101`) is recognisably Ballast's and names
its area.
A Kamino or Phoenix error that fails a CPI keeps that program's own code. Each venue
adapter has its own error type in its own area (ADR 0006): Kamino 0x04xx, Phoenix 0x05xx.

Rules, which the program's tests check:
- a code is never reused or renumbered, even after its variant is removed;
- a variant goes into its area's block, after the last code used there.

## Instruction data (`0xba1100xx`)

| Code | Decimal | Name | What failed |
| --- | --- | --- | --- |
| `0xba110001` | 3121676289 | `UnknownInstruction` | The first byte of the instruction data names no instruction. |
| `0xba110002` | 3121676290 | `InvalidInstructionData` | The instruction's arguments are too short, too long or malformed. |

## Accounts (`0xba1101xx`)

| Code | Decimal | Name | What failed |
| --- | --- | --- | --- |
| `0xba110100` | 3121676544 | `WrongAccountCount` | The instruction got more or fewer accounts than it takes. |
| `0xba110101` | 3121676545 | `MissingSignature` | An account that must sign did not. |
| `0xba110102` | 3121676546 | `NotWritable` | An account the instruction changes was passed read-only. |
| `0xba110103` | 3121676547 | `WrongAccountOwner` | An account is not owned by the program it must belong to. |
| `0xba110104` | 3121676548 | `WrongAccountType` | An account owned by this program is not a Ballast account: wrong discriminator or size. |
| `0xba110105` | 3121676549 | `UnsupportedAccountVersion` | A Ballast account has a layout version this program does not know. |
| `0xba110106` | 3121676550 | `NotTheOwner` | The signer is not the owner of the Ballast account. |
| `0xba110107` | 3121676551 | `WrongProgramId` | The program runs under an id other than its own. |
| `0xba110108` | 3121676552 | `UnknownVenue` | A venue slot of a Ballast account names a venue this program does not know. |
| `0xba110109` | 3121676553 | `VenueNotOpen` | The venue slot the instruction uses is empty: the venue is not opened yet. |
| `0xba11010a` | 3121676554 | `WrongVenue` | The venue slot holds another venue than the one the instruction works with. |
| `0xba11010b` | 3121676555 | `VenueAlreadyOpen` | The venue slot is not empty: a venue is opened once, and its addresses never change. |
| `0xba11010c` | 3121676556 | `UnsupportedVenueConfig` | The venue's configuration has a layout version this program does not read. |
| `0xba11010d` | 3121676557 | `WrongAddress` | An account is not at the address the instruction expects: the program address of its seeds, or the address of a program the instruction calls. |
| `0xba11010e` | 3121676558 | `AccountAlreadyExists` | The account the instruction creates already exists. |

## Settings (`0xba1102xx`)

| Code | Decimal | Name | What failed |
| --- | --- | --- | --- |
| `0xba110200` | 3121676800 | `InvalidTradingBand` | The trading band must satisfy `100% < min < target < max`. |
| `0xba110201` | 3121676801 | `InvalidLendingBand` | The lending band must satisfy `0 < target < trigger < 100%`. |
| `0xba110202` | 3121676802 | `InvalidBorrowCap` | The borrow cap must be an LTV between 0% and 100%. |
| `0xba110203` | 3121676803 | `SlippageTooHigh` | The maximum slippage is above the ceiling the program allows. |
| `0xba110204` | 3121676804 | `NegativeReturnThreshold` | The return threshold must not be negative. |
| `0xba110205` | 3121676805 | `UnknownMode` | The autopilot mode is not one the program knows. |
| `0xba110206` | 3121676806 | `UnknownDeleverageOrder` | The deleverage order is not one the program knows. |
| `0xba110207` | 3121676807 | `NoPendingSettings` | There are no pending settings to apply. |
| `0xba110208` | 3121676808 | `SettingsNotDue` | The pending settings take effect later. |

## Math (`0xba1103xx`)

| Code | Decimal | Name | What failed |
| --- | --- | --- | --- |
| `0xba110300` | 3121677056 | `MathOverflow` | A value does not fit its type. |
| `0xba110301` | 3121677057 | `InvalidDivisor` | A division by zero or by a negative value. |
| `0xba110302` | 3121677058 | `NegativeValue` | A value that must not be negative is negative. |

## Kamino (`0xba1104xx`)

Errors of the Kamino adapter, each with a code that never changes.

The adapter's area is 0x04xx of the program's codes (`crate::error`, ADR 0006). The rules
are the program's: a code is never reused or renumbered, and a new variant takes the next
code. A failure klend itself reports in a CPI keeps klend's code; these are the failures the
adapter finds before it calls klend or when it reads klend's accounts.

Variants of `KaminoError`.

| Code | Decimal | Name | What failed |
| --- | --- | --- | --- |
| `0xba110400` | 3121677312 | `WrongProgram` | A program account is not the program its place in the account list takes: klend, Kamino Farms, SPL Token, the System Program or a sysvar. |
| `0xba110401` | 3121677313 | `NotKlendAccount` | A lending market, reserve or obligation is not owned by klend. |
| `0xba110402` | 3121677314 | `WrongKlendAccountType` | An account owned by klend is not the account type its place takes: wrong discriminator, or too short. |
| `0xba110403` | 3121677315 | `WrongLendingMarket` | The lending market is not the one the venue was opened in, or a reserve or obligation belongs to another market. |
| `0xba110404` | 3121677316 | `WrongObligation` | The obligation is not the one the venue pinned, or it is owned by someone other than the Ballast account. |
| `0xba110405` | 3121677317 | `WrongReserve` | A reserve is not the one the venue pinned for its role. |
| `0xba110406` | 3121677318 | `WrongReserveAccount` | A mint, vault or collateral account is not the one the reserve records. |
| `0xba110407` | 3121677319 | `WrongFarm` | A farm account does not match the reserve's farm: the farm state is another, the obligation's farm account is not owned by Kamino Farms, or farm accounts are passed for a reserve without a farm (or the other way round). |
| `0xba110408` | 3121677320 | `WrongTokenAccount` | A token account of the Ballast account is not an SPL Token account owned by its PDA and holding the reserve's mint. |
| `0xba110409` | 3121677321 | `UnsupportedTokenProgram` | The reserve's token program is not SPL Token, the only one the adapter supports. |
| `0xba11040a` | 3121677322 | `ObligationClosed` | The obligation account was closed: klend closes an obligation when its last position is withdrawn. It must be opened again before it is used. |
| `0xba11040b` | 3121677323 | `ObligationStale` | The obligation was not refreshed in the current slot, or an operation marked it stale after its refresh: its values may be out of date. |
| `0xba11040c` | 3121677324 | `PriceChecksMissing` | The obligation's prices did not pass a check the caller needs (klend's price status). |
| `0xba11040d` | 3121677325 | `UnexpectedPosition` | The obligation holds more than one deposit or borrow, or a position in a reserve other than the pinned ones. |

## Phoenix (`0xba1105xx`)

Errors of the Phoenix adapter, in Phoenix's area of the program's codes (ADR 0006).

Codes are `CODE_BASE` plus `0x05xx`, under the program's rules
(`crate::error`): a code is never reused or renumbered, and a new variant takes the next
code. Failures
that are not Phoenix's own (an account count, a missing signature, an account passed
read-only) are `BallastError`s. An error of Phoenix, Ember or Hawkeye
that fails a CPI keeps that program's own code.

Variants of `PhoenixError`.

| Code | Decimal | Name | What failed |
| --- | --- | --- | --- |
| `0xba110500` | 3121677568 | `WrongProgram` | A program account is not the program the call goes to: Phoenix Eternal, Hawkeye, Ember, SPL Token or the System program. |
| `0xba110501` | 3121677569 | `WrongExchangeAccount` | An account of the exchange is not Phoenix's: its global configuration, log authority, perp asset map, trader index, active trader buffer, global vault, withdraw queue, Ember's state or vault, or a mint. |
| `0xba110502` | 3121677570 | `WrongTraderAccount` | The trader account is not the one pinned in the venue's configuration. |
| `0xba110503` | 3121677571 | `NotTheTrader` | The account is not a Phoenix trader account whose authority is the Ballast account. |
| `0xba110504` | 3121677572 | `UnknownMarket` | The order book and splines are not a market pinned in the venue's configuration. |
| `0xba110505` | 3121677573 | `WrongTokenAccount` | A token account is not an initialized SPL Token account of the Ballast account for the mint the call takes. |
| `0xba110506` | 3121677574 | `InvalidMarkets` | The markets of a configuration are invalid: none, more than fit, an address of zero, or one market or asset twice. |
| `0xba110507` | 3121677575 | `MissingReturnData` | Hawkeye left no return data, or another program set the return data. |
| `0xba110508` | 3121677576 | `UnexpectedReturnData` | The return data is not the view asked for: another length or magic. |
| `0xba110509` | 3121677577 | `UnsupportedReturnVersion` | The view has a version this program does not read. |
| `0xba11050a` | 3121677578 | `WrongAsset` | A view of one asset describes another asset than the one asked for. |
| `0xba11050b` | 3121677579 | `ValueOutOfRange` | A value of a view does not fit the program's money type. |
| `0xba11050c` | 3121677580 | `ZeroAmount` | An amount, size or price of zero, which Phoenix and Ember refuse. |
| `0xba11050d` | 3121677581 | `UnexpectedWithdrawal` | A withdrawal moved the token balance by something else than nothing (queued) or at most the amount asked (paid). |
| `0xba11050e` | 3121677582 | `UnpinnedPosition` | The trader account has a position or resting orders in a market the configuration does not pin, so its health would leave them out. |
