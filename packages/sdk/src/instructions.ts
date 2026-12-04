/**
 * Builders of the program's instructions (`docs/reference/instructions.md`). Each takes the
 * addresses it needs and returns a `@solana/kit` instruction. Builders only encode: whether
 * the values make sense is the program's decision.
 */

import type { Settings } from "@ballast/math";
import { type AccountMeta, AccountRole, type Address, type Instruction } from "@solana/kit";
import {
  BALLAST_PROGRAM_ADDRESS,
  ByteWriter,
  EVENT_AUTHORITY_ADDRESS,
  SYSTEM_PROGRAM_ADDRESS,
} from "./core.js";
import { SETTINGS_SIZE, writeSettings } from "./settings.js";

/** Instruction tags. Owner instructions use `0x00..=0x3F`, permissionless ones `0x40..=0x7F`. */
export const INSTRUCTION_TAG = {
  createAccount: 0x00,
  openKamino: 0x01,
  openPhoenix: 0x02,
  updateSettings: 0x10,
  depositCollateral: 0x20,
  withdrawCollateral: 0x21,
  borrow: 0x22,
  repay: 0x23,
  depositMargin: 0x28,
  withdrawMargin: 0x29,
  claimMargin: 0x2a,
  placeOrder: 0x2b,
  reducePosition: 0x2c,
  cancelOrders: 0x2d,
  withdrawTokens: 0x30,
  closeTokenAccount: 0x31,
  withdrawLamports: 0x32,
  applySettings: 0x40,
  topUpTrading: 0x41,
  repayLending: 0x42,
  returnExcess: 0x43,
  reduceTrading: 0x44,
  finishWithdrawal: 0x45,
} as const;

/** How long a risk-increasing settings change waits before it can be applied, in seconds. */
export const SETTINGS_DELAY_SECONDS = 3600;

/** The two accounts every instruction that emits an event takes last (ADR 0005). */
const EVENT_ACCOUNTS: readonly AccountMeta[] = [
  { address: EVENT_AUTHORITY_ADDRESS, role: AccountRole.READONLY },
  { address: BALLAST_PROGRAM_ADDRESS, role: AccountRole.READONLY },
];

/**
 * `create_account`: create the owner's account number `index`, with `settings` in force.
 * `account` is {@link findBallastAccountAddress} of the owner and `index`.
 */
export function createAccountInstruction(input: {
  readonly owner: Address;
  readonly account: Address;
  readonly index: number;
  readonly settings: Settings;
}): Instruction {
  const data = new ByteWriter(1 + 2 + SETTINGS_SIZE)
    .u8(INSTRUCTION_TAG.createAccount, "tag")
    .u16(input.index, "index");
  writeSettings(data, input.settings);
  return {
    programAddress: BALLAST_PROGRAM_ADDRESS,
    accounts: [
      { address: input.owner, role: AccountRole.WRITABLE_SIGNER },
      { address: input.account, role: AccountRole.WRITABLE },
      { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      ...EVENT_ACCOUNTS,
    ],
    data: data.finish(),
  };
}

/**
 * `update_settings`: safer settings apply at once, riskier ones wait
 * {@link SETTINGS_DELAY_SECONDS}. Sending the settings in force cancels a pending change.
 */
export function updateSettingsInstruction(input: {
  readonly owner: Address;
  readonly account: Address;
  readonly settings: Settings;
}): Instruction {
  const data = new ByteWriter(1 + SETTINGS_SIZE).u8(INSTRUCTION_TAG.updateSettings, "tag");
  writeSettings(data, input.settings);
  return {
    programAddress: BALLAST_PROGRAM_ADDRESS,
    accounts: [
      { address: input.owner, role: AccountRole.READONLY_SIGNER },
      { address: input.account, role: AccountRole.WRITABLE },
      ...EVENT_ACCOUNTS,
    ],
    data: data.finish(),
  };
}

/** `apply_settings`, permissionless: put pending settings in force once their delay passed. */
export function applySettingsInstruction(input: { readonly account: Address }): Instruction {
  return {
    programAddress: BALLAST_PROGRAM_ADDRESS,
    accounts: [{ address: input.account, role: AccountRole.WRITABLE }, ...EVENT_ACCOUNTS],
    data: new Uint8Array([INSTRUCTION_TAG.applySettings]),
  };
}
