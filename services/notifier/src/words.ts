/**
 * What the bot says. Every word comes from `@ballast/copy`, and an event is told with the
 * words the history screen uses for it (`@ballast/ui/view`). Messages are in Telegram's
 * HTML style: text from outside is escaped, and the only link goes to the configured site
 * (`docs/security/threat-model.md`, T-71).
 */
import { formatDateTime, shortAddress } from "@ballast/copy";
import type { KnownEvent } from "@ballast/sdk";
import {
  type CrashEvent,
  crashTest,
  type HealthLevel,
  OPENING,
  type Rule,
  type State,
} from "@ballast/sdk/risk";
import {
  actionTold,
  createI18n,
  type ExecutedAction,
  headroomWords,
  type I18n,
  type Told,
  told,
} from "@ballast/ui/view";

const LOCALE = "en";

/** The bot's words. Times are in UTC and say so: a chat's time zone is not known here. */
export const i18n: I18n = {
  ...createI18n(LOCALE),
  dateTime: (date) => `${formatDateTime(date, LOCALE, "UTC")} UTC`,
};

/** `text` as Telegram's HTML style shows it literally. */
export const literal = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * Whether followers are told of `event`: what the autopilot did, and a change of settings
 * that waits or took effect on its own. What the owner signed a moment ago is not news.
 */
export function notable(event: KnownEvent): boolean {
  switch (event.name) {
    case "Protected":
    case "WithdrawalFinished":
    case "WithdrawalUnpaid":
      return true;
    case "SettingsChanged":
      return event.change === "scheduled" || event.change === "appliedAfterDelay";
    default:
      return false;
  }
}

/** A message: what happened in bold, its details, and lines above and below it. */
function message(
  above: readonly string[],
  said: Pick<Told, "title" | "details">,
  below: readonly string[],
): string {
  return [
    ...above,
    ...(above.length > 0 ? [""] : []),
    `<b>${literal(said.title)}</b>`,
    ...said.details.map(literal),
    ...(below.length > 0 ? [""] : []),
    ...below,
  ].join("\n");
}

/** `event` for the account's followers. `site`: the site's address, to link the history. */
export function eventMessage(event: KnownEvent, site: string | null): string {
  const account = literal(
    i18n.t("notify.message.account.label", { account: shortAddress(event.account) }),
  );
  const history = literal(i18n.t("notify.message.history.label"));
  return message([], told(event, i18n), [
    account,
    ...(site === null
      ? []
      : [`<a href="${literal(site)}/account/${event.account}/history">${history}</a>`]),
  ]);
}

/** Whose account a message is about, and the way to its overview on `site`. */
function about(account: string, site: string | null): string[] {
  const overview = literal(i18n.t("notify.message.overview.label"));
  return [
    literal(i18n.t("notify.message.account.label", { account: shortAddress(account) })),
    ...(site === null ? [] : [`<a href="${literal(site)}/account/${account}">${overview}</a>`]),
  ];
}

/**
 * How `account` stands: its health in the site's words and its headroom, as the account's
 * header has them. `protecting`: the autopilot's mode in force is the one that acts.
 * `before`: the health followers were last told of, when the message is about its change.
 */
export function standingMessage(
  account: string,
  state: State,
  protecting: boolean,
  site: string | null,
  before?: HealthLevel,
): string {
  const view = protecting ? state.protect : state.notActing;
  const level = i18n.t(`health.${state.health}`);
  return message(
    [],
    {
      title: i18n.t("notify.message.health.label", { level }),
      details: [
        ...(before === undefined
          ? []
          : [
              i18n.t("notify.message.health.changed.body", {
                before: i18n.t(`health.${before}`),
                after: level,
              }),
            ]),
        i18n.t(`health.${state.health}.description`),
        headroomWords(view.risk.headroom, i18n).summary,
      ],
    },
    about(account, site),
  );
}

/**
 * The keeper is uncrossing Phoenix's books so that a reduction of `account`'s positions fits a
 * transaction (T-87; ADR 0012, "a crossed book"): its status says `sent` or `landed` with
 * `detail.what` `"uncross"`. Told once when that begins, not for every crank: the keeper sends
 * them round after round while the book stays crossed.
 */
export function uncrossMessage(account: string, site: string | null): string {
  return message(
    [],
    {
      title: i18n.t("notify.message.uncross.title"),
      details: [i18n.t("notify.message.uncross.body"), i18n.t("notify.message.uncross.note")],
    },
    about(account, site),
  );
}

/**
 * What the keeper's status says of `account` and the chain's events do not (`keeper.ts`): the
 * rule names an action no instruction runs, a remedy waits on a pending withdrawal, or a
 * venue refuses one.
 */
export function keeperMessage(
  notice: "uncross" | "noInstruction" | "waiting" | "broken",
  account: string,
  site: string | null,
): string {
  if (notice === "uncross") {
    return uncrossMessage(account, site);
  }
  return message(
    [],
    {
      title: i18n.t(`notify.message.${notice}.title`),
      details: [i18n.t(`notify.message.${notice}.body`)],
    },
    about(account, site),
  );
}

/** What the model's autopilot executed on the account it guards. */
function executed(event: CrashEvent): event is CrashEvent & {
  readonly event: { readonly kind: "acted"; readonly action: ExecutedAction };
} {
  return (
    event.account === "guarded" &&
    event.event.kind === "acted" &&
    event.event.action.kind !== "none" &&
    event.event.action.kind !== "noRemedy"
  );
}

/**
 * The example: the crash test's account on the prices of 5 and 6 February 2026, its
 * autopilot's actions as the messages its owner would have got. Every message says it is
 * an example.
 */
export function exampleMessages(rule: Rule): readonly string[] {
  const test = crashTest("feb2026", rule);
  const start = test.start ?? 0;
  const label = i18n.t("notify.bot.example.label");
  const actions = test.events.filter(executed);
  const liquidated = test.events.some(
    (one) => one.account === "guarded" && one.event.kind.endsWith("Liquidation"),
  );
  return [
    literal(i18n.t("notify.bot.example.intro.body", { capital: i18n.usd(OPENING.capital) })),
    ...actions.map(({ minute, event }) =>
      message(
        [literal(`${label} · ${i18n.dateTime(new Date((start + minute * 60) * 1_000))}`)],
        actionTold(event.action, event, i18n),
        [],
      ),
    ),
    // The closing line says nobody was liquidated: it is sent only when that is so.
    ...(liquidated
      ? []
      : [
          literal(
            i18n.t("notify.bot.example.outro.body", {
              count: actions.length,
              period: i18n.period((test.frames.length - 1) * 60_000),
            }),
          ),
        ]),
  ];
}
