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

A push to `main` deploys by itself once CI passes: `.github/workflows/deploy-web.yml` builds the
WebAssembly module, stages the app and runs `vercel deploy --prod`. Vercel's own git
integration cannot build the site, because the module is built from Rust and is not in git. The
workflow needs the repository secret `VERCEL_TOKEN` and the variables `VERCEL_ORG_ID` and
`VERCEL_PROJECT_ID` (`orgId` and `projectId` in `.vercel/project.json`). The steps above still
work by hand.

`vercel.json` serves `index.html` for every path that is not a file, so `/check/{wallet}` and
`/account/{id}` load the app, and sends `frame-ancestors 'none'` with the other security headers.
The page's own content security policy is in its `<meta>` tag (`vite.config.ts`).

After the first deploy:

- Open the production URL in a private window. If Vercel asks to log in, turn off Deployment
  Protection for production in the project's settings.
- `og:url` and `og:image` in `../index.html` name the production URL, https://crossfeed-three.vercel.app/: link previews want an absolute address. Change them with the domain.

The site shows the program's address in its footer, on the home page and in the help, as the
SDK has it. When the program's address changes, point the SDK at it first
(`node packages/sdk/scripts/set-program.mjs <id>`), then stage and deploy again. `apps/preflight`
checks the program, the venues, the keeper and an owner's wallet, and changes nothing.
