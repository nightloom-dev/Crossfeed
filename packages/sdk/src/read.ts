/**
 * A Ballast account read from the chain (`ballast-plan.md`, 4.1, `account`): the account
 * itself, what it holds on both venues and in its own USDC token account, and the same as
 * the model's account (`risk`), which the screens build their state from.
 */
import type { Address, GetMultipleAccountsApi, Rpc } from "@solana/kit";
import { getBase64Encoder } from "@solana/kit";
import { type BallastAccount, decodeBallastAccount, findBallastAccountAddress } from "./account.js";
import { modelPositions, type PhoenixSource, readWallet, type WalletPositions } from "./check.js";
import { BALLAST_PROGRAM_ADDRESS, ByteReader } from "./core.js";
import { type Account, holdsNothing, type Rule, type State, stateOf } from "./risk/index.js";
import { isKnownSettings } from "./settings.js";
import { associatedTokenAddress } from "./venues/kamino.js";
import { USDC_MINT } from "./venues/phoenix.js";

type ReadApi = Parameters<typeof readWallet>[0];

/** A Ballast account and what it holds. */
export interface AccountReading {
  readonly address: Address;
  readonly account: BallastAccount;
  /** The account's Kamino obligation and Phoenix trader, with the prices to value them. */
  readonly positions: WalletPositions;
  /** USDC in the account's own token account, at no venue, in micro-dollars. */
  readonly idle: bigint;
  /** What the account holds, as the model sees it. */
  readonly model: Account;
  /** Positions the model doesn't cover: other markets, isolated subaccounts. */
  readonly unsupported: readonly string[];
}

/**
 * What `reading` amounts to: its health, what the rule asks for and the headroom in each
 * mode of the autopilot (`risk`'s `stateOf`). `null` for an account that holds nothing.
 * Throws for settings a newer program wrote and the rule does not know.
 */
export function readingState(reading: AccountReading, rule: Rule): State | null {
  const { settings } = reading.account;
  if (!isKnownSettings(settings)) {
    throw new Error(`account ${reading.address} has settings this SDK does not know`);
  }
  if (holdsNothing(reading.model)) {
    return null;
  }
  // The yield is not read here: it needs the account's history.
  return stateOf(reading.model, reading.positions.jlp, reading.positions.prices, rule, settings, {
    address: reading.address,
    spent: 0n,
    minutes: 1,
  });
}

/** An SPL Token account's amount: after its mint and its owner. */
const TOKEN_AMOUNT_OFFSET = 64;

/**
 * Reads the Ballast account at `address`; `null` if there is none. Throws
 * `BallastDecodeError` for an account of a layout this SDK does not read.
 *
 * Phoenix's side comes from its API, and from the chain when the API fails; with
 * `phoenix.chainOnly`, from the chain alone, which a fork or a local validator needs.
 */
export async function readAccount(
  rpc: ReadApi,
  address: Address,
  options: { readonly phoenix?: PhoenixSource; readonly programAddress?: Address } = {},
): Promise<AccountReading | null> {
  const usdc = await associatedTokenAddress(address, USDC_MINT);
  const { value } = await rpc.getMultipleAccounts([address, usdc], { encoding: "base64" }).send();
  const [stored, tokens] = value;
  if (
    stored === null ||
    stored === undefined ||
    stored.owner !== (options.programAddress ?? BALLAST_PROGRAM_ADDRESS)
  ) {
    return null;
  }
  const bytes = (data: readonly [string, string]) =>
    getBase64Encoder().encode(data[0]) as Uint8Array;
  const account = decodeBallastAccount(bytes(stored.data));
  // The venues know the account by its address: it owns the obligation and the trader.
  // The owner's wallet paid for the account, so it is there for the views to be simulated as.
  const positions = await readWallet(rpc, address, { payer: account.owner, ...options.phoenix });
  const idle =
    tokens === null || tokens === undefined
      ? 0n
      : new ByteReader(bytes(tokens.data)).u64(TOKEN_AMOUNT_OFFSET);
  const { lending, trading, unsupported } = modelPositions(positions);
  return {
    address,
    account,
    positions,
    idle,
    model: { jlp: lending?.jlp ?? 0n, debt: lending?.debt ?? 0n, ...trading, idle },
    unsupported,
  };
}

/**
 * The addresses of `owner`'s accounts among its first `count` numbers. An owner's
 * accounts are program addresses of the owner and a number, so no index is needed.
 */
export async function findOwnerAccounts(
  rpc: Rpc<GetMultipleAccountsApi>,
  owner: Address,
  options: { readonly count?: number; readonly programAddress?: Address } = {},
): Promise<Address[]> {
  const program = options.programAddress ?? BALLAST_PROGRAM_ADDRESS;
  const addresses = await Promise.all(
    Array.from({ length: options.count ?? 8 }, async (_, index) => {
      const found = await findBallastAccountAddress(owner, index, program);
      return found.address;
    }),
  );
  const { value } = await rpc.getMultipleAccounts(addresses, { encoding: "base64" }).send();
  return addresses.filter((_, i) => value[i]?.owner === program);
}
