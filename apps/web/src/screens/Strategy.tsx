/**
 * `/account/{id}/strategy` (`docs/ux/flows.md`, 4): "JLP without SOL price" at 1×, opened on
 * an empty account. The owner says how much JLP goes in; the page shows the account as it
 * would be (headroom, value, yield by its parts, the loan and the shorts) and the risks,
 * then sends the opening a step a transaction, each signed apart: after any of them the
 * account is whole, and the owner can stop.
 */
import { updateSettingsInstruction } from "@ballast/sdk";
import { ASSETS, type Asset, type OpeningPlan } from "@ballast/sdk/risk";
import {
  Button,
  Card,
  FigureCards,
  HeadroomCard,
  StatusLine,
  Stepper,
  TxStatus,
  useI18n,
} from "@ballast/ui";
import type { Address, Instruction } from "@solana/kit";
import { useMemo, useState } from "react";
import { forgetAccounts } from "../account.js";
import {
  DECIMALS,
  depositInstructions,
  type Funds,
  loanInstructions,
  parseAmount,
  stateFor,
} from "../funds.js";
import {
  planFor,
  ShortError,
  shortInstructions,
  shortLeft,
  templateSettings,
  uncrossInstructions,
  unpinned,
} from "../strategy.js";
import { problemText, useTransaction } from "../tx.js";
import { AmountField, Owned, Problem, SigningNote } from "./fundsParts.js";
import type { Go } from "./parts.js";

/** One transaction of the opening. */
interface OpenStep {
  readonly id: string;
  readonly label: string;
  /** What to sign; `null` when the chain already shows the step done. */
  readonly build: () => Promise<Instruction[] | null>;
  /** Whether the step is done once its transaction landed: Phoenix may fill an order in part. */
  readonly verify?: () => Promise<boolean>;
  /** What clears a crossed book the step's order does not fit past (a short's market). */
  readonly uncross?: () => Instruction[];
}

const symbolOf = (asset: Asset) => asset.toUpperCase();

export function Strategy({ account, go }: { readonly account: Address; readonly go: Go }) {
  const i18n = useI18n();
  return (
    <Owned account={account} go={go} title={i18n.t("strategy.hedgedJlp.name")}>
      {(funds, wallet) => <Wizard funds={funds} wallet={wallet} go={go} />}
    </Owned>
  );
}

