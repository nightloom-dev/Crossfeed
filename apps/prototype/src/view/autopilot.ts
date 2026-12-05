/**
 * The autopilot's actions in words: what it did, why, what it changed and what it cost
 * (`autopilot.action.*`), what it is doing now (`autopilot.acting.*`), what it suggests
 * in the warn-only mode (`autopilot.warn.*`), its history by day, and the one line that
 * sums up a large move (`crash.*`).
 */
import { actingLine, actionWords, resultLine, whyLine } from "@ballast/ui";
import type { I18n } from "../app/i18n.js";
import { MINUTE } from "../app/session.js";
import type { ActionRecord, Headline, HistoryEntry, Mode, Settings } from "../model/data.js";

export { actingLine, resultLine, suggestionLine, whyLine } from "@ballast/ui";

type Executed = ActionRecord["action"];
type Kind = Executed["kind"];

/** What the autopilot did: "Borrowed $1,234 on Kamino and added it to Phoenix". */
export function doneTitle(action: Executed, i18n: I18n): string {
  return actionWords(`autopilot.action.${action.kind}.title`, action, i18n);
}

/** What the autopilot did during a large move: "The autopilot repaid $1,200 of Kamino debt…". */
export function crashDone(action: Executed, i18n: I18n): string {
  return actionWords(`crash.done.${action.kind}`, action, i18n);
}

/** What the action cost: the network fee, and slippage when positions or collateral were sold. */
export function costLines(record: ActionRecord, i18n: I18n): readonly string[] {
  const lines = [
    i18n.t("autopilot.action.cost.network", { amount: i18n.usd(record.cost.network) }),
  ];
  if (record.cost.slippage > 0n) {
    lines.push(
      i18n.t("autopilot.action.cost.slippage", {
        amount: i18n.usd(record.cost.slippage, { rounding: "awayFromZero" }),
      }),
    );
  }
  return lines;
}

/** One action in the history, in words. */
export interface HistoryItem {
  readonly id: string;
  readonly kind: Kind;
  readonly title: string;
  readonly time: string;
  readonly why: string;
  readonly result: string;
  readonly costs: readonly string[];
  readonly by: string;
  readonly signature: string;
}

/** One day of the history: its heading, the tally of checks and actions, and the actions. */
export interface HistoryDay {
  readonly key: string;
  readonly heading: string;
  readonly tally: string;
  readonly items: readonly HistoryItem[];
}

/** The local calendar day of `time`, as `YYYY-M-D`, and when it starts. */
function dayOf(time: number): { key: string; start: number } {
  const date = new Date(time);
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return { key: `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`, start };
}

/**
 * The history by day, newest first, from the day the account opened to `now`. The bot
 * checks the account every minute, so a day's checks are the minutes the account
 * existed in it; a day without actions says that no action was needed.
 *
 * `start` is when the scenario started (the data's times count back from it), `now`
 * the prototype's clock, both in milliseconds.
 */
export function historyDays(
  history: readonly HistoryEntry[],
  settings: Settings,
  age: number,
  start: number,
  now: number,
  i18n: I18n,
): readonly HistoryDay[] {
  const opened = start - age * MINUTE;
  const days: HistoryDay[] = [];
  let cursor = dayOf(now).start;
  while (cursor + 24 * 60 * MINUTE > opened) {
    const { key } = dayOf(cursor);
    // The next midnight, found by date rather than by adding 24 hours across a clock change.
    const next = new Date(cursor);
    next.setDate(next.getDate() + 1);
    const end = Math.min(next.getTime(), now);
    const from = Math.max(cursor, opened);
    const checks = Math.max(0, Math.floor((end - from) / MINUTE));
    const items = history
      .filter((entry) => dayOf(start - entry.minutesAgo * MINUTE).key === key)
      .map((entry) => historyItem(entry, settings, start, i18n));
    days.push({
      key,
      heading: i18n.day(new Date(cursor), new Date(now)),
      tally:
        items.length === 0
          ? i18n.t("autopilot.history.checks", { count: checks })
          : i18n.t("autopilot.history.tally", { checks, actions: items.length }),
      items,
    });
    const previous = new Date(cursor);
    previous.setDate(previous.getDate() - 1);
    cursor = previous.getTime();
  }
  return days;
}

