interface ImportMetaEnv {
  /** The Solana RPC the app reads from; the public mainnet endpoint without it. */
  readonly VITE_RPC_URL?: string;
  /** `chain`: read Phoenix from the chain alone, never its API. For a fork or a local validator. */
  readonly VITE_PHOENIX?: string;
}
