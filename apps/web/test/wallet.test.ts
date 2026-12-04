/**
 * The wallet, with a wallet faked the way the Wallet Standard has one announce itself.
 * Each test loads the module afresh: what is connected is the module's state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StandardAccount, StandardWallet } from "../src/wallet.js";

const OWNER = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const OTHER = "JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG";
const solana = (address: string): StandardAccount => ({ address, chains: ["solana:mainnet"] });

/** A wallet that shares `accounts` and signs by adding a byte. */
function fake(name: string, accounts: readonly StandardAccount[] = [solana(OWNER)]) {
  let listener: ((changed: { accounts?: readonly StandardAccount[] }) => void) | undefined;
  const asked: unknown[] = [];
  const wallet: StandardWallet = {
    name,
    icon: "data:image/svg+xml,",
    chains: ["solana:mainnet"],
    features: {
      "standard:connect": {
        connect: async (input) => {
          asked.push(input);
          return { accounts };
        },
      },
      "standard:disconnect": { disconnect: async () => void asked.push("disconnect") },
      "standard:events": {
        on: (_event, heard) => {
          listener = heard;
          return () => {
            listener = undefined;
          };
        },
      },
      "solana:signTransaction": {
        signTransaction: async (...inputs) =>
          inputs.map(({ transaction }) => ({
            signedTransaction: Uint8Array.from([...transaction, 0xff]),
          })),
      },
    },
  };
  return {
    wallet,
    asked,
    change: (next: readonly StandardAccount[]) => listener?.({ accounts: next }),
  };
}

/** The page announces `wallet` to an app that is already listening. */
const announce = (page: EventTarget, wallet: StandardWallet) =>
  page.dispatchEvent(
    new CustomEvent("wallet-standard:register-wallet", {
      detail: (api: { register(wallet: StandardWallet): () => void }) => api.register(wallet),
    }),
  );

let stored: Map<string, string>;
beforeEach(() => {
  vi.resetModules();
  stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

const load = async () => {
  const module = await import("../src/wallet.js");
  const page = new EventTarget();
  return { ...module, page };
};

describe("finding wallets", () => {
  it("lists a wallet on the page before the app and one that loads after", async () => {
    const { watchWallets, walletState, page } = await load();
    const early = fake("Early").wallet;
    page.addEventListener("wallet-standard:app-ready", (event) => {
      (event as CustomEvent<{ register(wallet: StandardWallet): void }>).detail.register(early);
    });
    watchWallets(page);
    const late = fake("Late").wallet;
    announce(page, late);
    announce(page, late);
    expect(walletState().wallets).toEqual([early, late]);
  });

  it("leaves out a wallet of another chain or one that cannot sign a transaction", async () => {
    const { watchWallets, walletState, page } = await load();
    watchWallets(page);
    const { wallet } = fake("Fake");
    announce(page, { ...wallet, name: "Elsewhere", chains: ["eip155:1"] });
    const { "solana:signTransaction": _, ...features } = wallet.features;
    announce(page, { ...wallet, name: "SendsItself", features });
    expect(walletState().wallets).toEqual([]);
  });
});

describe("connecting", () => {
  it("connects the wallet's Solana account and remembers the wallet", async () => {
    const { connect, disconnect, walletState } = await load();
    const { wallet, asked } = fake("Fake", [
      { address: "0xabc", chains: ["eip155:1"] },
      solana(OWNER),
    ]);
    await connect(wallet);
    expect(walletState().connected).toMatchObject({ wallet, address: OWNER });
    expect(stored.get("crossfeed.wallet")).toBe("Fake");
    await disconnect();
    expect(walletState().connected).toBeNull();
    expect(stored.size).toBe(0);
    expect(asked).toEqual([undefined, "disconnect"]);
  });

  it("refuses a wallet that shares no Solana account", async () => {
    const { connect, walletState } = await load();
    await expect(connect(fake("Fake", []).wallet)).rejects.toThrow("no Solana account");
    expect(walletState().connected).toBeNull();
  });

  it("follows the account the owner switches to, and a disconnect in the wallet", async () => {
    const { connect, walletState } = await load();
    const { wallet, change } = fake("Fake");
    await connect(wallet);
    change([solana(OTHER)]);
    expect(walletState().connected?.address).toBe(OTHER);
    change([]);
    expect(walletState().connected).toBeNull();
  });

  it("connects the wallet used last again, without a prompt", async () => {
    stored.set("crossfeed.wallet", "Fake");
    const { watchWallets, walletState, page } = await load();
    watchWallets(page);
    const { wallet, asked } = fake("Fake");
    announce(page, fake("Another").wallet);
    announce(page, wallet);
    await vi.waitFor(() => expect(walletState().connected?.address).toBe(OWNER));
    expect(asked).toEqual([{ silent: true }]);
  });

  it("connects nothing when the wallet used last shares nothing without a prompt", async () => {
    stored.set("crossfeed.wallet", "Fake");
    const { watchWallets, walletState, page } = await load();
    watchWallets(page);
    const { wallet, asked } = fake("Fake", []);
    announce(page, wallet);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(walletState().connected).toBeNull();
  });
});

describe("signing", () => {
  it("has the connected wallet sign, and returns what it signed", async () => {
    const { connect, signTransaction } = await load();
    await connect(fake("Fake").wallet);
    expect(await signTransaction(Uint8Array.of(1, 2))).toEqual(Uint8Array.of(1, 2, 0xff));
  });

  it("signs nothing without a wallet", async () => {
    const { signTransaction } = await load();
    await expect(signTransaction(Uint8Array.of(1))).rejects.toThrow("no wallet");
  });
});
