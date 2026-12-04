/**
 * An account's history (`docs/ux/information-architecture.md`, «История операций»): what its
 * owner and the autopilot did, in words, from the events the program emitted. Read from the
 * chain; the example's is made up and reads nothing.
 */
import {
  fetchPhoenixMarkets,
  type HistoryTransaction,
  INSTRUCTION_TAG,
  JLP_MINT,
  type KnownEvent,
  PHOENIX_USDC_MINT,
  readHistory,
  SYSTEM_PROGRAM_ADDRESS,
  USDC_MINT,
} from "@ballast/sdk";
import { levelsOf, portfolio } from "@ballast/sdk/risk";
import type { I18n } from "@ballast/ui";
import type { Address, Signature } from "@solana/kit";
import { useCallback, useEffect, useState } from "react";
import { exampleAccount } from "./account.js";
import { EXAMPLE, rpc } from "./rpc.js";

/** An event in words. */
export interface Told {
  readonly by: "owner" | "autopilot";
  readonly title: string;
  readonly details: readonly string[];
}

/** Phoenix's assets by its number for them on mainnet (`docs/reference/accounts.md`). */
const ASSETS = ["SOL", "BTC", "ETH"];

/** What moved, in the token's own units; `null` for a token the app does not know. */
function moved(mint: Address, amount: bigint, i18n: I18n): string | null {
  switch (mint) {
    case USDC_MINT:
    case PHOENIX_USDC_MINT:
      return i18n.usd(amount);
    case JLP_MINT:
      return `${i18n.token(amount, 6)} JLP`;
    case SYSTEM_PROGRAM_ADDRESS:
      return `${i18n.token(amount, 9)} SOL`;
    default:
      return null;
  }
}

/** What the autopilot's remedy did and what it changed. */
function protection(event: KnownEvent & { readonly name: "Protected" }, i18n: I18n): Told {
  const amount = i18n.usd(event.amount);
  const title =
    event.remedy === INSTRUCTION_TAG.topUpTrading
      ? i18n.t("autopilot.action.topUpTrading.title", { amount })
      : event.remedy === 0x42
        ? i18n.t("autopilot.action.repayLending.title", { amount })
        : event.remedy === 0x43
          ? i18n.t("autopilot.action.returnExcess.title", { amount })
          : event.remedy === 0x44
            ? i18n.t("autopilot.action.reduceTrading.title", {
                fraction: i18n.bps(event.fractionBps),
              })
            : i18n.t("history.event.other");
  const before = levelsOf(event.before);
  const after = levelsOf(event.after);
  const change = (metric: string, was: number | null, now: number | null) =>
    was === null || now === null || was === now
      ? []
      : [
          i18n.t("autopilot.action.result.line", {
            metric,
            change: i18n.t("common.change", { before: i18n.bps(was), after: i18n.bps(now) }),
          }),
        ];
  return {
    by: "autopilot",
    title,
    details: [
      ...change(i18n.t("preview.row.marginLevel"), before.marginLevel, after.marginLevel),
      ...change(i18n.t("preview.row.debtLoad"), before.debtLoad, after.debtLoad),
      ...(event.queued ? [i18n.t("history.event.protected.queued")] : []),
    ],
  };
}

/**
 * `event` in words. `lots` gives a market's size unit, by Phoenix's symbol: a base lot is
 * `10^-lots` of a token; without it an order is told without its size.
 */
