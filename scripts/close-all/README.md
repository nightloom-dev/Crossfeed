# Close all

The owner's way out of Ballast from the command line
([ADR 0013](../../docs/adr/0013-close-all-cli.md)). It reads the account and both venues from
the chain, then closes everything, one transaction at a time, into the owner's wallet: the
positions, the margin, the debt, the collateral, the tokens and the SOL. It needs an RPC, the
owner's key and this repository. No Ballast server, keeper, indexer or Phoenix API is
involved. It works on the program deployed on mainnet,
`HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp`.

## Run

```sh
pnpm install
pnpm --filter @ballast/close-all build              # one file, scripts/close-all/dist/main.js
node scripts/close-all/dist/main.js plan --owner <your wallet's address>
node scripts/close-all/dist/main.js run --keypair <your wallet's keypair file>
```

`dist/main.js` needs Node 22 and nothing beside it. `help` prints the options.

- **`plan`** reads the account and prints what it holds, part by part, and the next step
  with its simulation. It sends nothing, and needs only the owner's address (or the keypair).
- **`run`** closes everything. Before each transaction it shows what the transaction does
  and asks `Sign and send it? [y/N]`; `--yes` sends without asking.

Stopping at any point is safe: each step leaves the account whole, and the next run resumes
from what the chain shows.

| Option | Default | What it is |
|---|---|---|
| `--url <rpc>` | Solana's public mainnet RPC | The RPC to read and send through. A provider of your own is faster and less limited. |
| `--owner <address>` | the keypair's | The owner, for `plan` without a key. With `--keypair`, it must be the keypair's. |
| `--keypair <file>` | none | The owner's key, 64 numbers as `solana-keygen` writes them. Required by `run`. |
| `--index <n>` | 0 | Which of the owner's Ballast accounts, 0 to 65,535. |
| `--yes` | off | Send without asking before each transaction. |
| `--top-up` / `--no-top-up` | ask | Whether your wallet's USDC makes up a debt the account cannot repay alone. |
| `--slippage <bps>` | the account's own, or 100 | How far from the index price a reduction may fill, 0 to 5,000. |
| `--wait <seconds>` | 300 | How long `run` waits in a row on Phoenix, a fresh price or the payout window. |
| `--max-priority-price <µlamports>` | 50,000 | The most priority fee per compute unit. |

| Exit code | When |
|---|---|
| 0 | Nothing is left that close-all moves. For `plan`: the account and the next step are printed. |
| 1 | Something failed: the RPC, a venue's answer in a layout the CLI does not read, a step whose simulation failed three times in a row, or three transactions in a row that did not land. |
| 2 | The command line or the keypair file is wrong, or the owner has no Ballast account at that index. |
| 3 | It waited longer than `--wait`, or it needs you: a debt to top up, a reduction the book does not fill, a book still crossed after 16 uncross cranks in a row, a position in a market the account does not pin, a wallet with too little SOL for the fees or the rent, or a no to its question. The last line says what. Run again to resume. |

## What it does, in order

1. **The autopilot's withdrawal**, if one is recorded: Phoenix's crank pays it into the
   account, then `finish_withdrawal` repays the debt with it. Two transactions, since together
   they do not fit in one without the keeper's lookup table. A payout that never came is
   noted, and the record clears 150 slots later.
2. **Positions**: a reduce-only order for each whole position, at the index price worsened
   by the slippage; then `cancel_orders` where only orders are left. A market whose reduction
   fills nothing three times in a row is left for you while the others close; then the run
   stops: the book has no liquidity within the slippage. An index price of zero, or older than
   50 slots, is waited for. A position in a market the account does not pin stops the run
   at once: neither close-all nor the program can close it.

   After a fast move a book can be left crossed: the market makers' quotes moved past orders
   resting at the old prices, and the next order pays to match all of them. If a reduction
   runs out of compute in simulation, close-all sends Phoenix's uncross crank on that market
   first, in a transaction of its own: anyone may send it, and it moves nothing of yours. It
   matches up to 32 crossed orders at a time; after 16 in a row on one market with the
   reduction still too heavy, that market is left for you and the run stops. Reductions that
   fit one by one but not together go one by one.
3. **Margin**: wrapped USDC unwrapped, your own queued withdrawal cranked, then the rest
   withdrawn, at once if Phoenix pays it at once, otherwise queued less the queue's fee. A
   queued request the crank cannot pay, because the margin does not cover it and the queue's
   fee, is replaced by one it can.
