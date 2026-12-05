/**
 * The owner's key, from the keypair file the owner names: it pays every fee and signs every
 * owner instruction. Nothing else holds it, and no message ever quotes the file.
 */
import {
  type Address,
  createKeyPairFromBytes,
  getAddressFromPublicKey,
  getTransactionDecoder,
  getTransactionEncoder,
  signTransaction,
} from "@solana/kit";

/** A keypair file the CLI cannot use. */
export class KeypairError extends Error {
  override readonly name = "KeypairError";
}

export interface Signer {
  readonly address: Address;
  /** Signs a transaction in wire bytes, as the SDK's `compile` gives it. */
  sign(unsigned: Uint8Array): Promise<Uint8Array>;
}

/** A keypair's 64 bytes from its file, as `solana-keygen` writes it: a list of 64 numbers. */
export function keypairBytes(text: string): Uint8Array {
  const problem = "the keypair file must hold a list of 64 numbers, as solana-keygen writes it";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new KeypairError(problem);
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 64 ||
    !parsed.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
  ) {
    throw new KeypairError(problem);
  }
  return new Uint8Array(parsed as number[]);
}

/** A signer from a keypair's 64 bytes. Throws {@link KeypairError} if its two halves do not match. */
export async function signerFromBytes(bytes: Uint8Array): Promise<Signer> {
  let keyPair: Awaited<ReturnType<typeof createKeyPairFromBytes>>;
  try {
    keyPair = await createKeyPairFromBytes(bytes);
  } catch {
    throw new KeypairError("the keypair file holds no key pair: its two halves do not match");
  }
  return {
    address: await getAddressFromPublicKey(keyPair.publicKey),
    async sign(unsigned) {
      const signed = await signTransaction([keyPair], getTransactionDecoder().decode(unsigned));
      return getTransactionEncoder().encode(signed) as Uint8Array;
    },
  };
}