export function told(
  event: KnownEvent,
  i18n: I18n,
  lots: (symbol: string) => number | undefined = () => undefined,
): Told {
  const owner = (title: string, details: readonly string[] = []): Told => ({
    by: "owner",
    title,
    details,
  });
  switch (event.name) {
    case "SettingsChanged":
      switch (event.change) {
        case "created":
          return owner(i18n.t("history.event.created"));
        case "scheduled":
          return owner(
            i18n.t("history.event.settings.scheduled", {
              time: i18n.dateTime(new Date(Number(event.effectiveAt) * 1_000)),
            }),
          );
        case "appliedAfterDelay":
          return owner(i18n.t("history.event.settings.appliedAfterDelay"));
        default:
          return owner(i18n.t("history.event.settings.applied"));
      }
    case "VenueOpened":
      return owner(
        event.venue === "kamino"
          ? i18n.t("history.event.venue.kamino")
          : event.venue === "phoenix"
            ? i18n.t("history.event.venue.phoenix")
            : i18n.t("history.event.other"),
      );
    case "FundsMoved": {
      const amount = moved(event.mint, event.amount, i18n);
      const { operation } = event;
      if (typeof operation === "number") {
        return owner(i18n.t("history.event.other"));
      }
      if (amount === null) {
        return owner(i18n.t("history.event.withdrawTokens.other"));
      }
      if (operation === "withdrawMargin" && event.queued) {
        return owner(i18n.t("history.event.withdrawMargin.queued", { amount }));
      }
      return owner(
        i18n.t(`history.event.${operation === "withdrawLamports" ? "withdrawTokens" : operation}`, {
          amount,
        }),
      );
    }
    case "OrderSent": {
      const market = ASSETS[event.assetId] ?? `#${event.assetId}`;
      if (event.action === "cancelled" || typeof event.action === "number") {
        return owner(i18n.t("history.event.order.cancelled", { market }));
      }
      const decimals = lots(market);
      const size =
        decimals === undefined ? market : `${i18n.token(event.baseLots, decimals)} ${market}`;
      const side = i18n.t(event.side === "buy" ? "history.side.buy" : "history.side.sell");
      return owner(i18n.t(`history.event.order.${event.action}`, { side, size }));
    }
    case "Protected":
      return protection(event, i18n);
    case "WithdrawalFinished":
      return {
        by: "autopilot",
        title:
          event.unwrapped === 0n
            ? i18n.t("history.event.withdrawalFinished.missed", {
                amount: i18n.usd(event.requested),
              })
            : i18n.t("history.event.withdrawalFinished", {
                amount: i18n.usd(event.unwrapped),
                repaid: i18n.usd(event.repaid),
              }),
        details: [],
      };
    case "WithdrawalUnpaid":
      return {
        by: "autopilot",
        title: i18n.t("history.event.withdrawalUnpaid", { amount: i18n.usd(event.requested) }),
        details: [],
      };
  }
}

/** Who sent the autopilot's remedy, if the event is one. */
export function callerOf(event: KnownEvent): Address | null {
  return "caller" in event ? event.caller : null;
}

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
        ? Promise.resolve({ transactions: exampleHistory(Date.now()), older: null })
        : readHistory(rpc, account);
    // Without Phoenix's markets the orders are told without their sizes.
    const markets =
      account === EXAMPLE
        ? null
        : fetchPhoenixMarkets().catch((error: unknown) => {
            console.error("reading Phoenix's markets failed", error);
            return null;
          });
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
    setState({ ...state, reading: true });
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
        setState({ ...state, reading: false });
      },
    );
  }, [account, older, state]);
  return [state, more];
}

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
  const shorts = (["sol", "btc", "eth"] as const).map((asset, assetId) => ({
    name: "OrderSent",
    action: "placed",
    assetId,
    side: "sell",
    // The model counts billionths of a token.
    baseLots: -model.positions[asset].size / 10n ** BigInt(9 - EXAMPLE_LOTS),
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
      caller: "CrossfeedBot1111111111111111111111111111111" as Address,
      amount,
      fractionBps: 0,
      queued: false,
      before: seen(from, owedBefore),
      after: seen(to, to > from ? owedBefore + amount : owedBefore - amount),
    };
  };
  const first = moved(590n, 900n);
  const second = moved(595n, 900n);
  // Oldest first here, as the events' numbers go; the screen wants the newest first.
  return [
    at(2_880, [
      { name: "SettingsChanged", change: "created", effectiveAt: 0n },
      { name: "VenueOpened", venue: "kamino", reopened: false },
      { name: "VenueOpened", venue: "phoenix", reopened: false },
    ]),
    at(2_876, [funds("depositCollateral", JLP_MINT, model.jlp / 1_000n)]),
    at(2_874, [
      funds("borrow", USDC_MINT, model.debt),
      funds("depositMargin", USDC_MINT, model.margin),
    ]),
    at(2_872, shorts),
    at(1_900, [remedy(INSTRUCTION_TAG.topUpTrading, 590n, 900n, 0n)]),
    at(1_500, [remedy(INSTRUCTION_TAG.topUpTrading, 595n, 900n, first)]),
    // All that the two top-ups borrowed goes back: the debt is the overview's again.
    at(400, [remedy(0x43, 1_515n, 900n, first + second, first + second)]),
  ].reverse();
}
