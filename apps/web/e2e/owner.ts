/**
 * What the owner's checks share: a chain the test answers for (`chain.ts`) and a Wallet
 * Standard wallet on the page that signs as the owner when the test says so. No key exists
 * anywhere: the "signed" transaction is the unsigned one with filler where the signature goes,
 * and it goes to the test's chain.
 */
import type { Page } from "@playwright/test";
import {
  type Address,
  getAddressEncoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import {
  BALLAST_PROGRAM_ADDRESS,
  KLEND_PROGRAM_ADDRESS,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_HAWKEYE_ADDRESS,
  phoenixTraderAddress,
} from "../../../packages/sdk/src/index.js";
import type { Chain, Stored } from "./chain.js";

/** What the test's chain was sent, and how it answers from now on. */
export interface Served {
  /** The transactions the app sent, in wire bytes as base64. */
  readonly sent: string[];
  /** The RPC stops answering. */
  down: boolean;
  /** What a simulation answers as the transaction's error, in place of success. */
  refusal: unknown;
  /** What the chain does once a transaction is sent: the state the next reading finds. */
  afterSend: ((wire: string) => void) | null;
  /** The registrations Phoenix's API was handed to co-sign and send, in wire bytes as base64. */
  readonly registered: string[];
  /** Changes what Phoenix's API answers when asked to build a registration. */
  tamper: ((answer: Registration) => unknown) | null;
}

/** Phoenix's key that co-signs a registration: here, any address that is nobody's. */
export const ONBOARDER = "EzkM8YbCkBLaCqX2cdxtMyxfTLpKui3mWQWnhe5w2P4Z" as Address;

/** What Phoenix's API answers when asked to build a registration. */
export interface Registration {
  instructions: { programId: string; keys: object[]; data: number[] }[];
  traderPda: string;
  traderOnboarder: string;
}

/**
 * The registration of `authority`'s trader account as Phoenix's API builds it: the payer
 * registers, the onboarder activates.
 */
async function registration(authority: Address, payer: Address): Promise<Registration> {
  const trader = await phoenixTraderAddress(authority);
  const key = (pubkey: string, isSigner = false, isWritable = false) => ({
    pubkey,
    isSigner,
    isWritable,
  });
  return {
    instructions: [
      {
        programId: PHOENIX_ETERNAL_ADDRESS,
        keys: [key(payer, true, true), key(authority), key(trader, false, true)],
        data: [1],
      },
      {
        programId: PHOENIX_ETERNAL_ADDRESS,
        keys: [key(ONBOARDER, true), key(trader, false, true)],
        data: [2],
      },
    ],
    traderPda: trader,
    traderOnboarder: ONBOARDER,
  };
}

/** A trader account Phoenix registered and activated: the flags of one that may deposit. */
function activeTrader(): Stored {
  const data = new Uint8Array(224);
  new DataView(data.buffer).setUint32(96, 0b111110, true);
  return { owner: PHOENIX_ETERNAL_ADDRESS, data };
}

const SIGNATURE = "5".repeat(88);
const context = { slot: 1 };

/**
 * What Hawkeye returns to the simulation of the unsigned transaction `wire`, if it asks for
 * one of its views: the close-all tool reads Phoenix so, without Phoenix's API.
 */
function viewed(wire: string, chain: Chain): Uint8Array | null {
  const { messageBytes } = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  if (!("instructions" in message)) {
    return null;
  }
  for (const instruction of message.instructions) {
    if (message.staticAccounts[instruction.programAddressIndex] === PHOENIX_HAWKEYE_ADDRESS) {
      return chain.view(new Uint8Array(instruction.data ?? []));
    }
  }
  return null;
}

/**
 * The orders the transaction `wire` places on the markets `chain`'s account pins: an order's
 * data ends in its side, its size in base lots and its worst price.
 */
export function placed(
  wire: string,
  chain: Chain,
): { readonly assetId: number; readonly side: "buy" | "sell"; readonly baseLots: bigint }[] {
  const { messageBytes } = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  if (!("instructions" in message)) {
    return [];
  }
  return message.instructions.flatMap((instruction) => {
    const data = new Uint8Array(instruction.data ?? []);
    const accounts = (instruction.accountIndices ?? []).map((at) => message.staticAccounts[at]);
    const market = chain.markets.find(({ orderbook }) => accounts.includes(orderbook));
    if (
      message.staticAccounts[instruction.programAddressIndex] !== BALLAST_PROGRAM_ADDRESS ||
      market === undefined ||
      data.length < 17
    ) {
      return [];
    }
    const order = new DataView(data.buffer, data.length - 17);
    return [
      {
        assetId: market.assetId,
        side: order.getUint8(0) === 0 ? ("buy" as const) : ("sell" as const),
        baseLots: order.getBigUint64(1, true),
      },
    ];
  });
}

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
  const served: Served = {
    sent: [],
    down: false,
    refusal: null,
    afterSend: null,
    registered: [],
    tamper: null,
  };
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
      case "simulateTransaction": {
        const view = viewed(params[0] as string, chain);
        const readBack = (params[1] as { accounts?: { addresses: Address[] } }).accounts;
        return {
          context,
          value: {
            // A refusal is the program's or a venue's: reading a view of Hawkeye's still works.
            err: view === null ? served.refusal : null,
            logs: [],
            unitsConsumed: served.refusal === null ? 120_000 : 0,
            // The accounts as they are: the test's chain runs no program.
            accounts: readBack?.addresses.map((at) => stored(chain.accounts.get(at))) ?? null,
            returnData:
              view === null
                ? null
                : {
                    programId: PHOENIX_HAWKEYE_ADDRESS,
                    data: [Buffer.from(view).toString("base64"), "base64"],
                  },
          },
        };
      }
      case "getSignaturesForAddress":
        // No history: the overview's autopilot card says it hasn't acted yet.
        return [];
      case "getRecentPrioritizationFees":
        return [{ slot: 1, prioritizationFee: 2_000 }];
      case "sendTransaction":
        served.sent.push(params[0] as string);
        served.afterSend?.(params[0] as string);
        return SIGNATURE;
      case "getSignatureStatuses":
        return {
          context,
          value: [{ slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" }],
        };
      case "getBlockHeight":
      case "getSlot":
        return 1;
      case "getBalance":
        // What a simulation leaves the payer, and 0.03 SOL that every transaction costs here.
        return { context, value: 2_039_280 + 30_000_000 };
      case "getMinimumBalanceForRentExemption":
        return 2_039_280;
      case "getTokenAccountsByOwner":
        // Every token account of the owner asked for, found by the owner its bytes name.
        return {
          context,
          value: [...chain.accounts].flatMap(([pubkey, found]) =>
            found.data.length === 165 &&
            Buffer.from(found.data.subarray(32, 64)).equals(
              Buffer.from(getAddressEncoder().encode(params[0] as Address)),
            )
              ? [{ pubkey, account: stored(found) }]
              : [],
          ),
        };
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
  await page.route("https://perp-api.phoenix.trade/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }
    if (request.method() !== "POST") {
      await route.fulfill({ json: chain.phoenix(pathname), headers });
      return;
    }
    const asked = request.postDataJSON() as {
      readonly traderAuthority: Address;
      readonly txFeePayer: Address;
      readonly transaction?: string;
    };
    if (pathname === "/v1/exchange/build-register-ixs") {
      const built = await registration(asked.traderAuthority, asked.txFeePayer);
      await route.fulfill({ json: served.tamper?.(built) ?? built, headers });
      return;
    }
    // `send-register-ixs`: Phoenix signs and sends, and the trader account is there, active.
    served.registered.push(asked.transaction ?? "");
    (chain.accounts as Map<Address, Stored>).set(
      await phoenixTraderAddress(asked.traderAuthority),
      activeTrader(),
    );
    await route.fulfill({ json: { signature: SIGNATURE }, headers });
  });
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
                  ? resolve(
                      inputs.map(({ transaction }) => ({
                        // In place of the first signature, bytes that are not zero.
                        signedTransaction: Uint8Array.from(transaction, (byte, at) =>
                          at >= 1 && at <= 64 ? 7 : byte,
                        ),
                      })),
                    )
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
