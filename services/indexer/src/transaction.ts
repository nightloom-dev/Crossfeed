/**
 * One transaction from the chain: its shape checked at the boundary (`ballast-plan.md`
 * 2.3), its events read by the SDK's walker (ADR 0005, "Reading events"), and what the
 * events do not say but the transaction does: who created an account.
 *
 * Nothing here decodes an event: that is the SDK's. Two readings are local until the SDK has
 * them (asks of part B, ADR 0017): the owner and index in `create_account`'s instruction, and
 * the header of an event type the SDK does not know.
 */
import {
  BallastDecodeError,
  type BallastEvent,
  findBallastAccountAddress,
  INSTRUCTION_TAG,
  readTransactionEvents,
  type TransactionInstruction,
  type TransactionWithMeta,
} from "@ballast/sdk";
import { type Address, getAddressDecoder, getBase58Encoder, isAddress } from "@solana/kit";
import { toJson } from "./json.js";

/** An event as the store keeps it. */
export interface ExtractedEvent {
  /** Its place among the transaction's events. */
  readonly position: number;
  /** The account it is about; `null` for an unknown type too short to hold the header. */
  readonly account: Address | null;
  readonly seq: bigint | null;
  readonly name: BallastEvent["name"];
  readonly version: number;
  /** The event as the SDK decoded it, in its JSON form (`json.ts`). */
  readonly body: string;
  /** For the event that created an account: its owner, checked against the account's seeds. */
  readonly owner: Address | null;
}

/** What a transaction gave. */
export type Extracted =
  | { readonly status: "failed" }
  | { readonly status: "quiet" }
  | { readonly status: "events"; readonly events: readonly ExtractedEvent[] }
  /** Not readable: kept with the reason, so the account shows a gap and nothing is made up. */
  | { readonly status: "quarantined"; readonly reason: string };

/** The tag that starts `create_account`'s data, its index and its settings: 1 + 2 + 38 bytes. */
const CREATE_ACCOUNT_SIZE = 41;
/** The event header's size: discriminator, version, account, seq, slot, time (ADR 0005). */
const HEADER_SIZE = 65;

const base58 = getBase58Encoder();
const addresses = getAddressDecoder();

/**
 * The events of `raw`, a `getTransaction` result in the `json` encoding, emitted by
 * `program` and signed by `authority`. Never throws: what cannot be read is quarantined.
 */
export async function extract(
  raw: unknown,
  program: Address,
  authority: Address,
): Promise<Extracted> {
  const checked = checkTransaction(raw);
  if (typeof checked === "string") {
    return { status: "quarantined", reason: `malformed transaction: ${checked}` };
  }
  if (checked.meta === null) {
    return { status: "quarantined", reason: "malformed transaction: no meta" };
  }
  if (checked.meta.err !== null) {
    return { status: "failed" };
  }
  let events: BallastEvent[];
  try {
    events = readTransactionEvents(checked, program, authority);
  } catch (error) {
    // The program wrote it, so it is a bug or a program newer than the SDK: never noise.
    const why = error instanceof BallastDecodeError ? error.message : describe(error);
    return { status: "quarantined", reason: `an event the SDK cannot read: ${why}` };
  }
  if (events.length === 0) {
    return { status: "quiet" };
  }
  const owners = await createdAccounts(checked, program);
  return {
    status: "events",
    events: events.map((event, position) => {
      const header =
        event.name === "Unknown"
          ? unknownHeader(event.bytes)
          : { account: event.account, seq: event.seq };
      const created =
        event.name === "SettingsChanged" && event.change === "created"
          ? (owners.get(event.account) ?? null)
          : null;
      return {
        position,
        account: header?.account ?? null,
        seq: header?.seq ?? null,
        name: event.name,
        version: event.version,
        body: JSON.stringify(toJson(event)),
        owner: created,
      };
    }),
  };
}

/**
 * The header of an event type the SDK does not know. Its account and `seq` sit where every
 * type has them: ADR 0005 changes the header only under new names for every type.
 */
export function unknownHeader(bytes: Uint8Array): { account: Address; seq: bigint } | null {
  if (bytes.length < HEADER_SIZE) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    account: addresses.decode(bytes.subarray(9, 41)),
    seq: view.getBigUint64(41, true),
  };
}

/**
 * The accounts `create_account` made in the transaction, by address, with their owners. The
 * owner signs the instruction as its first account; it is kept only if the account's
 * address is the program's address of that owner and index, so a call that names another
 * owner, whoever made it, names none.
 */
