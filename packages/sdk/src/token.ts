/**
 * SPL Token's part in what the owner signs (ADR 0008, "Wallet → account"): the account's
 * token accounts are associated ones the client creates, and tokens reach them by a plain
 * transfer from the owner's wallet. No Ballast instruction is involved.
 */
import {
  AccountRole,
  type Address,
  type GetMultipleAccountsApi,
  getBase64Encoder,
  type Instruction,
  type Rpc,
} from "@solana/kit";
import { ByteReader, ByteWriter, SYSTEM_PROGRAM_ADDRESS } from "./core.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  associatedTokenAddress,
  TOKEN_PROGRAM_ADDRESS,
} from "./venues/kamino.js";

/**
 * `CreateIdempotent` of the Associated Token program: `owner`'s associated token account of
 * `mint`, at `tokenAccount`; nothing happens if it is there. `payer` pays its rent.
 */
export function createTokenAccountInstruction(input: {
  readonly payer: Address;
  readonly owner: Address;
  readonly mint: Address;
  /** {@link associatedTokenAddress} of the owner and the mint. */
  readonly tokenAccount: Address;
}): Instruction {
  return {
    programAddress: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    accounts: [
      { address: input.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: input.tokenAccount, role: AccountRole.WRITABLE },
      { address: input.owner, role: AccountRole.READONLY },
      { address: input.mint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: TOKEN_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    ],
    data: new Uint8Array([1]),
  };
}

/**
 * SPL Token's `TransferChecked`: `amount` base units of `mint` from `source`, which `owner`
 * signs for, to `destination`. The token program refuses another mint or other decimals.
 */
export function transferInstruction(input: {
  readonly source: Address;
  readonly mint: Address;
  readonly destination: Address;
  readonly owner: Address;
  readonly amount: bigint;
  readonly decimals: number;
}): Instruction {
  return {
    programAddress: TOKEN_PROGRAM_ADDRESS,
    accounts: [
      { address: input.source, role: AccountRole.WRITABLE },
      { address: input.mint, role: AccountRole.READONLY },
      { address: input.destination, role: AccountRole.WRITABLE },
      { address: input.owner, role: AccountRole.READONLY_SIGNER },
    ],
    data: new ByteWriter(10)
      .u8(12, "tag")
      .u64(input.amount, "amount")
      .u8(input.decimals, "decimals")
      .finish(),
  };
}

/** An SPL Token account's amount: after its mint and its owner. */
const AMOUNT_OFFSET = 64;

/**
 * What `owner`'s associated token accounts of `mints` hold, in base units, in the order of
 * `mints`; zero for an account that does not exist.
 */
export async function readTokenBalances(
  rpc: Rpc<GetMultipleAccountsApi>,
  owner: Address,
  mints: readonly Address[],
): Promise<bigint[]> {
  const accounts = await Promise.all(mints.map((mint) => associatedTokenAddress(owner, mint)));
  const { value } = await rpc
    .getMultipleAccounts(accounts, { encoding: "base64", commitment: "confirmed" })
    .send();
  return value.map((account) =>
    account === null || account.owner !== TOKEN_PROGRAM_ADDRESS
      ? 0n
      : new ByteReader(getBase64Encoder().encode(account.data[0]) as Uint8Array).u64(AMOUNT_OFFSET),
  );
}
