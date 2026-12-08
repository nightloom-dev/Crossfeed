# `@ballast/sdk`

The one library every Crossfeed client uses: the web app, the keeper, close-all, the
indexer, the Telegram notifier and preflight read accounts, build transactions and judge
risk with it, so no client repeats another's arithmetic. Ballast is the working name in code.

It never signs and never holds a key. A wallet signs between `compile` and
`sendTransaction`. It polls the network and subscribes to nothing, so it works through a
plain HTTP proxy. Beside Solana's RPC it reads one service, Phoenix's HTTP API
(`PHOENIX_API_URL`), for Phoenix's markets and traders; `venues/phoenix-chain` reads them
from the chain where the API cannot answer.

Instruction builders target `BALLAST_PROGRAM_ADDRESS`, the program deployed on mainnet
(`HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp`); derivations and readers take another
program address as an option.

## Two entries

| Import | What it is |
|---|---|
| `@ballast/sdk` | The chain: accounts, instructions, events, errors, transactions |
| `@ballast/sdk/risk` | The strategy's model: both venues, the autopilot's rule, headroom, the crash test |

## What is where

| Module | What it does |
|---|---|
| `core` | The program's and the event authority's addresses, the byte codec |
| `account`, `settings` | A Ballast account's address and its bytes |
| `read` | An account from the chain, with what it holds on both venues, as the model's account |
| `check` | What a wallet holds on Kamino's JLP market and on Phoenix, and where each venue liquidates it |
| `venues/kamino`, `venues/phoenix` | The venues' accounts: decoders, derived addresses, the adapter's account groups; Phoenix's two cranks anyone may send (the withdraw queue's and the uncross of a crossed book) |
| `venues/hawkeye` | Phoenix's data as the program reads it: Hawkeye's view instructions and their return data, the trader's requests in the withdraw queue |
| `venues/phoenix-chain` | Phoenix's markets and a trader read from the chain alone, by simulating Hawkeye's views, for a fork, a local validator or the API down |
| `decision` | The autopilot's decision read from those bytes, as the program takes it |
| `instructions`, `owner`, `token` | Builders of every instruction: the owner's and the autopilot's |
| `events`, `history` | The program's events in a transaction, and an account's history without an indexer |
| `errors` | The program's error codes as typed errors |
| `tx` | One transaction: compile, simulate (a failed one says the compute units it used, and `ranOutOfCompute` tells one that ran out of them), priority fee, send, wait for its landing |
| `risk` | The account over time, the decision rule, headroom and "what if", "close everything" |

Builders, decoders and events are checked byte for byte against the program's vectors
(`test/vectors.test.ts`). The decision rule is the program's own Rust, compiled to
WebAssembly (`@ballast/math`): the model does not have a second copy of it.

## Examples

Each is a file in [`examples/`](examples) that `test/examples.test.ts` runs, so what is
shown here works. Inside this repository they import from `../src`; elsewhere, from
`@ballast/sdk`.

**The crash of February 2026, with the autopilot and without**
([`examples/crash-test.ts`](examples/crash-test.ts)). Offline: the prices are in the SDK.

```ts
const test = crashTest("feb2026", await loadBallastMath());
for (const { minute, account, event } of test.events) {
  console.log(minute, account, event.kind);
}
```

**An owner's transaction, from instructions to its landing**
([`examples/owner-transaction.ts`](examples/owner-transaction.ts)).

```ts
const plan = { payer, instructions, lifetime };
const simulated = await simulate(rpc, plan);
if (simulated.ok) {
  const price = await priorityPrice(rpc, instructions);
  const signed = await sign(compile({ ...plan, units: unitLimit(simulated.units), price }));
  const signature = await sendTransaction(rpc, signed);
  const landing = await confirmTransaction(rpc, signature, lifetime.lastValidBlockHeight);
}
```

**An account's latest events** ([`examples/history.ts`](examples/history.ts)).

```ts
const { transactions, older, latest } = await readHistory(rpc, account, { limit: 10 });
```

## Units

- Money in the model is micro-dollars, shares and levels are basis points, all `bigint`.
- A priority fee is micro-lamports per compute unit, as the chain counts it.
- Token amounts are in the token's smallest unit.

## Checks

The decision rule must be embedded first, once per checkout: `make wasm` at the repository's
root.

```sh
pnpm --filter @ballast/sdk test       # unit tests, the program's vectors, the examples
pnpm --filter @ballast/sdk typecheck
```

After an intended change to the program's bytes, `make vectors` rewrites the vectors the
tests compare with; review the diff.

## Not here

- A generated reference site. The reference is the TSDoc in the sources.
- Strategy templates beyond hedged JLP at 1× (`risk`, `HEDGED_JLP`). At 2× the loan buys
  JLP, and no instruction swaps.
- Chains of several transactions. The SDK builds one transaction at a time. Close-all
  (`scripts/close-all`) sends the way out step by step from what the chain shows, and `risk`'s
  `closeAllOf` previews the same steps at current prices.
