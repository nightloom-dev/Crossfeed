/**
 * The autopilot's thresholds, changed by the owner (`docs/ux/information-architecture.md`,
 * «Автопилот»): the values in force as a form, what is wrong with a value in the rule's own
 * terms, then "before → after" and the signature. A change that weakens protection waits
 * for the program's delay, as a new mode does; the rule says which change that is.
 */
import type { MessageKey } from "@ballast/copy";
import type { DeleverageOrder, Settings, SettingsErrorCode } from "@ballast/math";
import { SETTINGS_DELAY_SECONDS, updateSettingsInstruction } from "@ballast/sdk";
import { NETWORK_FEE, SLIPPAGE_CEILING } from "@ballast/sdk/risk";
import {
  Button,
  Choice,
  CollapsibleCard,
  Preview,
  StatusLine,
  settingsChange,
  TxStatus,
  useI18n,
} from "@ballast/ui";
import type { Address } from "@solana/kit";
import { useId, useState } from "react";
import { useStaleReason } from "../account.js";
import { type Funds, stateFor } from "../funds.js";
import { useTransaction } from "../tx.js";
import { Problem, SigningNote } from "./fundsParts.js";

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

/** What each field is called: its group's label, and its own within the group, if any. */
const LABELS: Readonly<Record<Field, readonly MessageKey[]>> = {
  min: ["autopilot.settings.marginBand.label", "autopilot.settings.min.label"],
  target: ["autopilot.settings.marginBand.label", "autopilot.settings.target.label"],
  max: ["autopilot.settings.marginBand.label", "autopilot.settings.max.label"],
  debtTarget: ["autopilot.settings.debtBand.label", "autopilot.settings.target.label"],
  trigger: ["autopilot.settings.debtBand.label", "autopilot.settings.trigger.label"],
  borrowCap: ["autopilot.settings.borrowCap.label"],
  threshold: ["autopilot.settings.returnThreshold.label"],
  slippage: ["autopilot.settings.slippage.label"],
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

/** A number with at most two decimal places, in hundredths; `null` for anything else. */
function hundredths(text: string): number | null {
  const match = /^(\d{1,7})(?:[.,](\d{1,2}))?$/u.exec(text.trim());
  return match === null ? null : Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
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
}: {
  readonly funds: Funds;
  readonly owner: Address;
  readonly again: () => void;
}) {
  const i18n = useI18n();
  const { state, send } = useTransaction();
  const { settings } = funds;
  const account = funds.reading.address;
  const stale = useStaleReason(account, i18n);
  const [text, setText] = useState(() => typed(settings));
  const [order, setOrder] = useState(settings.deleverageOrder);
  const id = useId();
  const title = i18n.t("autopilot.settings.edit.title");

  if (funds.reading.account.pending !== null) {
    return (
      <CollapsibleCard title={title} className="card-settings-edit">
        <p>{i18n.t("autopilot.settings.edit.pending.note")}</p>
      </CollapsibleCard>
    );
  }

  const form = read(settings, text, order);
  const refusal = "next" in form ? funds.rule.validateSettings(form.next) : undefined;
  const next = "next" in form && refusal === undefined ? form.next : null;
  const wrong: readonly Field[] =
    "notNumbers" in form ? form.notNumbers : refusal === undefined ? [] : REFUSED[refusal];
  const problem =
    "notNumbers" in form
      ? i18n.t("autopilot.settings.invalid.number")
      : refusal === undefined
        ? null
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
    field === "threshold" ? i18n.usd(of.returnThreshold) : `${typed(of)[field]}%`;
  const label = (field: Field) => LABELS[field].map((key) => i18n.t(key)).join(": ");
  const changes =
    next === null
      ? []
      : [
          ...FIELDS.filter((field) => typed(next)[field] !== typed(settings)[field]).map(
            (field) => ({
              id: field as string,
              label: label(field),
              before: shown(field, settings),
              after: shown(field, next),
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
    return (
      <CollapsibleCard title={title} className="card-settings-edit" defaultOpen>
        <StatusLine tone="good">{when}</StatusLine>
        <div className="actions">
          <Button onClick={again}>{i18n.t("common.continue.button")}</Button>
        </div>
      </CollapsibleCard>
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
        aria-invalid={wrong.includes(field) || undefined}
        aria-describedby={wrong.includes(field) ? `${id}-problem` : undefined}
        onChange={(event) => setText({ ...text, [field]: event.target.value })}
      />
    </div>
  );
  const group = (legend: MessageKey, hint: string, fields: readonly React.ReactNode[]) => (
    <fieldset className="settings-group">
      <legend>{i18n.t(legend)}</legend>
      <div className="settings-fields">{fields}</div>
      <p className="note">{hint}</p>
    </fieldset>
  );

  /** A value that is a group of its own: its label is the group's. */
  const alone = (field: React.ReactNode, hint: string) => (
    <div className="settings-group settings-alone">
      {field}
      <p className="note">{hint}</p>
    </div>
  );

  return (
    <CollapsibleCard title={title} className="card-settings-edit">
      <p>{i18n.t("autopilot.settings.edit.body")}</p>
      <div className="settings-form">
        {group(
          "autopilot.settings.marginBand.label",
          i18n.t("autopilot.settings.marginBand.hint"),
          [
            input("min", "%", "autopilot.settings.min.label"),
            input("target", "%", "autopilot.settings.target.label"),
            input("max", "%", "autopilot.settings.max.label"),
          ],
        )}
        {group("autopilot.settings.debtBand.label", i18n.t("autopilot.settings.debtBand.hint"), [
          input("debtTarget", "%", "autopilot.settings.target.label"),
          input("trigger", "%", "autopilot.settings.trigger.label"),
        ])}
        {alone(
          input("borrowCap", "%", "autopilot.settings.borrowCap.label"),
          i18n.t("autopilot.settings.borrowCap.hint"),
        )}
        {alone(
          input("threshold", "USD", "autopilot.settings.returnThreshold.label"),
          i18n.t("autopilot.settings.returnThreshold.hint"),
        )}
        {alone(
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
        />
        <p className="note">{i18n.t("autopilot.settings.order.hint")}</p>
      </div>
      {problem === null ? null : (
        <p id={`${id}-problem`} className="field-error tone-critical" role="alert">
          {problem}
        </p>
      )}
      {next === null || changes.length === 0 ? null : (
        <>
          <h3 className="label">{i18n.t("autopilot.change.settings")}</h3>
          <ul className="settings-changes">
            {changes.map((change) => (
              <li key={change.id}>
                {change.label}: {change.before} → {change.after}
              </li>
            ))}
          </ul>
          <Preview
            change={settingsChange(
              stateFor(funds, funds.reading.model),
              stateFor({ ...funds, settings: next }, funds.reading.model),
              settings.mode,
              increase,
              i18n,
            )}
            fees={i18n.usd(NETWORK_FEE, { rounding: "awayFromZero" })}
          />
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
              {i18n.t("tx.sign.button")}
            </Button>
          </div>
        </>
      )}
      <TxStatus phase={state.phase} />
      <SigningNote state={state} />
      <Problem state={state} />
    </CollapsibleCard>
  );
}
