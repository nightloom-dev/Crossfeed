/**
 * Builders of the venue and token instructions (`docs/reference/instructions.md`): the
 * owner's (ADR 0008) and the autopilot's remedies, which anyone sends (ADR 0009).
 * `test/vectors.test.ts` builds every case of the program's vectors with them, byte for byte.
 */
import { type AccountMeta, AccountRole, type Address, type Instruction } from "@solana/kit";
import { BALLAST_PROGRAM_ADDRESS, ByteWriter, EVENT_AUTHORITY_ADDRESS } from "./core.js";
import { INSTRUCTION_TAG } from "./instructions.js";
import {
  type KaminoAccounts,
  kaminoCollateralGroup,
  kaminoDebtGroup,
  kaminoOpenGroup,
  kaminoProgramsGroup,
  kaminoRefreshGroup,
  TOKEN_PROGRAM_ADDRESS,
} from "./venues/kamino.js";
import {
  PHOENIX_WITHDRAW_QUEUE,
  type PhoenixAccounts,
  phoenixDecisionGroup,
  phoenixDepositGroup,
  phoenixEmberGroup,
  phoenixMarketGroup,
  phoenixTradingGroup,
  phoenixViewsGroup,
  phoenixWithdrawGroup,
  USDC_MINT,
} from "./venues/phoenix.js";

/** "All", where an instruction takes it: repay, withdraw collateral, withdraw tokens. */
export const ALL = 0xffff_ffff_ffff_ffffn;

/** Who signs and which Ballast account. The owner is writable where it pays or gets rent. */
interface Owner {
  readonly owner: Address;
  readonly account: Address;
}

