/**
 * An account's history (`docs/ux/information-architecture.md`, «История операций»), read
 * from the chain; the example's is made up and reads nothing. `@ballast/ui` tells its
 * events in words.
 */
import {
  type HistoryTransaction,
  INSTRUCTION_TAG,
  JLP_MINT,
  type KnownEvent,
  readHistory,
  USDC_MINT,
} from "@ballast/sdk";
import { portfolio } from "@ballast/sdk/risk";
import type { Address, Signature } from "@solana/kit";
import { useCallback, useEffect, useState } from "react";
import { accountReading, exampleAccount } from "./account.js";
import { EXAMPLE, rpc } from "./rpc.js";

export type HistoryState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | {
      readonly status: "done";
      readonly transactions: readonly HistoryTransaction[];
      /** A market's size unit by Phoenix's symbol, where known (see {@link told}). */
      readonly lots: (symbol: string) => number | undefined;
      /** Whether older transactions may be left to read. */
      readonly more: boolean;
      /** Reading older ones now. */
      readonly reading: boolean;
      /** The last read of older ones failed: the button asks again. */
      readonly olderFailed?: boolean;
    };

/**
 * The account's history, newest first, and a way to read further back. A component keyed
 * by the attempt reads it again.
 */
export function useHistory(account: Address | typeof EXAMPLE): [HistoryState, () => void] {
  const [state, setState] = useState<HistoryState>({ status: "loading" });
  const [older, setOlder] = useState<Signature | null>(null);
  useEffect(() => {
    let current = true;
    setState({ status: "loading" });
    const page =
      account === EXAMPLE
        ? Promise.resolve({ transactions: exampleHistory(Date.now()), older: null, latest: null })
        : readHistory(rpc, account);
    // Without Phoenix's markets the orders are told without their sizes.
    const markets =
      account === EXAMPLE
        ? null
        : accountReading(account).then(
            (reading) => reading?.positions.markets ?? null,
            (error: unknown) => {
              console.error("reading Phoenix's markets failed", error);
              return null;
            },
          );
    Promise.all([page, markets]).then(
      ([read, known]) => {
        if (current) {
          setOlder(read.older);
          setState({
            status: "done",
            transactions: read.transactions,
            lots:
              account === EXAMPLE
                ? () => EXAMPLE_LOTS
                : (symbol) => known?.get(symbol)?.baseLotsDecimals,
            more: read.older !== null,
            reading: false,
          });
        }
      },
      (error: unknown) => {
        console.error("reading the history failed", error);
        if (current) {
          setState({ status: "error" });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [account]);
  const more = useCallback(() => {
    if (account === EXAMPLE || older === null || state.status !== "done" || state.reading) {
      return;
    }
    setState({ ...state, reading: true, olderFailed: false });
    readHistory(rpc, account, { before: older }).then(
      (read) => {
        setOlder(read.older);
        setState({
          ...state,
          transactions: [...state.transactions, ...read.transactions],
          more: read.older !== null,
          reading: false,
        });
      },
      (error: unknown) => {
        console.error("reading older history failed", error);
        // What is read stays on the screen; the button asks again.
        setState({ ...state, reading: false, olderFailed: true });
      },
    );
  }, [account, older, state]);
  return [state, more];
}

/** The address the example's bot sends the autopilot's remedies from. */
export const EXAMPLE_BOT = "CrossfeedBot1111111111111111111111111111111" as Address;

/** The size unit the example's orders are in: a base lot is a ten-thousandth of a token. */
const EXAMPLE_LOTS = 4;

/**
 * The example account's history: the strategy opened two days ago as the overview shows it,
 * and since then the autopilot topped the margin up twice while prices rose and returned
 * the excess when they fell back. The autopilot's amounts are made up to fit its settings.
 */
export function exampleHistory(now: number): HistoryTransaction[] {
  const { model, jlp, prices } = exampleAccount();
  const opened = portfolio(model, jlp, prices);
  const account = EXAMPLE as Address;
  let seq = 0n;
  const at = (minutesAgo: number, events: readonly object[]): HistoryTransaction => {
    const time = BigInt(Math.floor(now / 1_000) - minutesAgo * 60);
    return {
      signature: `example-${minutesAgo}` as Signature,
      slot: 0n,
      time,
      events: events.map((event) => {
        seq += 1n;
        return { version: 1, account, seq, slot: 0n, unixTimestamp: time, ...event };
      }) as unknown as KnownEvent[],
    };
  };
  const funds = (operation: string, mint: Address, amount: bigint) => ({
    name: "FundsMoved",
    operation,
    mint,
    amount,
    queued: false,
  });
  // Phoenix's asset ids are SOL 0, BTC 1, ETH 2; the orders go in the order the overview
  // lists the positions.
  const lot = 10n ** BigInt(9 - EXAMPLE_LOTS);
  const nearest = (amount: bigint) =>
    amount < 0n ? -((-amount + lot / 2n) / lot) : (amount + lot / 2n) / lot;
  const shorts = (["sol", "eth", "btc"] as const).map((asset) => ({
    name: "OrderSent",
    action: "placed",
    assetId: { sol: 0, btc: 1, eth: 2 }[asset],
    side: "sell",
    // The model counts billionths of a token, rounded to a lot as the overview rounds it.
    baseLots: nearest(-model.positions[asset].size),
  }));
  /** The margin level `level` (in hundredths of the maintenance margin) with `debt` more owed. */
  const seen = (level: bigint, debt: bigint) => ({
    lending: { ...opened.lending, debt: opened.lending.debt + debt },
    trading: { ...opened.trading, equity: (opened.trading.maintenance * level) / 100n },
  });
  const moved = (from: bigint, to: bigint) =>
    (opened.trading.maintenance * (to > from ? to - from : from - to)) / 100n;
  const remedy = (
    tag: number,
    from: bigint,
    to: bigint,
    owedBefore: bigint,
    amount = moved(from, to),
  ) => {
    return {
      name: "Protected",
      remedy: tag,
      caller: EXAMPLE_BOT,
      amount,
      fractionBps: 0,
      queued: false,
      before: seen(from, owedBefore),
      after: seen(to, to > from ? owedBefore + amount : owedBefore - amount),
    };
  };
  const first = moved(590n, 900n);
  const second = moved(595n, 900n);
  // The owner's own JLP goes in first; the rest is JLP the loan bought, added once borrowed.
  const ownJlp = model.jlp / 1_000n / 2n;
  const boughtJlp = model.jlp / 1_000n - ownJlp;
  // Oldest first here, as the events' numbers go; the screen wants the newest first.
  return [
    at(2_880, [
      { name: "SettingsChanged", change: "created", effectiveAt: 0n },
      { name: "VenueOpened", venue: "kamino", reopened: false },
      { name: "VenueOpened", venue: "phoenix", reopened: false },
    ]),
    at(2_876, [funds("depositCollateral", JLP_MINT, ownJlp)]),
    at(2_874, [
      funds("borrow", USDC_MINT, model.debt),
      funds("depositMargin", USDC_MINT, model.margin),
    ]),
    at(2_873, [funds("depositCollateral", JLP_MINT, boughtJlp)]),
    at(2_872, shorts),
    at(1_900, [remedy(INSTRUCTION_TAG.topUpTrading, 590n, 900n, 0n)]),
    at(1_500, [remedy(INSTRUCTION_TAG.topUpTrading, 595n, 900n, first)]),
    // All that the two top-ups borrowed goes back: the debt is the overview's again.
    at(400, [remedy(0x43, 1_515n, 900n, first + second, first + second)]),
  ].reverse();
}
