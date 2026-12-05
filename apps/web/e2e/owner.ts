/**
 * What the owner's checks share: a chain the test answers for (`chain.ts`) and a Wallet
 * Standard wallet on the page that signs as the owner when the test says so. No key exists
 * anywhere: the "signed" transaction is the unsigned one, and it goes to the test's chain.
 */
import type { Page } from "@playwright/test";
import type { Address } from "@solana/kit";
import { KLEND_PROGRAM_ADDRESS } from "../../../packages/sdk/src/index.js";
import type { Chain, Stored } from "./chain.js";

/** What the test's chain was sent, and how it answers from now on. */
export interface Served {
  /** The transactions the app sent, in wire bytes as base64. */
  readonly sent: string[];
  /** The RPC stops answering. */
  down: boolean;
  /** What a simulation answers as the transaction's error, in place of success. */
  refusal: unknown;
}

const SIGNATURE = "5".repeat(88);
const context = { slot: 1 };

const stored = (found: Stored | undefined) =>
  found === undefined
    ? null
    : {
        data: [Buffer.from(found.data).toString("base64"), "base64"],
        executable: false,
        lamports: 2_039_280,
        owner: found.owner,
        rentEpoch: 0,
        space: found.data.length,
      };

/** Answers `/rpc` and Phoenix's API from `chain`, for as long as the page lives. */
export async function serve(page: Page, chain: Chain): Promise<Served> {
  const served: Served = { sent: [], down: false, refusal: null };
  const answer = (method: string, params: readonly unknown[]): unknown => {
    switch (method) {
      case "getMultipleAccounts":
        return {
          context,
          value: (params[0] as Address[]).map((at) => stored(chain.accounts.get(at))),
        };
      case "getProgramAccounts":
        // The account's obligation, asked for by its owner.
        return params[0] === KLEND_PROGRAM_ADDRESS &&
          JSON.stringify(params[1]).includes(chain.account)
          ? [{ pubkey: chain.obligation.address, account: stored(chain.obligation.stored) }]
          : [];
      case "getLatestBlockhash":
        return {
          context,
          value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1_000 },
        };
      case "simulateTransaction":
        return {
          context,
          value: {
            err: served.refusal,
            logs: [],
            unitsConsumed: served.refusal === null ? 120_000 : 0,
            accounts: [null],
            returnData: null,
          },
        };
      case "getRecentPrioritizationFees":
        return [{ slot: 1, prioritizationFee: 2_000 }];
      case "sendTransaction":
        served.sent.push(params[0] as string);
        return SIGNATURE;
      case "getSignatureStatuses":
        return {
          context,
          value: [{ slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" }],
        };
      case "getBlockHeight":
        return 1;
      default:
        throw new Error(`the test's chain does not answer ${method}`);
    }
  };
  await page.route("**/rpc", async (route) => {
    if (served.down) {
      await route.fulfill({ status: 503, body: "" });
      return;
    }
    const { id, method, params } = route.request().postDataJSON() as {
      readonly id: unknown;
      readonly method: string;
      readonly params?: readonly unknown[];
    };
    await route.fulfill({ json: { jsonrpc: "2.0", id, result: answer(method, params ?? []) } });
  });
  await page.route("https://perp-api.phoenix.trade/**", (route) =>
    route.fulfill({
      json: chain.phoenix(new URL(route.request().url()).pathname),
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  return served;
}

/** The test's wallet as the page sees it. */
interface TestWallet {
  /** How many signatures the app has asked for. */
  asked: number;
  /** Answers the signature being asked for: signed, or refused. */
  answer: ((signed: boolean) => void) | null;
}
type WithWallet = typeof globalThis & { __wallet: TestWallet };

/**
 * Puts a wallet of `owner` on the page before the app starts, remembered as the one
 * connected last, so the app connects it at once. It holds each signature until
 * {@link sign} answers it.
 */
export async function connectWallet(page: Page, owner: Address): Promise<void> {
  await page.addInitScript((address) => {
    const CHAIN = "solana:mainnet";
    const NAME = "Test Wallet";
    const state: TestWallet = { asked: 0, answer: null };
    (globalThis as WithWallet).__wallet = state;
    const account = {
      address,
      publicKey: new Uint8Array(32),
      chains: [CHAIN],
      features: ["solana:signTransaction"],
    };
    const wallet = {
      version: "1.0.0",
      name: NAME,
      icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E",
      chains: [CHAIN],
      accounts: [account],
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
        "solana:signTransaction": {
          version: "1.0.0",
          signTransaction: (...inputs: { readonly transaction: Uint8Array }[]) => {
            state.asked += 1;
            return new Promise((resolve, reject) => {
              state.answer = (signed) =>
                signed
                  ? resolve(inputs.map(({ transaction }) => ({ signedTransaction: transaction })))
                  : reject(new Error("the owner refused"));
            });
          },
        },
      },
    };
    type Api = { register(...wallets: unknown[]): unknown };
    const announce = (api: Api) => api.register(wallet);
    globalThis.addEventListener("wallet-standard:app-ready", (event) =>
      announce((event as CustomEvent<Api>).detail),
    );
    globalThis.dispatchEvent(
      new CustomEvent("wallet-standard:register-wallet", { detail: announce }),
    );
    globalThis.localStorage.setItem("crossfeed.wallet", NAME);
  }, owner);
}

/** Answers the signature the wallet is asked for: signs, or refuses. */
export async function sign(page: Page, signed = true): Promise<void> {
  await page.waitForFunction(() => (globalThis as WithWallet).__wallet.answer !== null);
  await page.evaluate((yes) => {
    const wallet = (globalThis as WithWallet).__wallet;
    wallet.answer?.(yes);
    wallet.answer = null;
  }, signed);
}

/** How many signatures the app has asked the wallet for. */
export function signaturesAsked(page: Page): Promise<number> {
  return page.evaluate(() => (globalThis as WithWallet).__wallet.asked);
}
