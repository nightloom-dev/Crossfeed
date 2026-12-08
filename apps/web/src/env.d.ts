interface ImportMetaEnv {
  /** The Solana RPC the app reads from; `/rpc` on the page's own origin without it (`src/rpc.ts`). */
  readonly VITE_RPC_URL?: string;
  /** `chain`: read Phoenix from the chain alone, never its API. For a fork or a local validator. */
  readonly VITE_PHOENIX?: string;
}