4. **The debt**: `repay` of all of it, with interest until it lands. If the account holds the
   debt but not the allowance for that interest, it tries first with what the account holds.
5. **The collateral**: `withdraw_collateral` of all of it. klend then closes the obligation.
6. **Tokens and SOL**: the venues' tokens to your wallet's token accounts, created if
   missing; the account's token accounts closed, their rent to you; the SOL above the
   account's rent to you.

Every transaction is simulated first. It is sent only if its simulation passes and, for a
crank or a withdrawal, only if it moves what it should. Where a step has another way to go
(the margin at once, then queued), a failed simulation tries the next. A step close-all can go
on without, such as margin no larger than the queue's fee, is said once as `Not now` and
skipped.

## What it asks

- **A top-up.** If the account's USDC is short of the debt with its interest, `run` asks
  whether to send the shortfall from your wallet's USDC. `--top-up` answers yes ahead,
  `--no-top-up` no. With `--yes` and without `--top-up` it never moves your own USDC: it repays
  what the account holds, then stops and says how much is missing and where to send it.
- **Without a terminal** (a pipe, a script) every question is answered no. Use `--yes`.

## What stays

- **The Ballast account, Phoenix's trader account, Kamino's user metadata and its farm
  account.** No instruction closes them, so their rent stays. The CLI lists each with its
  rent.
- **Tokens that are not the venues'**: tokens of other mints, wrapped SOL and frozen token
  accounts. The venues' tokens are JLP, USDC, Phoenix's wrapped USDC and the obligation's
  reserves' mints. Anyone can send tokens to the account, and moving each would cost you a
  token account's rent. The CLI names each.
- **Token accounts someone else may close.** Their tokens come to you; the account stays,
  with its rent, for whoever may close it.
- **Margin no larger than Phoenix's queue fee.** Queued, the fee would take all of it, so it
  leaves only when Phoenix pays a withdrawal at once. Run again later to try. A request of
  yours in Phoenix's queue that the margin cannot pay with the fee stays too, and the CLI says
  so: Phoenix may drop it.
- **The autopilot's mode.** The CLI does not change it: an empty account gives the autopilot
  nothing to do.

## Fees

Your wallet pays every fee:
- the signature fee;
- a priority fee from recent blocks, capped by `--max-priority-price`;
- about 0.002 SOL of rent for each token account it creates, returned when that account is
  closed.

`plan` and every round of `run` also simulate Hawkeye's views with your wallet as the fee
payer. Simulation costs nothing, but a wallet with no SOL cannot be read through it. The CLI
says so and exits 3. So it does when your wallet cannot pay the next transaction's fee, or the
rent of a token account it creates.

On the fork, Phoenix pays an immediate withdrawal for free. If it ever charges for one, the
CLI's check that the withdrawal moved the whole amount fails. It then queues the margin
instead, less the queue's fee.

## The key

The keypair file is read once and signs locally. Nothing prints it, sends it or quotes it in
an error.

## From other packages

The site runs the same run from its page (`apps/web/src/closing.ts`; ADR 0013, Refinements,
"the site's run"). What another package may import is the package's root,
`@ballast/close-all` (`src/index.ts`): `Chain`, `closeAll` with `EXIT`, `describe`,
`freshIndexPrice` and `reductionLimit`, with the types of their arguments. The site,
preflight and the end-to-end test import it, so a change to it is a change to them. The rest
of `src/` changes with the CLI.

`@ballast/close-all/cli` is the command itself, `main(argv, io)`: the end-to-end test
(`fork/e2e`) runs it in-process, as an owner would run it. It is not part of the contract
with the site, and changes with the CLI.

## Tests

```sh
pnpm --filter @ballast/close-all test
```

These tests run the CLI on a fake chain (`test/fake.ts`) that models:
- the owner instructions;
- Phoenix: its views, its withdraw queue and its crank, and crossed books, which cost a
  reduction compute and the uncross crank clears;
- klend;
- SPL Token and the associated token program.

It writes the account layouts from the literals in `docs/reference/`, not from the CLI's
constants, so a wrong offset in the CLI fails a test.

On the fork, against the program's SBF build: `make e2e` runs `close-all run` through the
fork's JSON-RPC node, from an account with debt and a short on Phoenix to everything in the
owner's wallet (`fork/e2e`, ADR 0018); `fork/tests/deployed/exit.rs` sends the same steps,
packed as the CLI packs them, from debt and shorts on three markets. ADR 0013 lists the CLI's
known limits.