function Wizard({
  funds,
  wallet,
  go,
}: {
  readonly funds: Funds;
  readonly wallet: Address;
  readonly go: Go;
}) {
  const i18n = useI18n();
  const [text, setText] = useState("");
  const [opening, setOpening] = useState<{ amount: bigint; plan: OpeningPlan } | null>(null);
  const { model } = funds.reading;
  if (opening !== null) {
    return <Opening funds={funds} wallet={wallet} go={go} {...opening} />;
  }
  if (funds.kamino === null || funds.phoenix === null) {
    return (
      <Card title={i18n.t("strategy.hedgedJlp.name")}>
        <p>{i18n.t("funds.noVenue.body")}</p>
        <div className="actions">
          <Button onClick={() => go({ screen: "new" })}>{i18n.t("create.resume.button")}</Button>
        </div>
      </Card>
    );
  }
  if (stateFor(funds, model) !== null) {
    return (
      <Card title={i18n.t("strategy.hedgedJlp.name")}>
        <p>{i18n.t("strategy.open.notEmpty.body")}</p>
      </Card>
    );
  }
  const parsed = parseAmount(text, funds.available.kamino);
  const amount = "amount" in parsed ? parsed.amount : null;
  const plan = amount === null ? null : planFor(funds, amount);
  const settings = templateSettings(funds) ?? funds.settings;
  const state = plan === null ? null : stateFor({ ...funds, settings }, plan.account);
  const signatures =
    plan === null
      ? 0
      : 3 +
        (templateSettings(funds) === null ? 0 : 1) +
        ASSETS.filter((asset) => plan.shorts[asset] > 0n).length;
  return (
    <div className="check-found">
      <p className="lead">{i18n.t("strategy.hedgedJlp.summary")}</p>
      <Card title={i18n.t("strategy.amount.label")}>
        <AmountField text={text} onChange={setText} max={funds.available.kamino} symbol="JLP" />
        <p className="note">{i18n.t("strategy.hedgedJlp.once.note")}</p>
      </Card>
      {plan === null || state === null || amount === null ? null : (
        <>
          <HeadroomCard risk={state.protect.risk} mode="protect" stale={false} acting={false} />
          <FigureCards state={state} />
          <p className="note">{i18n.t("yield.estimate.note")}</p>
          <Card title={i18n.t("strategy.inside.label")}>
            <p>{i18n.t("strategy.preview.loan", { amount: i18n.usd(plan.loan) })}</p>
            <h3 className="label">{i18n.t("strategy.preview.shorts.title")}</h3>
            <ul className="help-lines">
              {ASSETS.filter((asset) => plan.shorts[asset] > 0n).map((asset) => (
                <li key={asset}>
                  {i18n.token(plan.shorts[asset], 9, { symbol: symbolOf(asset) })}
                </li>
              ))}
            </ul>
          </Card>
          <Card title={i18n.t("strategy.preview.risks.title")}>
            <ul className="help-lines">
              <li>{i18n.t("strategy.hedgedJlp.risk")}</li>
              <li>{i18n.t("strategy.hedgedJlp.hedgeCut.body")}</li>
              <li>
                {i18n.t("strategy.hedgedJlp.borrowCap.body", {
                  cap: i18n.bps(settings.lending.borrowCapLtv),
                })}
              </li>
              <li>{i18n.t("strategy.hedgedJlp.backtest.body")}</li>
            </ul>
          </Card>
          {unpinned(funds).map((asset) => (
            <StatusLine key={asset} tone="warning">
              {i18n.t("strategy.short.notPinned.body", { asset: symbolOf(asset) })}
            </StatusLine>
          ))}
          {state.yield.total < 0n ? (
            <StatusLine tone="warning">
              {i18n.t("strategy.preview.negativeYield.body", {
                rate: i18n.rate(state.yield.rate),
              })}
            </StatusLine>
          ) : null}
          <p className="note">{i18n.t("strategy.preview.multiTx.body", { count: signatures })}</p>
          <div className="actions">
            <Button variant="primary" onClick={() => setOpening({ amount, plan })}>
              {i18n.t("strategy.open.button")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** The opening, a step at a time. */
function Opening({
  funds,
  wallet,
  go,
  amount,
  plan,
}: {
  readonly funds: Funds;
  readonly wallet: Address;
  readonly go: Go;
  readonly amount: bigint;
  readonly plan: OpeningPlan;
}) {
  const i18n = useI18n();
  const [at, setAt] = useState(0);
  const account = funds.reading.address;
  const steps = useMemo((): OpenStep[] => {
    const settings = templateSettings(funds);
    const loan = i18n.usd(plan.loan);
    return [
      ...(settings === null
        ? []
        : [
            {
              id: "settings",
              label: i18n.t("strategy.step.settings.label"),
              build: async () => [updateSettingsInstruction({ owner: wallet, account, settings })],
            },
          ]),
      {
        id: "collateral",
        label: i18n.t("strategy.step.collateral.label", {
          amount: i18n.token(amount, DECIMALS, { symbol: "JLP" }),
        }),
        build: () => depositInstructions(funds, wallet, "kamino", amount),
      },
      {
        id: "loan",
        label: i18n.t("strategy.step.loan.label", { amount: loan }),
        build: () => loanInstructions(funds, wallet, "borrow", plan.loan),
      },
      {
        id: "margin",
        label: i18n.t("strategy.step.margin.label", { amount: loan }),
        build: () => depositInstructions(funds, wallet, "phoenix", plan.loan, true),
      },
      // ponytail: a short a transaction; pack them (the close-all tool's `pack`) if three
      // signatures prove a burden.
      ...ASSETS.filter((asset) => plan.shorts[asset] > 0n).map((asset) => ({
        id: asset,
        label: i18n.t("strategy.step.short.label", {
          amount: i18n.token(plan.shorts[asset], 9, { symbol: symbolOf(asset) }),
        }),
        build: () => shortInstructions(funds, wallet, asset, plan.shorts[asset]),
        verify: async () => (await shortLeft(funds, wallet, asset, plan.shorts[asset])).left === 0n,
        uncross: () => uncrossInstructions(funds, asset),
      })),
    ];
  }, [funds, wallet, account, amount, plan, i18n]);
  const step = steps[at];
  if (step === undefined) {
    return (
      <Card title={i18n.t("strategy.result.title")}>
        <p>{i18n.t("strategy.result.body")}</p>
        <div className="actions">
          <Button
            variant="primary"
            onClick={() => {
              forgetAccounts();
              go({ screen: "account", account });
            }}
          >
            {i18n.t("nav.overview")}
          </Button>
        </div>
      </Card>
    );
  }
  return (
    <div className="check-found">
      <Stepper
        steps={steps.map(({ id, label }, index) => ({
          id,
          label,
          detail: "",
          status: index < at ? "done" : index === at ? "active" : "upcoming",
        }))}
      />
      <StepCard key={step.id} step={step} wallet={wallet} done={() => setAt(at + 1)} />
      <p className="note">{i18n.t("strategy.open.resume.note")}</p>
    </div>
  );
}

function StepCard({
  step,
  wallet,
  done,
}: {
  readonly step: OpenStep;
  readonly wallet: Address;
  readonly done: () => void;
}) {
  const i18n = useI18n();
  const { state, send } = useTransaction();
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Whether the chain shows the step done, once its transaction landed. */
  const [landed, setLanded] = useState<"no" | "whole" | "part">("no");
  const sign = async () => {
    setProblem(null);
    setPreparing(true);
    try {
      const instructions = await step.build();
      if (instructions === null) {
        done();
        return;
      }
      if (await send(wallet, instructions)) {
        setLanded((await step.verify?.()) === false ? "part" : "whole");
      }
    } catch (error) {
      setProblem(
        error instanceof ShortError
          ? i18n.t(`strategy.short.${error.problem}.body`, { asset: error.asset.toUpperCase() })
          : problemText(i18n, { kind: "rpc" }),
      );
    } finally {
      setPreparing(false);
    }
  };
  const { uncross } = step;
  // The order did not fit past a crossed book, and this step can clear it.
  const crossed = uncross !== undefined && state.problem?.kind === "compute";
  return (
    <Card title={step.label} className="card-strategy-step">
      {landed === "part" ? (
        <StatusLine tone="warning">{i18n.t("strategy.step.partial.body")}</StatusLine>
      ) : null}
      <div className="actions">
        {landed === "whole" ? (
          <Button variant="primary" onClick={done}>
            {i18n.t("common.continue.button")}
          </Button>
        ) : (
          <Button variant="primary" busy={state.busy || preparing} onClick={() => void sign()}>
            {i18n.t("tx.sign.button")}
          </Button>
        )}
      </div>
      <TxStatus phase={state.phase} />
      <SigningNote state={state} />
      {crossed ? (
        <>
          <StatusLine tone="warning">{i18n.t("strategy.short.crossed.body")}</StatusLine>
          <div className="actions">
            <Button busy={state.busy} onClick={() => void send(wallet, uncross())}>
              {i18n.t("strategy.short.uncross.button")}
            </Button>
          </div>
        </>
      ) : (
        <Problem state={state} />
      )}
      {problem === null ? null : (
        <p className="field-error tone-critical" role="alert">
          {problem}
        </p>
      )}
    </Card>
  );
}
