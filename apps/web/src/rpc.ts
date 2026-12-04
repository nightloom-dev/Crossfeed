/**
 * The app's RPC: `/rpc` on its own origin, which the host routes to an RPC
 * (`vite.config.ts` does for development). A browser can't call the public mainnet endpoint
 * itself: it refuses requests that name an origin. `VITE_RPC_URL` picks another URL; it is
 * part of the bundle, so never one with a private key in it.
 */
import { createSolanaRpc } from "@solana/kit";

const RPC_URL = import.meta.env.VITE_RPC_URL ?? new URL("/rpc", location.origin).href;

export const rpc = createSolanaRpc(RPC_URL);

/** In place of an address in `/check/{wallet}` and `/account/{id}`: the example, which reads nothing. */
export const EXAMPLE = "example";
