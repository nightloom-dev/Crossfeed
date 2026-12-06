/**
 * The app's RPC: `/rpc` on its own origin, which the host routes to an RPC
 * (`vite.config.ts` does for development). A browser can't call the public mainnet endpoint
 * itself: it refuses requests that name an origin. `VITE_RPC_URL` picks another URL; it is
 * part of the bundle, so never one with a private key in it.
 */
import { createSolanaRpc } from "@solana/kit";

const RPC_URL = import.meta.env.VITE_RPC_URL ?? new URL("/rpc", location.origin).href;

export const rpc = createSolanaRpc(RPC_URL);

/**
 * Phoenix is read from the chain alone, never from its API (`VITE_PHOENIX=chain`): the RPC is
 * a fork or a local validator (`make fork-rpc`), whose state the API does not know and would
 * answer for with mainnet's. Without it the chain is read only when the API fails.
 */
export const CHAIN_ONLY = import.meta.env.VITE_PHOENIX === "chain";

/** In place of an address in `/check/{wallet}` and `/account/{id}`: the example, which reads nothing. */
export const EXAMPLE = "example";

/**
 * Whether the program is live on the chain the page reads. Until it is, the page says it is a
 * preview (`VITE_LIVE=1` turns that off).
 */
export const LIVE = import.meta.env.VITE_LIVE === "1";
