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
| `0xba110003` | 3121676291 | `ZeroAmount` | There is nothing to move: the amount is zero, or "all" of a balance that is zero. |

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
| `0xba11010f` | 3121676559 | `WrongTokenAccount` | A token account is not an SPL Token account of the owner and the mint the instruction expects. |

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
| `0xba110501` | 3121677569 | `WrongExchangeAccount` | An account of the exchange is not Phoenix's: its global configuration, log authority, perp asset map, trader index, active trader buffer, global vault, withdraw queue, Ember's state or vault, or a mint. Also a perp asset map a reduction reads that does not read as Phoenix's: another owner than Eternal, another size or discriminant. |
| `0xba110502` | 3121677570 | `WrongTraderAccount` | The trader account is not the one pinned in the venue's configuration. |
| `0xba110503` | 3121677571 | `NotTheTrader` | The account is not a Phoenix trader account whose authority is the Ballast account. |
| `0xba110504` | 3121677572 | `UnknownMarket` | The order book and splines are not a market pinned in the venue's configuration; for an instruction that takes every pinned market, not the market pinned at their place, or not this program's address where none is. |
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
| `0xba11050f` | 3121677583 | `TooFewPositions` | The trader account has room for fewer positions than the markets the opening pins. |
| `0xba110510` | 3121677584 | `NotAMarket` | An account given as a market's order book is not a Phoenix order book, or its splines are not Phoenix's address of the order book's splines. |
| `0xba110511` | 3121677585 | `UnreadableWithdrawQueue` | The withdraw queue does not read as Phoenix's: another size or discriminant, more requests than it holds, or a link to no node. |
| `0xba110512` | 3121677586 | `WithdrawalNotQueued` | A withdrawal Phoenix did not pay is not in its queue as the trader's one request for the amount asked. |
| `0xba110513` | 3121677587 | `IndexPriceUnavailable` | A market a reduction trades has no index price: no entry in Phoenix's perp asset map, or fewer of its oracles' prices count than Phoenix's quorum, a price counting if it is not zero, its oracle is not scored divergent, and it is at most [`INDEX_PRICE_MAX_AGE_SLOTS`](venues.md#constants-1) old and within Phoenix's own stale threshold. The order's limit would rest on prices Phoenix's oracles no longer vouch for. |

## Postconditions (`0xba1106xx`)

| Code | Decimal | Name | What failed |
| --- | --- | --- | --- |
| `0xba110600` | 3121677824 | `AboveBorrowCap` | The debt would be above the borrow cap: more than the cap's share of the collateral. |
| `0xba110601` | 3121677825 | `AboveLendingTrigger` | Debt over liquidation debt would be above the lending band's trigger. |
| `0xba110602` | 3121677826 | `BelowTradingMinimum` | Equity over maintenance margin would be below the trading band's minimum. |
| `0xba110603` | 3121677827 | `UnexpectedBalance` | A venue moved the account's tokens the other way than the operation moves them. |
| `0xba110604` | 3121677828 | `NotHealthier` | The venue a remedy protects is not healthier after it: trading equity over maintenance margin did not rise, or lending debt over liquidation debt did not fall. |
| `0xba110605` | 3121677829 | `PositionGrew` | A reduction left a position larger than before, or on the other side. |

## Autopilot (`0xba1107xx`)

| Code | Decimal | Name | What failed |
| --- | --- | --- | --- |
| `0xba110700` | 3121678080 | `AutopilotOff` | The mode in force is not `Protect`: the autopilot does not act. |
| `0xba110701` | 3121678081 | `NotTriggered` | The rule finds nothing to do. |
| `0xba110702` | 3121678082 | `OtherRemedy` | The rule finds another remedy than this instruction's. |
| `0xba110703` | 3121678083 | `CalledByProgram` | The transaction's running top-level instruction is not this one: another program called it. |
| `0xba110704` | 3121678084 | `ForeignInstruction` | The transaction has a top-level instruction a remedy may not run with. |
| `0xba110705` | 3121678085 | `UnreadableInstructions` | The instructions sysvar does not read as the runtime writes it. |
| `0xba110706` | 3121678086 | `WithdrawalPending` | A margin withdrawal is queued or not finished: a new one would replace it. |
| `0xba110707` | 3121678087 | `NoPendingWithdrawal` | The account has no withdrawal of the autopilot's to finish. |
| `0xba110708` | 3121678088 | `WithdrawalNotPaid` | The autopilot's withdrawal is still in the trading venue's queue. |
| `0xba110709` | 3121678089 | `PayoutNotFound` | The token account named does not hold the payout of the autopilot's withdrawal, and the window since the payout was first missed has not passed. |
