# The web app on Vercel

A static build plus one function: `/rpc`, the app's Solana RPC (`api/rpc.mjs`). The function
passes only the methods the app calls on to `SOLANA_RPC_URL`, a server-side variable that may
carry a provider's key. Without it, the public mainnet endpoint answers, with its rate limits.
The key never reaches the page: the app reads the chain through `/rpc` on its own origin.

```bash
cd apps/web
pnpm run vercel:stage          # builds the app into vercel/public
cd vercel
vercel link --project crossfeed   # once
vercel env add SOLANA_RPC_URL production   # once, optional: your RPC's URL with its key
vercel deploy --prod
```

`vercel.json` serves `index.html` for every path that is not a file, so `/check/{wallet}` and
`/account/{id}` load the app, and sends `frame-ancestors 'none'` with the other security headers.
The page's own content security policy is in its `<meta>` tag (`vite.config.ts`).

After the first deploy:

- Open the production URL in a private window. If Vercel asks to log in, turn off Deployment
  Protection for production in the project's settings.
- Write that URL into `og:image` in `../index.html`: link previews want an absolute address.

When the program's address changes, point the SDK at it first
(`node packages/sdk/scripts/set-program.mjs <id>`), then stage and deploy again. Once the program
is on mainnet, stage with `VITE_LIVE=1 pnpm run vercel:stage`: the preview badge and notes go,
and the help shows the program's official address. Before the live
run, `apps/preflight` checks the program, the venues, the keeper and the owner's wallet.