function historyItem(
  entry: HistoryEntry,
  settings: Settings,
  start: number,
  i18n: I18n,
): HistoryItem {
  return {
    id: entry.id,
    kind: entry.action.kind,
    title: doneTitle(entry.action, i18n),
    time: i18n.time(new Date(start - entry.minutesAgo * MINUTE)),
    why: whyLine(entry, settings, i18n),
    result: resultLine(entry.result, i18n),
    costs: costLines(entry, i18n),
    by: i18n.t(
      entry.by === "ballast" ? "autopilot.history.by.ballast" : "autopilot.history.by.other",
    ),
    signature: entry.signature,
  };
}

/**
 * The line that sums up a large move (docs/ux/flows.md, 10): how far crypto moved and how
 * fast, what the autopilot did meanwhile and is doing now, and what the owner has to do,
 * if anything: `ownerAction`, such as the warn-only suggestion. `null` in a quiet market.
 */
export function crashLine(
  headline: Headline | null,
  history: readonly HistoryEntry[],
  acting: readonly ActionRecord[],
  ownerAction: string | null,
  i18n: I18n,
): string | null {
  if (headline === null) {
    return null;
  }
  const sentences = [
    i18n.t("crash.move", {
      direction: headline.move < 0 ? "down" : "up",
      move: i18n.bps(Math.abs(headline.move)),
      period: i18n.period(headline.minutes * MINUTE),
    }),
  ];
  // The actions during the move, one sentence per kind, amounts summed.
  const totals = new Map<Kind, Executed>();
  for (const entry of history.filter((item) => item.minutesAgo <= headline.minutes)) {
    const action = entry.action;
    const seen = totals.get(action.kind);
    totals.set(action.kind, seen === undefined ? action : combine(seen, action));
  }
  for (const action of totals.values()) {
    sentences.push(crashDone(action, i18n));
  }
  for (const record of acting) {
    sentences.push(actingLine(record.action, i18n));
  }
  sentences.push(
    ownerAction === null
      ? i18n.t("crash.noActionNeeded")
      : i18n.t("crash.actionNeeded", {
          action: midSentence(ownerAction, i18n),
        }),
  );
  return sentences.join(" ");
}

/** Two actions of one kind as one: amounts add up, closed shares compound. */
function combine(a: Executed, b: Executed): Executed {
  if (a.kind === "reduceTrading" && b.kind === "reduceTrading") {
    const kept = (10_000 - a.fraction) * (10_000 - b.fraction);
    return { kind: "reduceTrading", fraction: 10_000 - Math.round(kept / 10_000) };
  }
  if (a.kind === "reduceLending" && b.kind === "reduceLending") {
    return { kind: "reduceLending", collateral: a.collateral + b.collateral };
  }
  if ("amount" in a && "amount" in b && a.kind === b.kind) {
    return { ...a, amount: a.amount + b.amount };
  }
  throw new Error(`can't combine ${a.kind} with ${b.kind}`);
}

/** A change of the autopilot's mode: "Mode “Protect” → “Off”". */
export function modeChangeLine(from: Mode, to: Mode, i18n: I18n): string {
  return i18n.t("autopilot.change.mode", {
    from: i18n.t(`autopilot.mode.${from}`),
    to: i18n.t(`autopilot.mode.${to}`),
  });
}

/** A phrase that starts with a capital, put inside a sentence: its first letter in lower case. */
export function midSentence(text: string, i18n: I18n): string {
  return text.charAt(0).toLocaleLowerCase(i18n.locale) + text.slice(1);
}
