# Compute and transaction size

_Generated on the mainnet fork by `fork/tests/deployed/budget.rs`. Do not edit: run `make compute-reference`._

What each instruction costs as its sender sends it, measured on the program's SBF build beside the venues' mainnet binaries, on the mainnet snapshot of slot 477,144,285 (fetched 2026-12-03T22:48:35+00:00). The fork tests' scenarios send every instruction; this is the most each cost in them.

- **Sent by.** The owner: a v0 transaction the owner's wallet pays and signs, with a compute-unit limit and price and no lookup table, as the SDK's `compile` builds it. A keeper: the same, paid and signed by the keeper, with the keepers' lookup table (ADR 0012). `apply_settings` takes no signer, and a keeper sends it the same way.
- **Compute units.** Of the instruction: what its program logged, the venues' programs it called among them. Of the transaction: what the whole transaction used, the compute budget's instructions too. A transaction may use 1,400,000. The fork tests hold each instruction to a ceiling about a third above these (`fork/tests/deployed/budget.rs`).
- **Bytes.** Of the signed transaction, of the 1,232 a packet carries; a larger one is not sent. For a keeper's transaction, also without the table.
- **Account data.** What the transaction loaded, in KiB, as the runtime counts it against a transaction's limit of 64 MiB.
- `finish_withdrawal` is measured in the keeper's largest transaction: it creates the account's two token accounts again, after the owner closed them, then runs Phoenix's crank, which pays the request, then the finish.

| Instruction | Sent by | Compute units | Of the transaction | Bytes | Without the table | Account data, KiB |
|---|---|--:|--:|--:|--:|--:|
| `create_account` | owner | 17,297 | 17,597 | 365 | — | 271 |
| `open_kamino` | owner | 148,290 | 148,590 | 820 | — | 3,744 |
| `open_phoenix` | owner | 14,094 | 14,394 | 523 | — | 3,779 |
| `update_settings` | owner | 3,034 | 3,334 | 330 | — | 272 |
| `deposit_collateral` | owner | 135,301 | 135,601 | 900 | — | 3,794 |
| `withdraw_collateral` | owner | 154,982 | 155,282 | 900 | — | 3,794 |
| `borrow` | owner | 166,544 | 166,844 | 867 | — | 3,794 |
| `repay` | owner | 118,038 | 118,338 | 867 | — | 3,794 |
| `deposit_margin` | owner | 30,468 | 30,768 | 795 | — | 3,906 |
| `withdraw_margin` | owner | 120,949 | 121,249 | 894 | — | 6,478 |
| `claim_margin` | owner | 17,684 | 17,984 | 556 | — | 444 |
| `place_order` | owner | 275,272 | 275,572 | 639 | — | 7,265 |
| `reduce_position` | owner | 155,443 | 155,743 | 606 | — | 6,485 |
| `cancel_orders` | owner | 91,581 | 91,881 | 589 | — | 6,485 |
| `withdraw_tokens` | owner | 5,192 | 5,492 | 399 | — | 378 |
| `close_token_account` | owner | 4,991 | 5,291 | 358 | — | 378 |
| `withdraw_lamports` | owner | 3,754 | 4,054 | 292 | — | 272 |
| `apply_settings` | keeper | 2,851 | 3,151 | 294 | 291 | 280 |
| `top_up_trading` | keeper | 360,677 | 360,977 | 520 | 1,354 (too large) | 9,901 |
| `repay_lending` | keeper | 376,610 | 376,910 | 520 | 1,354 (too large) | 9,901 |
| `return_excess` | keeper | 371,078 | 371,378 | 520 | 1,354 (too large) | 9,901 |
| `reduce_trading` | keeper | 757,314 | 757,614 | 413 | 1,123 | 13,327 |
| `finish_withdrawal` | keeper | 142,958 | 206,008 | 617 | 1,420 (too large) | 9,224 |
