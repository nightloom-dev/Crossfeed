# Preflight

Read-only checks before a live run on mainnet: the program, the venues, the keeper and the
owner's wallet. It signs and sends nothing.

```bash
cd apps/preflight
SOLANA_RPC_URL=<your mainnet RPC> pnpm run check --owner <wallet> --keeper <keeper URL>
```

`check` builds one file, `dist/main.js`, and runs it with Node 22.

| Input | Default | What it is |
| --- | --- | --- |
| `SOLANA_RPC_URL` | Solana's public mainnet RPC | The RPC to read through. |
| `--owner <wallet>` | none | The owner's wallet. Without it the owner's checks are skipped with a warning, and the order books are not read through Hawkeye. |
| `--keeper <url>` | none | The keeper's endpoints (`apps/keeper`, `http.host` and `http.port`). Without it the keeper's check is skipped with a warning. |
| `--program <address>` | the SDK's: the program on mainnet | The program to check. |

| Check | Passes when |
| --- | --- |
| RPC | It answers. The public endpoint passes with a warning: it limits requests. |
| Program | An upgradeable program is at the address; its size, last deployment slot and upgrade authority are printed. A program no one can upgrade is a warning. |
| Event authority | The SDK's constant is the program's `__event_authority` address. |
| Kamino | The JLP market's reserves read; under 1,000 USDC left to borrow is a warning. |
| Phoenix | The API answers with SOL, BTC and ETH prices (no answer is a warning), and the three order books are on chain. With `--owner`, each book is read through Hawkeye with the owner as the simulation's payer: crossed or one-sided is a warning. |
| Keeper | `/health` answers 200. |
| Owner | At least 0.05 SOL; about $200 of JLP, or a warning; and every Crossfeed account of the owner has an active Phoenix trader. |

It prints one line a check (`✓` passed, `!` to look at, `✗` failed, `·` for information), then
a verdict. The exit code is 1 when anything failed, 2 when `SOLANA_RPC_URL` is not a URL. The
RPC's URL may carry a provider's key: only its host is printed.

```bash
pnpm --filter @ballast/preflight test
```
