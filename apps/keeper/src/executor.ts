/**
 * Sending (ADR 0012, "Transactions"): the instructions a simulation ran, with a compute limit
 * from what it used, a priority fee from what recent blocks paid, a fresh blockhash and the
 * lookup table; signed by the keeper's key, sent to every provider, and sent again until it
 * lands or can no longer land.
 */
import { compile, type Landing, unitLimit } from "@ballast/sdk";
import {
  type Address,
  type AddressesByLookupTableAddress,
  createKeyPairFromBytes,
  getAddressFromPublicKey,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getTransactionEncoder,
  type Instruction,
  type Signature,
  signTransaction,
} from "@solana/kit";
import type { Chain } from "./chain.js";
import { describe } from "./probe.js";

/** The keeper's key: it pays the fee and signs as the remedies' caller, and nothing else. */
export interface Signer {
  readonly address: Address;
  /** Signs a transaction in wire bytes, as {@link compile} gives it. */
  sign(unsigned: Uint8Array): Promise<Uint8Array>;
}

/** A signer from a keypair's 64 bytes, as `solana-keygen` writes them. */
export async function signerFromBytes(bytes: Uint8Array): Promise<Signer> {
  const keyPair = await createKeyPairFromBytes(bytes);
  return {
    address: await getAddressFromPublicKey(keyPair.publicKey),
    async sign(unsigned) {
      const signed = await signTransaction([keyPair], getTransactionDecoder().decode(unsigned));
      return getTransactionEncoder().encode(signed) as Uint8Array;
    },
  };
}

/** How a send ended. */
export type Sent =
  | (Landing & { readonly signature: Signature })
  /** No provider took it: nothing was sent. */
  | { readonly status: "unsent"; readonly reason: string }
  /** It was sent, and its fate could not be read: the next probe decides afresh. */
  | { readonly status: "lost"; readonly signature: Signature; readonly reason: string };

export interface ExecutorOptions {
  readonly chain: Chain;
  readonly signer: Signer;
  readonly lookupTables: () => AddressesByLookupTableAddress;
  readonly maxPriorityPrice: bigint;
  /** How often the same transaction is sent again while it waits, in milliseconds. */
  readonly resendEvery: number;
  readonly sleep: (ms: number) => Promise<void>;
}

/** The most a transaction takes in wire bytes. */
export const MAX_TRANSACTION_SIZE = 1_232;
/**
 * What the priority fee's instruction adds to a transaction that already sets its compute
 * limit: its program's index, the lengths of its accounts and its data, a byte each, and
 * nine bytes of data.
 */
export const PRICE_INSTRUCTION_SIZE = 12;

export class Executor {
  #inFlight = 0;

  constructor(private readonly options: ExecutorOptions) {}

  /** Transactions sent and not yet landed, failed or expired. */
  get inFlight(): number {
    return this.#inFlight;
  }

  /**
   * Sends `instructions`, which used `units` in simulation, and waits for how it ends.
   * Never throws: what went wrong is in the result.
   */
  async execute(instructions: readonly Instruction[], units: number): Promise<Sent> {
    const { chain, signer } = this.options;
    this.#inFlight += 1;
    try {
      let signed: Uint8Array;
      let lifetime: Awaited<ReturnType<Chain["blockhash"]>>;
      try {
        lifetime = await chain.blockhash();
        const price = await chain.priorityPrice(instructions, this.options.maxPriorityPrice);
        signed = await signer.sign(
          compile({
            payer: signer.address,
            instructions,
            lifetime,
            units: unitLimit(units),
            price,
            lookupTables: this.options.lookupTables(),
          }),
        );
      } catch (error) {
        return { status: "unsent", reason: describe(error) };
      }
      if (signed.length > MAX_TRANSACTION_SIZE) {
        return {
          status: "unsent",
          reason: `${signed.length} bytes: more than a transaction holds`,
        };
      }
      const signature = getSignatureFromTransaction(getTransactionDecoder().decode(signed));
      try {
        await chain.send(signed);
      } catch (error) {
        return { status: "unsent", reason: describe(error) };
      }
      try {
        const landing = await chain.confirm(
          signature,
          lifetime.lastValidBlockHeight,
          async (ms) => {
            await this.options.sleep(ms);
            // The same bytes again: a node may have dropped them, and they land only once.
            await chain.send(signed).catch(() => undefined);
          },
          this.options.resendEvery,
        );
        return { ...landing, signature };
      } catch (error) {
        return { status: "lost", signature, reason: describe(error) };
      }
    } finally {
      this.#inFlight -= 1;
    }
  }
}
