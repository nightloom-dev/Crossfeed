/**
 * The program's events in words (`docs/ux/information-architecture.md`, «История операций»):
 * what the owner and the autopilot did. The history screen and the notifications tell an
 * event with the same words.
 */
import type { Action, Portfolio } from "@ballast/math";
import {
  INSTRUCTION_TAG,
  JLP_MINT,
  type KnownEvent,
  PHOENIX_USDC_MINT,
  SYSTEM_PROGRAM_ADDRESS,
  USDC_MINT,
} from "@ballast/sdk";
import { levelsOf } from "@ballast/sdk/risk";
import type { I18n } from "./i18n.js";

/** An address as the SDK reads it: this package does not depend on the Solana library. */
type Address = KnownEvent["account"];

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
      return `${i18n.token(amount, 6, { maxFractionDigits: 2 })} JLP`;
    case SYSTEM_PROGRAM_ADDRESS:
      return `${i18n.token(amount, 9)} SOL`;
    default:
      return null;
  }
}

/** The actions the autopilot executes: the rule's, without "nothing to do" and "can't help". */
export type ExecutedAction = Exclude<Action, { readonly kind: "none" | "noRemedy" }>;

/**
 * An action of the autopilot in words, with what it changed on both venues. `queued`: the
 * trading venue queued the withdrawal, and the debt is repaid once it pays.
 */
export function actionTold(
  action: ExecutedAction,
  seen: { readonly before: Portfolio; readonly after: Portfolio },
  i18n: I18n,
  queued = false,
): Told {
  const title =
    action.kind === "reduceTrading"
      ? i18n.t("autopilot.action.reduceTrading.title", { fraction: i18n.bps(action.fraction) })
      : i18n.t(`autopilot.action.${action.kind}.title`, {
          amount: i18n.usd(action.kind === "reduceLending" ? action.collateral : action.amount),
        });
  const before = levelsOf(seen.before);
  const after = levelsOf(seen.after);
  const level = before.marginLevel === null ? "—" : i18n.bps(before.marginLevel);
  const load = i18n.bps(before.debtLoad);
  // Why, from the levels the program saw: the thresholds then may not be today's settings.
  const why =
    action.kind === "topUpTrading" || action.kind === "returnExcess"
      ? i18n.t(`history.event.protected.why.${action.kind}`, { level })
      : action.kind === "reduceTrading"
        ? i18n.t("history.event.protected.why.reduceTrading", { level, load })
        : i18n.t(`history.event.protected.why.${action.kind}`, { load });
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
      why,
      ...change(i18n.t("preview.row.marginLevel"), before.marginLevel, after.marginLevel),
      ...change(i18n.t("preview.row.debtLoad"), before.debtLoad, after.debtLoad),
      ...(queued ? [i18n.t("history.event.protected.queued")] : []),
    ],
  };
}

/** The action a remedy's event tells of; `null` for a remedy a newer program added. */
function actionOf(event: KnownEvent & { readonly name: "Protected" }): ExecutedAction | null {
  switch (event.remedy) {
    case INSTRUCTION_TAG.topUpTrading:
      return { kind: "topUpTrading", amount: event.amount };
    case INSTRUCTION_TAG.repayLending:
      return { kind: "repayLending", amount: event.amount };
    case INSTRUCTION_TAG.returnExcess:
      return { kind: "returnExcess", amount: event.amount };
    case INSTRUCTION_TAG.reduceTrading:
      return { kind: "reduceTrading", fraction: event.fractionBps };
    default:
      return null;
  }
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
      // A sell placed is a short, as the rest of the app calls it; a buy closes one.
      if (event.action === "placed") {
        return owner(
          i18n.t(
            event.side === "buy" ? "history.event.order.bought" : "history.event.order.shorted",
            {
              size,
            },
          ),
        );
      }
      const side = i18n.t(event.side === "buy" ? "history.side.buy" : "history.side.sell");
      return owner(i18n.t(`history.event.order.${event.action}`, { side, size }));
    }
    case "Protected": {
      const action = actionOf(event);
      return action === null
        ? { by: "autopilot", title: i18n.t("history.event.other"), details: [] }
        : actionTold(action, event, i18n, event.queued);
    }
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
