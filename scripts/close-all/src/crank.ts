/**
 * Phoenix's `ConsumeWithdrawQueue`, the permissionless crank that pays queued withdrawals. It
 * goes to Eternal directly, not through Ballast (ADR 0008).
 */
import {
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_GLOBAL_VAULT,
  PHOENIX_LOG_AUTHORITY,
  PHOENIX_PERP_ASSET_MAP,
  PHOENIX_WITHDRAW_QUEUE,
  type PhoenixAccounts,
  TOKEN_PROGRAM_ADDRESS,
} from "@ballast/sdk";
import { AccountRole, type Address, type Instruction } from "@solana/kit";

/** `ConsumeWithdrawQueue`'s discriminator, from Phoenix Eternal's IDL. */
export const CONSUME_WITHDRAW_QUEUE = Uint8Array.of(228, 40, 211, 139, 39, 212, 116, 113);

/**
 * The crank for the Ballast account's queued request, paying into its associated account of
 * Phoenix's wrapped USDC. It takes no arguments, and 12 accounts: the wallet among them, the
 * trader's authority, which is the Ballast account (the fork's `consume_withdraw_queue`; the
 * program's `venues/phoenix/cpi.rs`).
 *
 * The SDK's `phoenixCrankAccounts` names 11, without the wallet: until part B adds it, the
 * crank is built here, as the keeper builds it (ADR 0013, "The SDK's part").
 */
export function crankInstruction(account: Address, phoenix: PhoenixAccounts): Instruction {
  const ro = (address: Address) => ({ address, role: AccountRole.READONLY });
  const rw = (address: Address) => ({ address, role: AccountRole.WRITABLE });
  return {
    programAddress: PHOENIX_ETERNAL_ADDRESS,
    accounts: [
      ro(PHOENIX_ETERNAL_ADDRESS),
      ro(PHOENIX_LOG_AUTHORITY),
      rw(PHOENIX_GLOBAL_CONFIG),
      rw(PHOENIX_PERP_ASSET_MAP),
      rw(PHOENIX_GLOBAL_VAULT),
      rw(PHOENIX_GLOBAL_TRADER_INDEX),
      rw(PHOENIX_ACTIVE_TRADER_BUFFER),
      rw(PHOENIX_WITHDRAW_QUEUE),
      ro(TOKEN_PROGRAM_ADDRESS),
      ro(account),
      rw(phoenix.phoenixUsdcTokenAccount),
      rw(phoenix.traderAccount),
    ],
    data: CONSUME_WITHDRAW_QUEUE,
  };
}
