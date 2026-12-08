# 0010. The web app's stack: a Vite single-page app on shared packages

- Status: accepted
- Date: 2026-12-04

## Context

The web app needs a stack. React and TypeScript are given; single-page or server-rendered is open. Facts that decide it:

- **Everything the app shows is read in the browser.** The account, the venues and the prices come from an RPC and from Phoenix's public API. There is no Ballast server to render pages, and the indexer (ADR 0017) is a convenience the app must work without.
- **The prototype already has the screens** (`apps/prototype`): components, styles, words and the model behind the numbers. The app must show the same screens from chain data, not a second copy of them.
- **The public mainnet RPC refuses browsers.** `api.mainnet-beta.solana.com` answers HTTP 403 to any request that carries an `Origin` header, whatever the method, and answers the same request without the header. Checked on 2026-12-04 with `getSlot` and `getProgramAccounts`.
- **A key in a Vite variable is public.** `VITE_*` values are compiled into the bundle.
- **Phoenix's API allows any origin** (`access-control-allow-origin: *`), so the browser calls it directly.

## Decision

- **A single-page app built with Vite**, `apps/web`, with the prototype's pinned versions: React 19.3, Vite 8.3, TypeScript from the workspace. Workspace packages are read from source through the `source` export condition, as in the prototype.
- **Routes without a router library.** `src/route.ts` parses the path and uses the History API, and lists the addresses at its top. A library is added when nested layouts or data loading per route need one.
- **Three shared packages hold what both apps use:**
  - `@ballast/ui`: the design system's components, its styles and the binding of `@ballast/copy` to React (`I18n`). The prototype's components moved there.
  - `@ballast/sdk/risk`: the model of the strategy (JLP as a basket, both venues, the autopilot minute by minute, headroom). It was the prototype's `model/`; now the web app's numbers and the prototype's are the same code, which follows the backtest.
  - `@ballast/sdk`: reading the chain and the venues, and the wallet check itself (`check.ts`). The app has no business logic of its own.
- **The app reads the chain through `/rpc` on its own origin.** The host routes `/rpc` to an RPC and keeps that RPC's key on the server. Vite's dev and preview servers pass `/rpc` to the public mainnet RPC without the `Origin` header (`BALLAST_DEV_RPC` picks another). `VITE_RPC_URL` overrides the address for an RPC that needs no secret.
- **The wallet check needs no wallet and no Ballast program.** It finds the wallet's obligations in Kamino's JLP market with `getProgramAccounts` (filters: size, market, owner), prices them with the reserves, reads Phoenix from its API, and runs the model in the browser.
- **The replay's prices are a committed fixture**, `packages/sdk/src/risk/feb2026.generated.ts`: 5 and 6 February 2026, each minute's close as a level of the opening price. `make replay-data` writes it from the minute prices `make backtest-data` fetches. The backtest's own data stays uncommitted.
- **The wallet connects through the Wallet Standard, with no library** (`src/wallet.ts`). A wallet announces itself with the standard's events; the app needs `standard:connect` and `solana:signTransaction` on `solana:mainnet`. The wallet only signs: the app sends the signed transaction through its own RPC and waits for it by polling (`@ballast/sdk`, `tx`). So the app simulates before it asks for a signature, follows the transaction itself, and works against a fork the wallet knows nothing about.
- **No query library yet.** The check is one read per page. The library with a cache and subscriptions is chosen with the account screen, which needs live data.

## Alternatives

- **Next.js with server rendering.** It would render nothing the browser can't: every page is one wallet's live state. It adds a server to run and to secure. The one thing a server gives, hiding the RPC's key, a route on any static host does too.
- **Calling an RPC by its full address from the browser.** Works only with a provider that allows browser origins, and puts its key in the bundle. Kept as `VITE_RPC_URL` for keyless endpoints.
- **Deriving the obligations' addresses instead of `getProgramAccounts`.** A wallet's obligations are PDAs of a tag, an id and two seed accounts, and Kamino Multiply uses its own tags: guessing them misses obligations. Revisit if the RPC a deployment uses refuses `getProgramAccounts`.
- **The screens stay in the prototype, the app copies them.** Two copies drift. Rejected.
- **A wallet adapter library.** It wraps the same standard and brings its own interface and dependencies; the app needs to list wallets, connect one and have it sign. Revisit for mobile wallets, which connect by deep links rather than announce themselves.
- **`solana:signAndSendTransaction`.** The wallet would send through its own RPC: no simulation of ours before the signature, no fork, and a status the app has to guess at. Wallets that only send are left out of the list.

## Consequences

- A deployment needs two rules from its host: every path serves `index.html`, and `/rpc` goes to an RPC that allows `getProgramAccounts` on klend.
- The prototype's screens move to `@ballast/ui` as the app needs them, with what they show computed from chain data by the same model.
- The model lives in the SDK, so the keeper and third parties get the same estimate, and its tests run with the SDK's.
- A wallet may add instructions of its own to what it signs (Phantom and Solflare add Lighthouse's checks). The owner's instructions do not mind; the autopilot's composition guard does (ADR 0009), so the app does not send those from a wallet.
- The fixture is two days of an exchange's prices in a public repository. It is small and derived (levels, not prices), but it is the only market data the repository holds.

## Refinements

- **The account screen without a query library** (Decision, "No query library yet"). The account's screens came without one. `src/account.ts` reads the account again every 30 seconds while the page is visible, and when it becomes visible again, through `useSyncExternalStore` (`useReadings`). Nothing subscribes.
- **The deployment** (Consequences, the two rules from the host). The site is hosted on Vercel (`apps/web/vercel/`). `vercel.json` serves `index.html` for every path that is not a file and routes `/rpc` to a function, `api/rpc.mjs`, which passes on only the methods the app, the SDK and close-all call, to the RPC in the server-side variable `SOLANA_RPC_URL`, or to the public endpoint without it. A push to `main` deploys once CI passes (`.github/workflows/deploy-web.yml`). The program the site reads is on mainnet since 2026-12-06 (`docs/ops/mainnet-launch.md`).