function instruction(
  tag: number,
  who: Owner & { readonly ownerWritable?: boolean },
  venue: readonly AccountMeta[],
  args: (writer: ByteWriter) => void = () => {},
  argsLength = 0,
): Instruction {
  const data = new ByteWriter(1 + argsLength).u8(tag, "tag");
  args(data);
  return {
    programAddress: BALLAST_PROGRAM_ADDRESS,
    accounts: [
      {
        address: who.owner,
        role: who.ownerWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER,
      },
      { address: who.account, role: AccountRole.WRITABLE },
      ...venue,
      { address: EVENT_AUTHORITY_ADDRESS, role: AccountRole.READONLY },
      { address: BALLAST_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    ],
    data: data.finish(),
  };
}

/**
 * `accounts`, each once at its first place, writable if any group writes it: the program's
 * `merge`. Phoenix's groups share accounts (Eternal's and the exchange's, the trader
 * account, the wrapped USDC account, SPL Token), and an instruction lists each once (ADR
 * 0008).
 *
 * `before` goes first, as it stands: Kamino's groups, where one address may stand in several
 * places (the klend program for an account a reserve lacks, one oracle for both reserves).
 * An account of `accounts` that is in `before` already is not listed again.
 */
function once(
  accounts: readonly AccountMeta[],
  before: readonly AccountMeta[] = [],
): AccountMeta[] {
  const list = [...before];
  const places = new Map(before.map((meta, at) => [meta.address, at]));
  for (const meta of accounts) {
    const at = places.get(meta.address);
    const first = at === undefined ? undefined : list[at];
    if (at === undefined || first === undefined) {
      places.set(meta.address, list.length);
      list.push(meta);
    } else if (first.role === AccountRole.READONLY && meta.role !== first.role) {
      list[at] = meta;
    }
  }
  return list;
}

const amount = (value: bigint, field: string) => (w: ByteWriter) => {
  w.u64(value, field);
};

/** `open_kamino`: create the obligation and its farm accounts, and pin Kamino. The owner pays. */
export function openKaminoInstruction(input: Owner & { readonly kamino: KaminoAccounts }) {
  return instruction(INSTRUCTION_TAG.openKamino, { ...input, ownerWritable: true }, [
    ...kaminoProgramsGroup(),
    ...kaminoOpenGroup(input.kamino),
  ]);
}

/** A Phoenix market to pin: its order book and splines. */
export interface PhoenixMarketAccounts {
  readonly orderbook: Address;
  readonly splines: Address;
}

/**
 * `open_phoenix`: pin the trader account Phoenix registered and activated for the Ballast
 * account, and 1 to 3 markets. Unused market slots are this program's address.
 */
export function openPhoenixInstruction(
  input: Owner & {
    readonly traderAccount: Address;
    readonly markets: readonly PhoenixMarketAccounts[];
  },
) {
  if (input.markets.length < 1 || input.markets.length > 3) {
    throw new RangeError(`open_phoenix pins 1 to 3 markets, got ${input.markets.length}`);
  }
  const ro = (address: Address): AccountMeta => ({ address, role: AccountRole.READONLY });
  const markets = [0, 1, 2].flatMap((i) => {
    const market = input.markets[i];
    return market === undefined
      ? [ro(BALLAST_PROGRAM_ADDRESS), ro(BALLAST_PROGRAM_ADDRESS)]
      : [ro(market.orderbook), ro(market.splines)];
  });
  return instruction(INSTRUCTION_TAG.openPhoenix, input, [ro(input.traderAccount), ...markets]);
}

function kamino(group: (k: KaminoAccounts) => AccountMeta[], k: KaminoAccounts): AccountMeta[] {
  return [...kaminoProgramsGroup(), ...kaminoRefreshGroup(k), ...group(k)];
}

/** `deposit_collateral`: `amount` of the collateral token (JLP) from the account into Kamino. */
export function depositCollateralInstruction(
  input: Owner & { readonly kamino: KaminoAccounts; readonly amount: bigint },
) {
  return instruction(
    INSTRUCTION_TAG.depositCollateral,
    input,
    kamino(kaminoCollateralGroup, input.kamino),
    amount(input.amount, "amount"),
    8,
  );
}

/**
 * `withdraw_collateral`: `collateralAmount` in the reserve's collateral units, or {@link ALL}.
 * Checked after: the lending envelope.
 */
export function withdrawCollateralInstruction(
  input: Owner & { readonly kamino: KaminoAccounts; readonly collateralAmount: bigint },
) {
  return instruction(
    INSTRUCTION_TAG.withdrawCollateral,
    input,
    kamino(kaminoCollateralGroup, input.kamino),
    amount(input.collateralAmount, "collateralAmount"),
    8,
  );
}

/** `borrow`: `amount` of USDC into the account's token account. Checked after: the lending envelope. */
export function borrowInstruction(
  input: Owner & { readonly kamino: KaminoAccounts; readonly amount: bigint },
) {
  return instruction(
    INSTRUCTION_TAG.borrow,
    input,
    kamino(kaminoDebtGroup, input.kamino),
    amount(input.amount, "amount"),
    8,
  );
}

/** `repay`: `amount` of USDC from the account, or {@link ALL}. */
export function repayInstruction(
  input: Owner & { readonly kamino: KaminoAccounts; readonly amount: bigint },
) {
  return instruction(
    INSTRUCTION_TAG.repay,
    input,
    kamino(kaminoDebtGroup, input.kamino),
    amount(input.amount, "amount"),
    8,
  );
}

/** `deposit_margin`: `amount` of the account's USDC, wrapped, into the trader account. */
export function depositMarginInstruction(
  input: Owner & { readonly phoenix: PhoenixAccounts; readonly amount: bigint },
) {
  return instruction(
    INSTRUCTION_TAG.depositMargin,
    input,
    once([...phoenixEmberGroup(input.phoenix), ...phoenixDepositGroup(input.phoenix)]),
    amount(input.amount, "amount"),
    8,
  );
}

/**
 * `withdraw_margin`: `amount` of USDC out of the trader account, paid at once and unwrapped,
 * or queued for the crank. Checked after: the trading envelope.
 */
export function withdrawMarginInstruction(
  input: Owner & { readonly phoenix: PhoenixAccounts; readonly amount: bigint },
) {
  return instruction(
    INSTRUCTION_TAG.withdrawMargin,
    input,
    once([
      ...phoenixWithdrawGroup(input.phoenix),
      ...phoenixEmberGroup(input.phoenix),
      ...phoenixViewsGroup(input.phoenix),
    ]),
    amount(input.amount, "amount"),
    8,
  );
}

/** `claim_margin`: unwrap what the account holds of Phoenix's collateral token, after a queued withdrawal is paid. */
export function claimMarginInstruction(input: Owner & { readonly phoenix: PhoenixAccounts }) {
  return instruction(INSTRUCTION_TAG.claimMargin, input, phoenixEmberGroup(input.phoenix));
}

/** An immediate-or-cancel order: side, size in base lots, and the worst price in ticks. */
export interface OrderArgs {
  readonly side: "buy" | "sell";
  readonly baseLots: bigint;
  readonly priceLimit: bigint;
}

const order = (o: OrderArgs) => (w: ByteWriter) => {
  w.u8(o.side === "buy" ? 0 : 1, "side")
    .u64(o.baseLots, "baseLots")
    .u64(o.priceLimit, "priceLimit");
};

/** `place_order`: an immediate-or-cancel order on `market`. Checked after: the trading envelope. */
export function placeOrderInstruction(
  input: Owner & {
    readonly phoenix: PhoenixAccounts;
    readonly market: PhoenixMarketAccounts;
    readonly order: OrderArgs;
  },
) {
  return instruction(
    INSTRUCTION_TAG.placeOrder,
    input,
    once([...phoenixMarketGroup(input.phoenix, input.market), ...phoenixViewsGroup(input.phoenix)]),
    order(input.order),
    17,
  );
}

/** `reduce_position`: a reduce-only immediate-or-cancel order; Phoenix refuses it if it would add. */
export function reducePositionInstruction(
  input: Owner & {
    readonly phoenix: PhoenixAccounts;
    readonly market: PhoenixMarketAccounts;
    readonly order: OrderArgs;
  },
) {
  return instruction(
    INSTRUCTION_TAG.reducePosition,
    input,
    phoenixMarketGroup(input.phoenix, input.market),
    order(input.order),
    17,
  );
}

/** `cancel_orders`: cancel the account's orders on `market`. */
export function cancelOrdersInstruction(
  input: Owner & { readonly phoenix: PhoenixAccounts; readonly market: PhoenixMarketAccounts },
) {
  return instruction(
    INSTRUCTION_TAG.cancelOrders,
    input,
    phoenixMarketGroup(input.phoenix, input.market),
  );
}

/** `withdraw_tokens`: `amount` (or {@link ALL}) from the account's token account to the owner's. */
export function withdrawTokensInstruction(
  input: Owner & {
    readonly source: Address;
    readonly destination: Address;
    readonly amount: bigint;
  },
) {
  return instruction(
    INSTRUCTION_TAG.withdrawTokens,
    input,
    [
      { address: input.source, role: AccountRole.WRITABLE },
      { address: input.destination, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    ],
    amount(input.amount, "amount"),
    8,
  );
}

/** `close_token_account`: close an empty token account of the account; the rent goes to the owner. */
export function closeTokenAccountInstruction(input: Owner & { readonly tokenAccount: Address }) {
  return instruction(INSTRUCTION_TAG.closeTokenAccount, { ...input, ownerWritable: true }, [
    { address: input.tokenAccount, role: AccountRole.WRITABLE },
    { address: TOKEN_PROGRAM_ADDRESS, role: AccountRole.READONLY },
  ]);
}

/** `withdraw_lamports`: the account's lamports above its rent, to the owner. */
export function withdrawLamportsInstruction(input: Owner) {
  return instruction(INSTRUCTION_TAG.withdrawLamports, { ...input, ownerWritable: true }, []);
}

/** What an instruction of the autopilot takes: anyone sends it, for an account with both venues. */
export interface Remedy {
  /** Whoever sends the instruction and pays its fee. */
  readonly caller: Address;
  readonly account: Address;
  readonly kamino: KaminoAccounts;
  readonly phoenix: PhoenixAccounts;
}

/**
 * An instruction of the autopilot (ADR 0009): Kamino's debt accounts as they stand, then
 * Phoenix's, each once. The two venues share the account's USDC, so the debt is USDC and
 * its token account is the one Phoenix pays from and into.
 */
function remedy(tag: number, input: Remedy, phoenix: readonly AccountMeta[]) {
  if (
    input.kamino.debt.tokenAccount !== input.phoenix.usdcTokenAccount ||
    input.kamino.debt.reserve.liquidityMint !== USDC_MINT
  ) {
    throw new RangeError(
      "the autopilot moves USDC between the venues through the account's one token account of it",
    );
  }
  return instruction(
    tag,
    { owner: input.caller, account: input.account },
    once(phoenix, kamino(kaminoDebtGroup, input.kamino)),
  );
}

/**
 * `top_up_trading`, a remedy of the autopilot (ADR 0009): borrow USDC on Kamino and deposit
 * it as margin on Phoenix. Anyone sends it, and the program refuses unless its own rule
 * says to top up; it takes the amount from the rule, so there are no arguments.
 *
 * A remedy names more accounts than a transaction holds by address: send it with a lookup
 * table (`TransactionPlan.lookupTables`), and alone, since the program's guard refuses
 * other instructions beside a remedy.
 */
export function topUpTradingInstruction(input: Remedy) {
  return remedy(INSTRUCTION_TAG.topUpTrading, input, [
    ...phoenixDecisionGroup(input.phoenix),
    ...phoenixEmberGroup(input.phoenix),
    ...phoenixDepositGroup(input.phoenix),
  ]);
}

/** What a repayment takes of Phoenix: the decision's views, the withdrawal, the unwrapping. */
const repayment = (phoenix: PhoenixAccounts) => [
  ...phoenixDecisionGroup(phoenix),
  ...phoenixWithdrawGroup(phoenix),
  ...phoenixEmberGroup(phoenix),
];

/**
 * `repay_lending`, a remedy of the autopilot: withdraw free margin from Phoenix and repay
 * Kamino's debt with it, when the rule says the lending venue is above its trigger. If
 * Phoenix queues the withdrawal, {@link finishWithdrawalInstruction} repays once it is paid.
 */
export function repayLendingInstruction(input: Remedy) {
  return remedy(INSTRUCTION_TAG.repayLending, input, repayment(input.phoenix));
}

/**
 * `return_excess`, a remedy of the autopilot: withdraw the margin Phoenix holds above its
 * band's maximum and repay Kamino's debt with it, when the rule says so.
 */
export function returnExcessInstruction(input: Remedy) {
  return remedy(INSTRUCTION_TAG.returnExcess, input, repayment(input.phoenix));
}

/**
 * `reduce_trading`, the autopilot's last remedy (ADR 0009): close the share of every
 * position its rule gives, with reduce-only orders. `markets` are all the markets the venue
 * pinned, in its configuration's order, so that a caller cannot choose which hedge to cut.
 * It moves no USDC: of Kamino it takes only what the decision reads.
 */
export function reduceTradingInstruction(
  input: Remedy & { readonly markets: readonly PhoenixMarketAccounts[] },
) {
  if (input.markets.length < 1 || input.markets.length > 3) {
    throw new RangeError(
      `reduce_trading takes the 1 to 3 markets the venue pinned, got ${input.markets.length}`,
    );
  }
  // The program's address, read-only, in both places of a market the venue did not pin.
  const markets = [0, 1, 2].flatMap((i): AccountMeta[] => {
    const market = input.markets[i];
    return [market?.orderbook, market?.splines].map((address) =>
      address === undefined
        ? { address: BALLAST_PROGRAM_ADDRESS, role: AccountRole.READONLY }
        : { address, role: AccountRole.WRITABLE },
    );
  });
  return instruction(
    INSTRUCTION_TAG.reduceTrading,
    { owner: input.caller, account: input.account },
    [
      ...once(
        [...phoenixDecisionGroup(input.phoenix), ...phoenixTradingGroup(input.phoenix)],
        kamino(() => [], input.kamino),
      ),
      ...markets,
    ],
  );
}

/**
 * `finish_withdrawal`: after Phoenix paid a withdrawal of the autopilot's from its queue,
 * unwrap the payout and repay Kamino's debt with it. Anyone sends it. `payoutAccount` is
 * the account's token account of Phoenix's collateral token that holds the payout: its
 * associated one unless whoever ran Phoenix's crank chose another.
 */
export function finishWithdrawalInstruction(input: Remedy & { readonly payoutAccount?: Address }) {
  return remedy(INSTRUCTION_TAG.finishWithdrawal, input, [
    ...phoenixEmberGroup({
      ...input.phoenix,
      phoenixUsdcTokenAccount: input.payoutAccount ?? input.phoenix.phoenixUsdcTokenAccount,
    }),
    { address: PHOENIX_WITHDRAW_QUEUE, role: AccountRole.READONLY },
  ]);
}
