# Compute and transaction size

_Generated on the mainnet fork by `fork/tests/deployed/budget.rs`. Do not edit: run `make compute-reference`._

What each instruction costs as its sender sends it, measured on the program's SBF build beside the venues' mainnet binaries, on the mainnet snapshot of slot 477,144,285 (fetched 2026-12-03T22:48:35+00:00). The fork tests' scenarios send every instruction; this is the most each cost in them.

- **Sent by.** The owner: a v0 transaction the owner's wallet pays and signs, with a compute-unit limit and price and no lookup table, as the SDK's `compile` builds it. A keeper: the same, paid and signed by the keeper, with the keepers' lookup table (ADR 0012). `apply_settings` takes no signer, and a keeper sends it the same way.
- **Compute units.** Of the instruction: what its program logged, the venues' programs it called among them. Of the transaction: what the whole transaction used, the compute budget's instructions too. A transaction may use 1,400,000. The fork tests hold each instruction to a ceiling about a third above these (`fork/tests/deployed/budget.rs`).
- **Bytes.** Of the signed transaction, of the 1,232 a packet carries; a larger one is not sent. For a keeper's transaction, also without the table.
- **Account data.** What the transaction loaded, in KiB, as the runtime counts it against a transaction's limit of 64 MiB.
- **Events.** How many the instruction emitted, and their calls' compute units, which the instruction's include: each call's 946 on entry, one per 250 bytes of its data, and its handler as the runtime logged it (ADR 0005). What the program spends encoding an event is not in it.
- **Logs.** The bytes of the transaction's logs, of the 10,000 a validator keeps. Events are calls, not logs, and survive a cut.
- `finish_withdrawal` is measured in the keeper's largest transaction: it creates the account's two token accounts again, after the owner closed them, then runs Phoenix's crank, which pays the request, then the finish.

| Instruction | Sent by | Compute units | Of the transaction | Bytes | Without the table | Account data, KiB | Events, compute units | Logs, bytes |
|---|---|--:|--:|--:|--:|--:|--:|--:|
| `create_account` | owner | 17,297 | 17,597 | 365 | — | 272 | 1: 1,012 | 768 |
| `open_kamino` | owner | 148,290 | 148,590 | 820 | — | 3,745 | 1: 1,012 | 2,900 |
| `open_phoenix` | owner | 14,094 | 14,394 | 523 | — | 3,780 | 1: 1,012 | 669 |
| `update_settings` | owner | 3,034 | 3,334 | 330 | — | 273 | 1: 1,012 | 668 |
| `deposit_collateral` | owner | 135,301 | 135,601 | 900 | — | 3,795 | 1: 1,012 | 2,962 |
| `withdraw_collateral` | owner | 154,982 | 155,282 | 900 | — | 3,795 | 1: 1,012 | 3,534 |
| `borrow` | owner | 166,544 | 166,844 | 867 | — | 3,795 | 1: 1,012 | 3,587 |
| `repay` | owner | 118,038 | 118,338 | 867 | — | 3,795 | 1: 1,012 | 2,854 |
| `deposit_margin` | owner | 30,468 | 30,768 | 795 | — | 3,907 | 1: 1,012 | 2,339 |
| `withdraw_margin` | owner | 120,945 | 121,245 | 894 | — | 6,479 | 1: 1,012 | 4,274 |
| `claim_margin` | owner | 17,684 | 17,984 | 556 | — | 446 | 1: 1,012 | 1,513 |
| `place_order` | owner | 275,272 | 275,572 | 639 | — | 7,266 | 1: 1,012 | 3,430 |
| `reduce_position` | owner | 155,443 | 155,743 | 606 | — | 6,486 | 1: 1,012 | 1,674 |
| `cancel_orders` | owner | 91,581 | 91,881 | 589 | — | 6,486 | 1: 1,012 | 1,350 |
| `withdraw_tokens` | owner | 5,192 | 5,492 | 399 | — | 380 | 1: 1,012 | 877 |
| `close_token_account` | owner | 4,991 | 5,291 | 358 | — | 380 | 1: 1,012 | 878 |
| `withdraw_lamports` | owner | 3,754 | 4,054 | 292 | — | 273 | 1: 1,012 | 668 |
| `apply_settings` | keeper | 2,851 | 3,151 | 294 | 291 | 281 | 1: 1,012 | 668 |
| `top_up_trading` | keeper | 360,677 | 360,977 | 520 | 1,354 (too large) | 9,903 | 1: 1,013 | 8,842 |
| `repay_lending` | keeper | 376,610 | 376,910 | 520 | 1,354 (too large) | 9,903 | 1: 1,013 | 8,891 |
| `return_excess` | keeper | 371,078 | 371,378 | 520 | 1,354 (too large) | 9,903 | 1: 1,013 | 8,882 |
| `reduce_trading` | keeper | 757,314 | 757,614 | 413 | 1,123 | 13,328 | 4: 4,049 | 8,808 |
| `finish_withdrawal` | keeper | 142,958 | 206,008 | 617 | 1,420 (too large) | 9,225 | 1: 1,012 | 6,939 |
