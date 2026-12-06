/**
 * The autopilot's thresholds, changed by the owner (`docs/ux/information-architecture.md`,
 * «Автопилот»): the values in force as a form, what is wrong with a value in the rule's own
 * terms, then "before → after" and the signature. A change that weakens protection waits
 * for the program's delay, as a new mode does; the rule says which change that is.
 */
import type { MessageKey } from "@ballast/copy";
import type { DeleverageOrder, Settings, SettingsErrorCode } from "@ballast/math";
import { SETTINGS_DELAY_SECONDS, updateSettingsInstruction } from "@ballast/sdk";
import { HEDGED_JLP, KAMINO, SLIPPAGE_CEILING } from "@ballast/sdk/risk";
import {
  Button,
  Card,
  Choice,
  Preview,
  StatusLine,
  settingsChange,
  TxStatus,
  useI18n,
} from "@ballast/ui";
import type { Address } from "@solana/kit";
import { type ReactNode, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { useStaleReason } from "../account.js";
import { type Funds, stateFor } from "../funds.js";
import { useTransaction } from "../tx.js";
import { FEE_BOUND, Problem, SigningNote, TxLink } from "./fundsParts.js";
import { useFocusedHeading } from "./parts.js";

/** The autopilot's settings Hedged JLP opens with: the editor's defaults. */
const STRATEGY_DEFAULTS = HEDGED_JLP.settings;

/** The values the owner types: percents, and the threshold in dollars. */
const FIELDS = [
  "min",
  "target",
  "max",
  "debtTarget",
  "trigger",
  "borrowCap",
  "threshold",
  "slippage",
] as const;
type Field = (typeof FIELDS)[number];

/** What each field is called in a list of changes, where it stands without its group. */
const LABELS: Readonly<Record<Field, MessageKey>> = {
  min: "autopilot.change.min.label",
  target: "autopilot.change.target.label",
  max: "autopilot.change.max.label",
  debtTarget: "autopilot.change.debtTarget.label",
  trigger: "autopilot.change.trigger.label",
  borrowCap: "autopilot.settings.borrowCap.label",
  threshold: "autopilot.settings.returnThreshold.label",
  slippage: "autopilot.settings.slippage.label",
};

/**
 * What a new value of a threshold the autopilot acts on does to its behaviour, in a
 * sentence: whether it acts sooner or later. The other values tell it how far to go.
 */
const EFFECTS: Partial<Record<Field, (up: boolean) => MessageKey>> = {
  min: (up) => (up ? "autopilot.change.min.sooner.note" : "autopilot.change.min.later.note"),
  trigger: (up) =>
    up ? "autopilot.change.trigger.later.note" : "autopilot.change.trigger.sooner.note",
  borrowCap: (up) =>
    up ? "autopilot.change.borrowCap.more.note" : "autopilot.change.borrowCap.less.note",
};

/** A new value that lets the account go further before the autopilot acts: risk grows. */
const WORSE: Partial<Record<Field, (up: boolean) => boolean>> = {
  min: (up) => !up,
  trigger: (up) => up,
  borrowCap: (up) => up,
};

/** The fields a rule's refusal is about. */
const REFUSED: Readonly<Record<SettingsErrorCode, readonly Field[]>> = {
  tradingBand: ["min", "target", "max"],
  lendingBand: ["debtTarget", "trigger"],
  borrowCap: ["borrowCap"],
  slippage: ["slippage"],
  returnThreshold: ["threshold"],
};

const MICRO = 1_000_000n;

/** Basis points, or micro-dollars, as the owner types them: percents, or dollars. */
function typed(settings: Settings): Record<Field, string> {
  const percent = (bps: number) => String(bps / 100);
  const { trading, lending } = settings;
  return {
    min: percent(trading.min),
    target: percent(trading.target),
    max: percent(trading.max),
    debtTarget: percent(lending.target),
    trigger: percent(lending.trigger),
    borrowCap: percent(lending.borrowCapLtv),
    threshold: String(Number(settings.returnThreshold) / Number(MICRO)),
    slippage: percent(settings.maxSlippage),
  };
}

/**
 * A number with at most two decimal places, in hundredths; `null` for anything else. Groups
 * of thousands, as the field shows them ("1,500", "1 500"), are read through.
 */
function hundredths(text: string): number | null {
  const plain = text
    .trim()
    .replace(/[\s\u00a0\u202f]/gu, "")
    .replace(/,(?=\d{3}(?!\d))/gu, "");
  const match = /^(\d{1,7})(?:[.,](\d{1,2}))?$/u.exec(plain);
  return match === null ? null : Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

/** A value as the field shows it: grouped as every other number on the page; as typed if it isn't one. */
function grouped(text: string, locale: string): string {
  const value = hundredths(text);
  return value === null
    ? text
    : new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value / 100);
}

function shownAs(values: Readonly<Record<Field, string>>, locale: string): Record<Field, string> {
  return Object.fromEntries(
    FIELDS.map((field) => [field, grouped(values[field], locale)]),
  ) as Record<Field, string>;
}

/** The settings the form holds, or the fields that hold no number. */
function read(
  settings: Settings,
  text: Readonly<Record<Field, string>>,
  deleverageOrder: DeleverageOrder,
): { readonly next: Settings } | { readonly notNumbers: readonly Field[] } {
  const value = Object.fromEntries(
    FIELDS.map((field) => [field, hundredths(text[field])]),
  ) as Record<Field, number | null>;
  const notNumbers = FIELDS.filter((field) => value[field] === null);
  if (notNumbers.length > 0) {
    return { notNumbers };
  }
  const of = (field: Field) => value[field] as number;
  return {
    next: {
      ...settings,
      trading: { min: of("min"), target: of("target"), max: of("max") },
      lending: { target: of("debtTarget"), trigger: of("trigger"), borrowCapLtv: of("borrowCap") },
      // A cent is ten thousand micro-dollars.
      returnThreshold: BigInt(of("threshold")) * (MICRO / 100n),
      maxSlippage: of("slippage"),
      deleverageOrder,
    },
  };
}

export function SettingsEditor({
  funds,
  owner,
  again,
  cancel,
  outcomeIn = null,
}: {
  readonly funds: Funds;
  readonly owner: Address;
  readonly again: () => void;
  /** Back to the values in force, read only, with nothing changed. */
  readonly cancel?: () => void;
  /**
   * Where what the change does and the button to save it go: beside the form, in the screen's
   * side column, so they stay in sight while the values are typed. Under the form without one.
   */
  readonly outcomeIn?: HTMLElement | null;
}) {
  const i18n = useI18n();
  const { state, send } = useTransaction();
  const { settings } = funds;
  const account = funds.reading.address;
  const stale = useStaleReason(account, i18n);
  const [text, setText] = useState(() => shownAs(typed(settings), i18n.locale));
  const [order, setOrder] = useState(settings.deleverageOrder);
  // The defaults are the strategy's: what opening Hedged JLP set, and what a reset sets again.
  const defaults = typed(STRATEGY_DEFAULTS);
  const atDefaults =
    FIELDS.every((field) => hundredths(text[field]) === hundredths(defaults[field])) &&
    order === STRATEGY_DEFAULTS.deleverageOrder;
  const id = useId();
  const title = i18n.t("autopilot.settings.edit.title");
  // The form opens where the button that asked for it was: focus goes to its title.
  useEffect(() => {
    document.getElementById(`${id}-title`)?.focus();
  }, [id]);
  // Once signed, the result takes the form's place: focus goes to it.
  const doneId = useFocusedHeading(state.phase === "confirmed");

  // A weaker change, once signed, is itself the pending change: its result is said first.
  if (funds.reading.account.pending !== null && state.phase !== "confirmed") {
    return (
      <Card title={title} className="card-settings-edit" headingId={`${id}-title`}>
        <p>{i18n.t("autopilot.settings.edit.pending.note")}</p>
      </Card>
    );
  }

  const form = read(settings, text, order);
  const refusal = "next" in form ? funds.rule.validateSettings(form.next) : undefined;
  const next = "next" in form && refusal === undefined ? form.next : null;
  // Of the fields a refusal is about, those the owner changed and those they clash with: the
  // band's other values are only its context.
  const clash = "next" in form && refusal !== undefined ? clashOf(refusal, form.next) : null;
  const refused = refusal === undefined ? [] : (clash?.fields ?? REFUSED[refusal]);
  const changed = refused.filter(
    (field) => hundredths(text[field]) !== hundredths(typed(settings)[field]),
  );
  const wrong: readonly Field[] =
    "notNumbers" in form
      ? form.notNumbers
      : clash !== null || changed.length === 0
        ? refused
        : changed;
  const problem =
    "notNumbers" in form
      ? i18n.t(
          form.notNumbers.some((field) => text[field].trim() === "")
            ? "autopilot.settings.invalid.empty"
            : "autopilot.settings.invalid.number",
        )
      : refusal === undefined
        ? null
        : clash !== null
          ? clash.say(i18n)
          : refusal === "tradingBand"
            ? i18n.t(
                form.next.trading.min <= 10_000
                  ? "autopilot.settings.invalid.marginMin"
                  : "autopilot.settings.invalid.marginOrder",
              )
            : refusal === "lendingBand"
              ? i18n.t("autopilot.settings.invalid.debtOrder")
              : refusal === "borrowCap"
                ? i18n.t("autopilot.settings.invalid.borrowCap")
                : refusal === "slippage"
                  ? i18n.t("autopilot.settings.invalid.slippage", {
                      max: i18n.bps(SLIPPAGE_CEILING),
                    })
                  : i18n.t("autopilot.settings.invalid.threshold");

  const orderName = (value: DeleverageOrder) =>
    i18n.t(
      value === "tradingFirst"
        ? "autopilot.settings.order.hedgeFirst"
        : "autopilot.settings.order.collateralFirst",
    );
  const shown = (field: Field, of: Settings) =>
    field === "threshold"
      ? i18n.usd(of.returnThreshold, { precision: "whole" })
      : `${typed(of)[field]}%`;
  const effect = (field: Field, from: Settings, to: Settings) => {
    const key = EFFECTS[field]?.(Number(typed(to)[field]) > Number(typed(from)[field]));
    return key === undefined
      ? undefined
      : i18n.t(key, { from: shown(field, from), to: shown(field, to) });
  };
  const changes: readonly {
    id: string;
    label: string;
    before: string;
    after: string;
    worse: boolean;
    effect?: string | undefined;
  }[] =
    next === null
      ? []
      : [
          ...FIELDS.filter((field) => typed(next)[field] !== typed(settings)[field]).map(
            (field) => ({
              id: field as string,
              label: i18n.t(LABELS[field]),
              before: shown(field, settings),
              after: shown(field, next),
              worse:
                WORSE[field]?.(Number(typed(next)[field]) > Number(typed(settings)[field])) ??
                false,
              effect: effect(field, settings, next),
            }),
          ),
          ...(next.deleverageOrder === settings.deleverageOrder
            ? []
            : [
                {
                  id: "order",
                  label: i18n.t("autopilot.settings.order.label"),
                  before: orderName(settings.deleverageOrder),
                  after: orderName(next.deleverageOrder),
                  worse: false,
                },
              ]),
        ];
  const increase = next !== null && changes.length > 0 && funds.rule.isRiskIncrease(settings, next);
  const when = increase
    ? i18n.t("autopilot.settings.delayed.body", {
        delay: i18n.period(SETTINGS_DELAY_SECONDS * 1_000),
      })
    : i18n.t("autopilot.settings.immediate.body");

  if (state.phase === "confirmed") {
    // A weaker change waits: said as scheduled, with when, not as done.
    const at = new Date(Date.now() + SETTINGS_DELAY_SECONDS * 1_000);
    return (
      <Card title={title} className="card-settings-edit" headingId={doneId}>
        {increase ? (
          <>
            <StatusLine tone="info">
              {i18n.t("autopilot.scheduled.note", {
                change: i18n.t("autopilot.change.settings"),
                time: i18n.time(at),
                delay: i18n.period(SETTINGS_DELAY_SECONDS * 1_000),
              })}
            </StatusLine>
            <p>{i18n.t("autopilot.scheduled.body")}</p>
          </>
        ) : (
          <StatusLine tone="good">{when}</StatusLine>
        )}
        <TxLink signature={state.signature} />
        <div className="actions">
          <Button onClick={again}>
            {i18n.t(increase ? "autopilot.scheduled.button" : "common.continue.button")}
          </Button>
        </div>
      </Card>
    );
  }

  const input = (field: Field, unit: string, name: MessageKey) => (
    <div className="settings-field" key={field}>
      <label htmlFor={`${id}-${field}`}>
        {i18n.t(name)}, {unit}
      </label>
      <input
        id={`${id}-${field}`}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        className={`field${wrong.includes(field) ? " is-invalid" : ""}`}
        value={text[field]}
        // Under a signature the values are what is signed: read, not changed.
        readOnly={state.busy}
        aria-invalid={wrong.includes(field) || undefined}
        aria-describedby={
          wrong.includes(field) ? `${id}-problem ${id}-${field}-default` : `${id}-${field}-default`
        }
        onChange={(event) => setText({ ...text, [field]: event.target.value })}
        onBlur={() => setText({ ...text, [field]: grouped(text[field], i18n.locale) })}
      />
      <span className="settings-default secondary" id={`${id}-${field}-default`}>
        {i18n.t("autopilot.settings.default", {
          value:
            field === "threshold"
              ? i18n.usd(STRATEGY_DEFAULTS.returnThreshold, { precision: "whole" })
              : i18n.bps(Math.round(Number(defaults[field]) * 100)),
        })}
      </span>
    </div>
  );
  // What is wrong is said under the group of the first field it is about, where the eye is.
  const first = wrong[0];
  const error = (fields: readonly Field[]) =>
    problem === null || first === undefined || !fields.includes(first) ? null : (
      // Not an alert: it changes as the owner types, and the field already points to it.
      <p id={`${id}-problem`} className="field-error tone-critical">
        {problem}
      </p>
    );
  const group = (
    legend: MessageKey,
    hint: string,
    fields: readonly Field[],
    inputs: readonly ReactNode[],
  ) => (
    <fieldset className="settings-group">
      <legend>{i18n.t(legend)}</legend>
      <div className="settings-fields">{inputs}</div>
      {error(fields)}
      <p className="note">{hint}</p>
    </fieldset>
  );

  /** A value that is a group of its own: its label is the group's. */
  const alone = (field: Field, input: ReactNode, hint: string) => (
    <div className="settings-group settings-alone">
      {input}
      {error([field])}
      <p className="note">{hint}</p>
    </div>
  );

  const outcome = (
    <>
      {/* Wrong values: the button stays where it was, unavailable, with the reason. */}
      {problem === null ? null : (
        <div className="actions">
          <Button
            variant="primary"
            unavailable={i18n.t("autopilot.settings.fix.note")}
            onClick={() => {}}
          >
            {i18n.t("autopilot.settings.sign.button")}
          </Button>
          {cancel === undefined ? null : (
            <Button variant="quiet" onClick={cancel}>
              {i18n.t("common.cancel.button")}
            </Button>
          )}
        </div>
      )}
      {next === null || changes.length === 0 ? null : (
        <>
          <Preview
            change={settingsChange(
              stateFor(funds, funds.reading.model),
              stateFor({ ...funds, settings: next }, funds.reading.model),
              settings.mode,
              increase,
              i18n,
              changes.map((change) => ({
                id: `setting.${change.id}`,
                label: change.label,
                before: change.before,
                after: change.after,
                worse: change.worse,
              })),
            )}
            fees={i18n.t("preview.fee.under", { amount: i18n.usd(FEE_BOUND) })}
          />
          {/* What the thresholds the autopilot acts on mean for when it acts. */}
          {changes.some((change) => change.effect !== undefined) ? (
            <ul className="settings-changes">
              {changes.map((change) =>
                change.effect === undefined ? null : <li key={change.id}>{change.effect}</li>,
              )}
            </ul>
          ) : null}
          <p>{increase ? `${when} ${i18n.t("autopilot.settings.whyDelay.body")}` : when}</p>
          <div className="actions">
            <Button
              variant="primary"
              busy={state.busy}
              // Out-of-date data: nothing that weakens protection.
              unavailable={increase ? stale : null}
              onClick={() =>
                void send(owner, [updateSettingsInstruction({ owner, account, settings: next })])
              }
            >
              {i18n.t("autopilot.settings.sign.button")}
            </Button>
            {cancel === undefined || state.busy ? null : (
              <Button variant="quiet" onClick={cancel}>
                {i18n.t("common.cancel.button")}
              </Button>
            )}
          </div>
        </>
      )}
      {outcomeIn === null || problem !== null || (next !== null && changes.length > 0) ? null : (
        <p className="secondary">{i18n.t("autopilot.settings.preview.empty")}</p>
      )}
      {cancel === undefined || problem !== null || (next !== null && changes.length > 0) ? null : (
        <div className="actions">
          <Button variant="quiet" onClick={cancel}>
            {i18n.t("common.cancel.button")}
          </Button>
        </div>
      )}
      <TxStatus phase={state.phase} />
      <SigningNote state={state} />
      <Problem state={state} />
    </>
  );
  return (
    <>
      <Card title={title} className="card-settings-edit" headingId={`${id}-title`}>
        <p>{i18n.t("autopilot.settings.edit.body")}</p>
        <div className="settings-form">
          {group(
            "autopilot.settings.marginBand.label",
            i18n.t("autopilot.settings.marginBand.hint"),
            ["min", "target", "max"],
            [
              input("min", "%", "autopilot.settings.min.label"),
              input("target", "%", "autopilot.settings.target.label"),
              input("max", "%", "autopilot.settings.max.label"),
            ],
          )}
          {group(
            "autopilot.settings.debtBand.label",
            i18n.t("autopilot.settings.debtBand.hint"),
            ["debtTarget", "trigger"],
            [
              input("debtTarget", "%", "autopilot.settings.target.label"),
              input("trigger", "%", "autopilot.settings.trigger.label"),
            ],
          )}
          {alone(
            "borrowCap",
            <>
              {input("borrowCap", "%", "autopilot.settings.borrowCap.label")}
              <CapLine text={text} />
            </>,
            i18n.t("autopilot.settings.borrowCap.hint"),
          )}
          {alone(
            "threshold",
            input("threshold", "USD", "autopilot.settings.returnThreshold.label"),
            i18n.t("autopilot.settings.returnThreshold.hint"),
          )}
          {alone(
            "slippage",
            input("slippage", "%", "autopilot.settings.slippage.label"),
            i18n.t("autopilot.settings.slippage.hint", { max: i18n.bps(SLIPPAGE_CEILING) }),
          )}
          <Choice<DeleverageOrder>
            legend={i18n.t("autopilot.settings.order.label")}
            options={(["tradingFirst", "lendingFirst"] as const).map((value) => ({
              value,
              label: orderName(value),
            }))}
            value={order}
            onChange={setOrder}
            disabled={state.busy}
          />
          <p className="note">{i18n.t("autopilot.settings.order.hint")}</p>
          {atDefaults ? null : (
            <div className="actions">
              <Button
                variant="quiet"
                onClick={() => {
                  setText(shownAs(defaults, i18n.locale));
                  setOrder(STRATEGY_DEFAULTS.deleverageOrder);
                }}
              >
                {i18n.t("autopilot.settings.reset.button")}
              </Button>
            </div>
          )}
        </div>
        {outcomeIn === null ? outcome : null}
      </Card>
      {outcomeIn === null
        ? null
        : createPortal(<div className="card settings-outcome">{outcome}</div>, outcomeIn)}
    </>
  );
}

/**
 * Which of a band's values clash, and how to say it with the values: the two that are out of
 * order, not the whole band. `null` where the refusal is about something else.
 */
function clashOf(
  refusal: SettingsErrorCode,
  next: Settings,
): {
  readonly fields: readonly Field[];
  readonly say: (i18n: ReturnType<typeof useI18n>) => string;
} | null {
  const { trading: t, lending: l } = next;
  if (refusal === "tradingBand" && t.min > 10_000 && t.min >= t.target) {
    return {
      fields: ["min", "target"],
      say: (i18n) =>
        i18n.t("autopilot.settings.invalid.marginPair", {
          min: i18n.bps(t.min),
          target: i18n.bps(t.target),
        }),
    };
  }
  if (refusal === "tradingBand" && t.min > 10_000 && t.target >= t.max) {
    return {
      fields: ["target", "max"],
      say: (i18n) =>
        i18n.t("autopilot.settings.invalid.marginTop", {
          target: i18n.bps(t.target),
          max: i18n.bps(t.max),
        }),
    };
  }
  if (refusal === "lendingBand" && l.target >= l.trigger && l.trigger < 10_000) {
    return {
      fields: ["debtTarget", "trigger"],
      say: (i18n) =>
        i18n.t("autopilot.settings.invalid.debtPair", {
          target: i18n.bps(l.target),
          trigger: i18n.bps(l.trigger),
        }),
    };
  }
  return null;
}

/**
 * The borrow cap on the debt band's own scale, as it is typed: a loan-to-value beside debt
 * loads reads as one of them. Where it sits against the band is said too: above the trigger
 * the trigger is the limit; below the target the autopilot can't borrow for margin after a
 * repayment, and cuts the hedge instead.
 */
function CapLine({ text }: { readonly text: Readonly<Record<Field, string>> }) {
  const i18n = useI18n();
  const cap = hundredths(text.borrowCap);
  if (cap === null || cap <= 0) {
    return null;
  }
  const load = Math.round((cap * 10_000) / Number(KAMINO.liquidationLtv));
  const trigger = hundredths(text.trigger);
  const target = hundredths(text.debtTarget);
  const shown = i18n.bps(load);
  return (
    <p className="note settings-cap-load">
      {target !== null && load < target
        ? i18n.t("autopilot.settings.borrowCap.belowTarget", {
            load: shown,
            target: i18n.bps(target),
          })
        : trigger !== null && load > trigger
          ? i18n.t("autopilot.settings.borrowCap.aboveTrigger", {
              load: shown,
              trigger: i18n.bps(trigger),
            })
          : i18n.t("autopilot.settings.borrowCap.load", { load: shown })}
    </p>
  );
}