async function createdAccounts(
  transaction: TransactionWithMeta,
  program: Address,
): Promise<Map<Address, Address>> {
  const { message } = transaction.transaction;
  const loaded = transaction.meta?.loadedAddresses;
  const keys = [...message.accountKeys, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])];
  const key = (index: number | bigint | undefined) =>
    index === undefined ? undefined : keys[Number(index)];
  const all = [
    ...message.instructions,
    ...(transaction.meta?.innerInstructions ?? []).flatMap((group) => group.instructions),
  ];
  const found = new Map<Address, Address>();
  for (const ix of all) {
    if (key(ix.programIdIndex) !== program) {
      continue;
    }
    const data = bytesOf(ix.data);
    const owner = key(ix.accounts[0]);
    const account = key(ix.accounts[1]);
    if (
      data?.length !== CREATE_ACCOUNT_SIZE ||
      data[0] !== INSTRUCTION_TAG.createAccount ||
      owner === undefined ||
      account === undefined
    ) {
      continue;
    }
    const index = (data[1] ?? 0) | ((data[2] ?? 0) << 8);
    const derived = await findBallastAccountAddress(owner, index, program);
    if (derived.address === account) {
      found.set(account, owner);
    }
  }
  return found;
}

function bytesOf(data: string | Uint8Array): Uint8Array | null {
  if (typeof data !== "string") {
    return data;
  }
  try {
    return new Uint8Array(base58.encode(data));
  } catch {
    return null;
  }
}

/**
 * `raw` as the walker's input, or where it is not one. Only what the walker and this module
 * read is checked; the rest of the response is ignored.
 */
export function checkTransaction(raw: unknown): TransactionWithMeta | string {
  if (!isObject(raw)) {
    return "not an object";
  }
  const transaction = at(raw, "transaction");
  const message = isObject(transaction) ? at(transaction, "message") : undefined;
  if (!isObject(message)) {
    return "no transaction.message";
  }
  const keys = at(message, "accountKeys");
  if (!isAddressList(keys)) {
    return "transaction.message.accountKeys is not a list of addresses";
  }
  const instructions = instructionList(
    at(message, "instructions"),
    "transaction.message.instructions",
  );
  if (typeof instructions === "string") {
    return instructions;
  }
  const meta = at(raw, "meta");
  if (meta === null) {
    return { transaction: { message: { accountKeys: keys, instructions } }, meta: null };
  }
  if (!isObject(meta) || !("err" in meta)) {
    return "meta has no err";
  }
  const groups = innerGroups(at(meta, "innerInstructions") ?? null);
  if (typeof groups === "string") {
    return groups;
  }
  const loaded = at(meta, "loadedAddresses") ?? null;
  const writable = isObject(loaded) ? at(loaded, "writable") : undefined;
  const readonly = isObject(loaded) ? at(loaded, "readonly") : undefined;
  if (loaded !== null && !(isAddressList(writable) && isAddressList(readonly))) {
    return "meta.loadedAddresses is not two lists of addresses";
  }
  return {
    transaction: { message: { accountKeys: keys, instructions } },
    meta: {
      err: at(meta, "err"),
      innerInstructions: groups,
      loadedAddresses:
        isAddressList(writable) && isAddressList(readonly) ? { writable, readonly } : null,
    },
  };
}

type InnerGroup = { index: number | bigint; instructions: TransactionInstruction[] };

function innerGroups(inner: unknown): InnerGroup[] | string {
  if (inner === null) {
    return [];
  }
  if (!Array.isArray(inner)) {
    return "meta.innerInstructions is not a list";
  }
  const groups: InnerGroup[] = [];
  for (const [i, group] of inner.entries()) {
    const index = isObject(group) ? at(group, "index") : undefined;
    if (!isObject(group) || !isIndex(index)) {
      return `meta.innerInstructions[${i}].index is not an index`;
    }
    const list = instructionList(at(group, "instructions"), `meta.innerInstructions[${i}]`);
    if (typeof list === "string") {
      return list;
    }
    groups.push({ index, instructions: list });
  }
  return groups;
}

function instructionList(value: unknown, path: string): TransactionInstruction[] | string {
  if (!Array.isArray(value)) {
    return `${path} is not a list`;
  }
  const list: TransactionInstruction[] = [];
  for (const [i, ix] of value.entries()) {
    const read = isObject(ix) ? ix : {};
    const program = at(read, "programIdIndex");
    const accounts = at(read, "accounts");
    const data = at(read, "data");
    const height = at(read, "stackHeight") ?? null;
    if (
      !isIndex(program) ||
      !Array.isArray(accounts) ||
      !accounts.every(isIndex) ||
      !(typeof data === "string" || data instanceof Uint8Array) ||
      !(height === null || isIndex(height))
    ) {
      return `${path}[${i}] is not an instruction`;
    }
    list.push({
      programIdIndex: program,
      accounts,
      data,
      ...(height === null ? {} : { stackHeight: height }),
    });
  }
  return list;
}

/** `object[key]`: what strict index access needs, without a lint exception at each read. */
function at(object: Record<string, unknown>, key: string): unknown {
  return object[key];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIndex(value: unknown): value is number | bigint {
  return (
    (typeof value === "number" && Number.isInteger(value) && value >= 0) ||
    (typeof value === "bigint" && value >= 0n)
  );
}

function isAddressList(value: unknown): value is Address[] {
  return Array.isArray(value) && value.every((one) => typeof one === "string" && isAddress(one));
}

/** What went wrong, with what caused it, a few causes deep. */
export function describe(error: unknown, depth = 3): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  return error.cause === undefined || depth <= 1
    ? error.message
    : `${error.message}: ${describe(error.cause, depth - 1)}`;
}
