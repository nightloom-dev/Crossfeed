/**
 * What the scenario does to the node besides what a client does: the fork's cheats, for what
 * no transaction can do (ADR 0018), and an owner's wallet that signs and sends as the site's
 * does (`apps/web/src/tx.ts`): simulate, price, compile, sign, send, wait.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  compile,
  confirmTransaction,
  priorityPrice,
  sendTransaction,
  simulate,
  unitLimit,
} from "@ballast/sdk";
import {
  type Address,
  createKeyPairFromPrivateKeyBytes,
  createSolanaRpc,
  getAddressEncoder,
  getAddressFromPublicKey,
  getTransactionDecoder,
  getTransactionEncoder,
  type Instruction,
  type Rpc,
  type Signature,
  type SolanaRpcApi,
  signTransaction,
} from "@solana/kit";

/** Mainnet's methods, as the clients call them. */
export type ForkRpc = Rpc<SolanaRpcApi>;

/** kit's RPC at the node's address. */
export function forkRpc(url: string): ForkRpc {
  return createSolanaRpc(url) as ForkRpc;
}

/** A JSON-RPC error the node answered. */
export class RpcAnswerError extends Error {
  override readonly name = "RpcAnswerError";
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(`${code}: ${message}`);
  }
}

/** Calls one of the node's `fork_` methods: kit's RPC knows only mainnet's. */
export async function cheat(url: string, method: string, params: readonly unknown[]) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await response.json()) as {
    readonly result?: unknown;
    readonly error?: { readonly code: number; readonly message: string };
  };
  if (body.error !== undefined) {
    throw new RpcAnswerError(body.error.code, `${method}: ${body.error.message}`);
  }
  return body.result;
}

/** A key made in the test, and the file `solana-keygen` would write for it. */
export interface Wallet {
  readonly address: Address;
  readonly keyPair: Awaited<ReturnType<typeof createKeyPairFromPrivateKeyBytes>>;
  /** The keypair file's path. */
  readonly file: string;
}

/** Files the scenario writes: keypairs and the keeper's configuration, removed after. */
export class Scratch {
  readonly dir = mkdtempSync(path.join(tmpdir(), "ballast-e2e-"));

  write(name: string, text: string): string {
    const file = path.join(this.dir, name);
    writeFileSync(file, text, { mode: 0o600 });
    return file;
  }

  /** A fresh key, its file written as `solana-keygen` writes one: the secret, then the public key. */
  async wallet(name: string): Promise<Wallet> {
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const keyPair = await createKeyPairFromPrivateKeyBytes(secret);
    const address = await getAddressFromPublicKey(keyPair.publicKey);
    const bytes = [...secret, ...getAddressEncoder().encode(address)];
    return { address, keyPair, file: this.write(`${name}.keypair.json`, JSON.stringify(bytes)) };
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** A transaction that did not land, with what the node said. */
export class NotLanded extends Error {
  override readonly name = "NotLanded";
  constructor(
    message: string,
    readonly logs: readonly string[] = [],
  ) {
    super(logs.length === 0 ? message : `${message}\n${logs.join("\n")}`);
  }
}

/**
 * Sends `instructions` from `wallet`, which pays and signs, as the site does: a simulation
 * first, which sizes the compute limit, then the signed transaction, then the wait. Resolves
 * with the signature once the node says it landed, and its meta says it did not fail.
 */
export async function land(
  rpc: ForkRpc,
  wallet: Wallet,
  instructions: readonly Instruction[],
): Promise<Signature> {
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const plan = { payer: wallet.address, instructions, lifetime };
  const simulated = await simulate(rpc, plan);
  if (!simulated.ok) {
    throw new NotLanded(
      `the simulation failed: ${JSON.stringify(simulated.error, bigints)}${
        simulated.programError === undefined ? "" : ` (${simulated.programError.name})`
      }`,
      simulated.logs,
    );
  }
  const price = await priorityPrice(rpc, instructions);
  const unsigned = compile({ ...plan, units: unitLimit(simulated.units), price });
  const signed = await signTransaction([wallet.keyPair], getTransactionDecoder().decode(unsigned));
  const signature = await sendTransaction(
    rpc,
    getTransactionEncoder().encode(signed) as Uint8Array,
  );
  const landing = await confirmTransaction(rpc, signature, lifetime.lastValidBlockHeight, {
    interval: 100,
  });
  if (landing.status !== "confirmed") {
    throw new NotLanded(`${signature} ${landing.status}: ${JSON.stringify(landing, bigints)}`);
  }
  await expectLanded(rpc, signature);
  return signature;
}

/** Throws unless the node has `signature` as a transaction that ran without error. */
export async function expectLanded(rpc: ForkRpc, signature: Signature): Promise<void> {
  const transaction = await rpc
    .getTransaction(signature, {
      commitment: "confirmed",
      encoding: "json",
      maxSupportedTransactionVersion: 0,
    })
    .send();
  if (transaction === null) {
    throw new NotLanded(`the node has no transaction ${signature}`);
  }
  if (transaction.meta === null || transaction.meta.err !== null) {
    throw new NotLanded(
      `${signature} failed: ${JSON.stringify(transaction.meta?.err ?? "no meta", bigints)}`,
      transaction.meta?.logMessages ?? [],
    );
  }
}

/** `JSON.stringify`'s replacer for the bigints kit's answers hold. */
export function bigints(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}
