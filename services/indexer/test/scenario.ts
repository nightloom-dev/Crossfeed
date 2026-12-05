/**
 * Accounts' lives as transactions, for the tests that ingest them: an owner creates an
 * account, opens both venues, deposits, trades and changes settings, and the keeper protects
 * it three times, one of them a withdrawal Phoenix queues. What the indexer should derive
 * from it is in {@link STORY_EXPECTED}.
 */
import type { Address } from "@solana/kit";
import { accountOf, KEY, type TxSpec } from "./fake.js";
import { event } from "./vectors.js";

/** The keeper's key: it signs the remedies. */
export const KEEPER = KEY(200);
/** The JLP mint of the vector "JLP is deposited as collateral". */
export const JLP_MINT = "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4";
/** When the story starts, in Unix seconds. */
export const T0 = 1_765_000_000n;

/** A transaction and the slot it lands in. */
export interface Step {
  readonly spec: TxSpec;
  readonly slot: bigint;
}

interface Emit {
  /** The vector's case, or its start. */
  readonly vector: string;
  /** Seconds after {@link T0}. */
  readonly after?: bigint;
}

/** The transactions of `parts`, one per entry, each emitting its events with the next `seq`s. */
function steps(
  account: Address,
  firstSlot: bigint,
  parts: readonly {
    readonly signer: Address;
    readonly emits: readonly Emit[];
    readonly create?: number;
  }[],
): Step[] {
  let seq = 0n;
  return parts.map((part, i) => {
    const slot = firstSlot + BigInt(i) * 10n;
    const events = part.emits.map((emit) => {
      seq += 1n;
      return event(emit.vector, { account, seq, slot, time: T0 + (emit.after ?? BigInt(i)) });
    });
    return {
      slot,
      spec: {
        signer: part.signer,
        account,
        events,
        ...(part.create === undefined ? {} : { create: part.create }),
      },
    };
  });
}

/** The full story of `owner`'s account `index`: 14 transactions, 15 events. */
export async function story(
  owner: Address,
  index: number,
  firstSlot: bigint,
): Promise<{ account: Address; steps: Step[] }> {
  const account = await accountOf(owner, index);
  return {
    account,
    steps: steps(account, firstSlot, [
      { signer: owner, create: index, emits: [{ vector: "the account is created" }] },
      { signer: owner, emits: [{ vector: "Kamino is opened" }] },
      { signer: owner, emits: [{ vector: "Phoenix is opened" }] },
      { signer: owner, emits: [{ vector: "JLP is deposited as collateral" }] },
      { signer: owner, emits: [{ vector: "USDC is deposited as margin" }] },
      { signer: owner, emits: [{ vector: "a buy of SOL is placed" }] },
      // One episode, prevented: the equity before, 900 USDC, was at risk.
      { signer: KEEPER, emits: [{ vector: "top_up_trading borrowed", after: 100n }] },
      // A day later, another episode: it leaves the equity below maintenance, unresolved.
      { signer: KEEPER, emits: [{ vector: "reduce_trading closed half", after: 86_400n }] },
      // Two days later, a third, prevented: the collateral, 10,002 USDC, was at risk.
      { signer: KEEPER, emits: [{ vector: "repay_lending asked for 500", after: 172_800n }] },
      {
        signer: KEEPER,
        emits: [{ vector: "the payout of repay_lending's 25 USDC was not in", after: 172_900n }],
      },
      {
        signer: KEEPER,
        emits: [{ vector: "the payout of repay_lending's 25 USDC was found", after: 173_000n }],
      },
      {
        signer: owner,
        emits: [
          { vector: "safer settings apply at once", after: 200_000n },
          { vector: "a margin withdrawal is queued", after: 200_000n },
        ],
      },
      { signer: owner, emits: [{ vector: "riskier settings wait", after: 200_100n }] },
      { signer: owner, emits: [{ vector: "margin is withdrawn at once", after: 200_200n }] },
    ]),
  };
}

/** A short story: an account created, Kamino opened and collateral deposited. */
export async function shortStory(
  owner: Address,
  index: number,
  firstSlot: bigint,
): Promise<{ account: Address; steps: Step[] }> {
  const account = await accountOf(owner, index);
  return {
    account,
    steps: steps(account, firstSlot, [
      { signer: owner, create: index, emits: [{ vector: "the account is created" }] },
      { signer: owner, emits: [{ vector: "Kamino is opened" }] },
      { signer: owner, emits: [{ vector: "JLP is deposited as collateral" }] },
    ]),
  };
}

/** What {@link story} derives to, in part. */
export const STORY_EXPECTED = {
  events: 15,
  protections: 3,
  episodes: 3,
  preventedLiquidations: 2,
  unresolved: 1,
  /** 900 USDC of equity, then 10,002 USDC of collateral. */
  protectedValue: "10902000000",
  /** 1,100 + 0 + 500 USDC. */
  moved: "1600000000",
  margin: { deposited: "1000000", withdrawn: "1000000", queued: "1000000", counter: "0" },
  autopilot: { toppedUp: "1100000000", withdrawn: "25000000" },
} as const;
