/**
 * The owner's wallet, through the Wallet Standard and no library: a wallet announces itself
 * to the page with an event, and the app asks it to connect and to sign. The app never sees
 * a key, and signs nothing itself.
 *
 * The app sends what the wallet signed through its own RPC, so it asks for
 * `solana:signTransaction`, not for the wallet to send.
 */
import { type Address, isAddress } from "@solana/kit";
import { useSyncExternalStore } from "react";

const CHAIN = "solana:mainnet";
/** Where the name of the wallet connected last is kept, to connect it again on the next visit. */
const REMEMBERED = "crossfeed.wallet";

/** An account a wallet shares with the page. */
export interface StandardAccount {
  readonly address: string;
  readonly chains: readonly string[];
}

/** What the app reads of a Wallet Standard wallet. */
export interface StandardWallet {
  readonly name: string;
  /** A data URI of the wallet's icon. */
  readonly icon: string;
  readonly chains: readonly string[];
  readonly features: {
    readonly "standard:connect"?: {
      connect(input?: {
        readonly silent?: boolean;
      }): Promise<{ readonly accounts: readonly StandardAccount[] }>;
    };
    readonly "standard:disconnect"?: { disconnect(): Promise<void> };
    readonly "standard:events"?: {
      on(
        event: "change",
        listener: (changed: { readonly accounts?: readonly StandardAccount[] }) => void,
      ): () => void;
    };
    readonly "solana:signTransaction"?: {
      signTransaction(
        ...inputs: {
          readonly account: StandardAccount;
          readonly transaction: Uint8Array;
          readonly chain: string;
        }[]
      ): Promise<readonly { readonly signedTransaction: Uint8Array }[]>;
    };
  };
}

export interface WalletState {
  /** The wallets on the page that can sign a Solana transaction. */
  readonly wallets: readonly StandardWallet[];
  /** The wallet connected and the account it shares, if one is. */
  readonly connected: {
    readonly wallet: StandardWallet;
    readonly account: StandardAccount;
    readonly address: Address;
  } | null;
}

let state: WalletState = { wallets: [], connected: null };
const listeners = new Set<() => void>();
/** Stops listening to the connected wallet's changes. */
let unwatch = () => {};

function set(next: WalletState) {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

const usable = (wallet: StandardWallet) =>
  wallet.chains.includes(CHAIN) &&
  wallet.features["standard:connect"] !== undefined &&
  wallet.features["solana:signTransaction"] !== undefined;

/** The account to use among those a wallet shares: its first on Solana. */
function chosen(
  accounts: readonly StandardAccount[],
): { readonly account: StandardAccount; readonly address: Address } | undefined {
  const account = accounts.find((one) => one.chains.includes(CHAIN) && isAddress(one.address));
  return account === undefined ? undefined : { account, address: account.address as Address };
}

/** What a wallet calls to announce itself; returns how to take the announcement back. */
function register(...found: StandardWallet[]): () => void {
  const fresh = found.filter((wallet) => usable(wallet) && !state.wallets.includes(wallet));
  set({ ...state, wallets: [...state.wallets, ...fresh] });
  const last = remembered();
  for (const wallet of fresh) {
    if (wallet.name === last && state.connected === null) {
      // Silently: a wallet that no longer trusts the page shows nothing and shares nothing.
      void connect(wallet, true).catch(() => {});
    }
  }
  return () => {
    if (state.connected !== null && found.includes(state.connected.wallet)) {
      unwatch();
    }
    set({
      wallets: state.wallets.filter((wallet) => !found.includes(wallet)),
      connected:
        state.connected !== null && found.includes(state.connected.wallet) ? null : state.connected,
    });
  };
}

/**
 * Starts listening for wallets, those on the page already and those that load later. Called
 * once, when the app starts.
 */
export function watchWallets(target: EventTarget = window): void {
  const api = Object.freeze({ register });
  target.addEventListener("wallet-standard:register-wallet", (event) => {
    (event as CustomEvent<(api: { register: typeof register }) => void>).detail(api);
  });
  target.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
}

/**
 * Asks `wallet` to share an account. Throws what the wallet throws when the owner refuses.
 * `silent` asks without a prompt, and connects nothing if the wallet would need one.
 */
export async function connect(wallet: StandardWallet, silent = false): Promise<void> {
  const connecting = wallet.features["standard:connect"];
  if (connecting === undefined) {
    throw new Error(`${wallet.name} cannot connect`);
  }
  const { accounts } = await connecting.connect(silent ? { silent } : undefined);
  const found = chosen(accounts);
  if (found === undefined) {
    if (silent) {
      return;
    }
    throw new Error(`${wallet.name} shared no Solana account`);
  }
  unwatch();
  // The owner may switch accounts in the wallet, or disconnect there.
  unwatch =
    wallet.features["standard:events"]?.on("change", ({ accounts: changed }) => {
      if (changed === undefined || state.connected?.wallet !== wallet) {
        return;
      }
      const next = chosen(changed);
      set({ ...state, connected: next ? { ...next, wallet } : null });
    }) ?? (() => {});
  set({ ...state, connected: { ...found, wallet } });
  remember(wallet.name);
}

/** Forgets the wallet, and tells it so if it listens. */
export async function disconnect(): Promise<void> {
  const wallet = state.connected?.wallet;
  unwatch();
  unwatch = () => {};
  set({ ...state, connected: null });
  remember(null);
  await wallet?.features["standard:disconnect"]?.disconnect();
}

/** The wallet connected now isn't the one the transaction is for, or none is. */
export class WrongWallet extends Error {}

/**
 * Asks the connected wallet to sign `transaction` (wire bytes, unsigned). Returns the signed
 * transaction, which a wallet may have added instructions of its own to. Throws what the
 * wallet throws when the owner refuses, and `WrongWallet` when `signer` isn't connected.
 */
export async function signTransaction(
  transaction: Uint8Array,
  signer?: Address,
): Promise<Uint8Array> {
  const connected = state.connected;
  if (signer !== undefined && connected?.address !== signer) {
    throw new WrongWallet("the connected wallet isn't the signer");
  }
  const signing = connected?.wallet.features["solana:signTransaction"];
  if (connected === null || signing === undefined) {
    throw new Error("no wallet is connected");
  }
  const [signed] = await signing.signTransaction({
    account: connected.account,
    transaction,
    chain: CHAIN,
  });
  if (signed === undefined) {
    throw new Error(`${connected.wallet.name} returned no transaction`);
  }
  return signed.signedTransaction;
}

/** The wallets found and the one connected. */
export function walletState(): WalletState {
  return state;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWallet(): WalletState {
  return useSyncExternalStore(subscribe, walletState);
}

// Storage may be off (private windows, a strict browser): the wallet is then not remembered.
function remembered(): string | null {
  try {
    return globalThis.localStorage?.getItem(REMEMBERED) ?? null;
  } catch {
    return null;
  }
}

function remember(name: string | null) {
  try {
    if (name === null) {
      globalThis.localStorage?.removeItem(REMEMBERED);
    } else {
      globalThis.localStorage?.setItem(REMEMBERED, name);
    }
  } catch {
    // Not remembered.
  }
}
