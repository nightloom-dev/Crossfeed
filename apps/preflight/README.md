# Preflight

Read-only checks before a live run on mainnet. It signs and sends nothing.

```bash
cd apps/preflight
SOLANA_RPC_URL=<your mainnet RPC> pnpm run check -- --owner <wallet> --keeper <keeper URL>
```

| Check | Passes when |
| --- | --- |
| RPC | It answers. The public endpoint passes with a warning: it limits requests. |
| Program | The SDK's address is no longer the placeholder, an upgradeable program is there, and its upgrade authority is printed. |
| Event authority | The SDK's constant is the program's `__event_authority` address. |
| Kamino | The JLP market's reserves read, and USDC can be borrowed. |
| Phoenix | The API answers with SOL, BTC and ETH prices, the three order books are on chain and not crossed (read through Hawkeye with the owner as the simulation's payer). |
| Keeper | `/health` answers 200. |
| Owner | At least 0.05 SOL and about $200 of JLP, and every Crossfeed account of the owner has an active Phoenix trader. |

The RPC's URL may carry a provider's key: only its host is printed. The exit code is 1 when
anything failed.
