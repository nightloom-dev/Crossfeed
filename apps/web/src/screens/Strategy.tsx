/**
 * `/account/{id}/strategy`: "JLP without SOL price" at 1×, opened on an empty account. The
 * owner says how much JLP goes in; the page shows the account as it would be (headroom, value,
 * yield by its parts, the loan and the shorts) and the risks, then sends the opening a step a
 * transaction, each signed apart: after any of them the account is whole, and the owner can
 * stop.
 */
import { updateSettingsInstruction } from "@ballast/sdk";
import {
  type Account,
  ASSETS,
  type Asset,
  hasPositions,
  hedgeRatio,
  KAMINO,
  type OpeningPlan,
} from "@ballast/sdk/risk";
import {
  Button,
  Card,
  type ChangeRow,
  HeadroomCard,
  headroomWords,
  Preview,
  StatusLine,
  Stepper,
  stateChange,
  TxStatus,
  useAnnounce,
  useI18n,
} from "@ballast/ui";
import type { Address, Instruction } from "@solana/kit";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
import { forgetAccounts } from "../account.js";
import {
  DECIMALS,
  depositInstructions,
  type Funds,
  jlpWorth,
  loanInstructions,
  parseAmount,
  reopenKaminoInstructions,
  stateFor,
} from "../funds.js";
import { jlpToMatch, type Rebalance, rebalanced } from "../hedge.js";
import { RouteLink } from "../shell.js";
import {
  planFor,
  rebalanceFor,
  ShortError,
  shortInstructions,
  shortLeft,
  slippageOf,
  templateSettings,
  uncrossInstructions,
  unpinned,
} from "../strategy.js";
import { problemText, useTransaction } from "../tx.js";
import {
  AmountField,
  FEE_BOUND,
  GetJlp,
  Owned,
  Problem,
  SigningNote,
  TxLink,
  TxList,
} from "./fundsParts.js";
import { type Go, useFocusedHeading } from "./parts.js";

/** One transaction of the opening. */
/** A step's transaction that landed, named by its step. */
interface Landed {
  readonly label: string;
  readonly signature: string;
}

interface OpenStep {
  readonly id: string;
  readonly label: string;
  /** What the wallet will ask, beyond the label: on the step's card. */
  readonly body?: string;
  /** What to sign; `null` when the chain already shows the step done. */
  readonly build: () => Promise<Instruction[] | null>;
  /** Whether the step is done once its transaction landed: Phoenix may fill an order in part. */
  readonly verify?: () => Promise<boolean>;
  /** What clears a crossed book the step's order does not fit past (a short's market). */
  readonly uncross?: () => Instruction[];
}

const symbolOf = (asset: Asset) => asset.toUpperCase();

/** What `size` billionths of `asset` are worth at the price the account was read at. */
function worth(size: bigint, funds: Funds, asset: Asset): bigint {
  return (size * funds.reading.positions.prices[asset]) / 1_000_000_000n;
}

export function Strategy({ account, go }: { readonly account: Address; readonly go: Go }) {
  const i18n = useI18n();
  return (
    <Owned account={account} go={go} title={i18n.t("strategy.hedgedJlp.name")} back>
      {(funds, wallet) => <Wizard funds={funds} wallet={wallet} go={go} />}
    </Owned>
  );
}

/** `/account/{id}/hedge`: the open strategy's shorts brought back to JLP's crypto. */
export function Hedge({ account, go }: { readonly account: Address; readonly go: Go }) {
  const i18n = useI18n();
  return (
    <Owned account={account} go={go} title={i18n.t("strategy.rebalance.title")} back>
      {(funds, wallet) => <Rebalancing funds={funds} wallet={wallet} go={go} />}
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
  // Opening stopped before its shorts (a reload, a closed tab): it goes on from the JLP on
  // Kamino, each step that is done skipped.
  const resumed =
    !hasPositions(model) && model.jlp > 0n ? planFor(funds, model.jlp / 1_000n) : null;
  if (resumed !== null) {
    const jlp = model.jlp / 1_000n;
    return (
      <Card title={i18n.t("strategy.open.resume.title")}>
        <p>
          {i18n.t("strategy.open.resume.body", {
            amount: i18n.token(jlp, DECIMALS, { symbol: "JLP" }),
          })}
        </p>
        <div className="actions">
          <Button variant="primary" onClick={() => setOpening({ amount: jlp, plan: resumed })}>
            {i18n.t("strategy.open.resume.button")}
          </Button>
        </div>
      </Card>
    );
  }
  // Running: JLP on Kamino or shorts on Phoenix. USDC alone, added before opening, isn't.
  if ((model.jlp > 0n || hasPositions(model)) && stateFor(funds, model) !== null) {
    const account = funds.reading.address;
    return (
      <Card title={i18n.t("strategy.open.notEmpty.title")}>
        <p>{i18n.t("strategy.open.notEmpty.body")}</p>
        <p className="card-links">
          <RouteLink
            className="button button-regular"
            to={{ screen: "account", account, page: "hedge" }}
            go={go}
          >
            {i18n.t("strategy.rebalance.button")}
          </RouteLink>
          <RouteLink to={{ screen: "account", account, page: "deposit" }} go={go}>
            {i18n.t("funds.title")}
          </RouteLink>
          <RouteLink to={{ screen: "account", account, page: "loan" }} go={go}>
            {i18n.t("loan.title")}
          </RouteLink>
        </p>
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
        (funds.obligationClosed ? 1 : 0) +
        ASSETS.filter((asset) => plan.shorts[asset] > 0n).length;
  const words = state === null ? null : headroomWords(state.protect.risk.headroom, i18n);
  // The shorts this account can't place: said before the amount, at the button and inside.
  const out = unpinned(funds);
  const covered = ASSETS.filter((asset) => !out.includes(asset));
  const list = (assets: readonly Asset[]) =>
    new Intl.ListFormat(i18n.locale, { type: "conjunction" }).format(assets.map(symbolOf));
  const glance = {
    headroom: words === null ? "" : i18n.t("headroom.short", { down: words.fall, up: words.rise }),
    yield:
      state === null
        ? ""
        : i18n.bps(Math.round(state.yield.rate / 100) * 100, { fractionDigits: 0 }),
  };
  return (
    <div className="check-found">
      <p className="lead">
        {out.length === 0
          ? i18n.t("strategy.hedgedJlp.summary")
          : i18n.t("strategy.hedgedJlp.partial.summary", {
              hedged: list(covered),
              unhedged: list(out),
            })}
      </p>
      <Card title={i18n.t("strategy.amount.label")}>
        <AmountField
          text={text}
          onChange={setText}
          max={funds.available.kamino}
          symbol="JLP"
          available={i18n.t("funds.available.wallet", {
            amount: i18n.token(funds.available.kamino, DECIMALS, { symbol: "JLP" }),
          })}
        />
        {funds.available.kamino === 0n ? <GetJlp /> : null}
        <p className="note">{i18n.t("strategy.hedgedJlp.once.note")}</p>
      </Card>
      {plan === null || state === null || amount === null ? null : (
        <>
          <Card title={i18n.t("strategy.summary.title")} className="card-summary">
            <dl className="rows">
              <div className="row">
                <dt>{i18n.t("headroom.title")}</dt>
                <dd className="number">{glance.headroom}</dd>
              </div>
              {/* What happened on real prices first; the example rates after it, as such. */}
              <div className="row">
                <dt>{i18n.t("strategy.glance.past.label")}</dt>
                <dd className="number">{i18n.t("strategy.glance.past.value")}</dd>
              </div>
              <div className="row">
                <dt>{i18n.t("strategy.glance.hedge.label")}</dt>
                <dd>
                  {out.length === 0
                    ? list(covered)
                    : i18n.t("strategy.glance.hedge.partial", {
                        hedged: list(covered),
                        unhedged: list(out),
                      })}
                </dd>
              </div>
              <div className="row">
                <dt>{i18n.t("strategy.glance.loan.label")}</dt>
                <dd className="number">{i18n.usd(plan.loan)}</dd>
              </div>
              <div className="row">
                <dt>{i18n.t("strategy.summary.signatures.label")}</dt>
                <dd className="number">{signatures}</dd>
              </div>
            </dl>
            {/* The example rates' sum is no forecast: said under what past prices gave. */}
            <p className="note">{i18n.t("strategy.glance.example.note", { rate: glance.yield })}</p>
            {ASSETS.filter((asset) => plan.unhedged[asset] > 0n).map((asset) => (
              <StatusLine key={asset} tone="warning">
                {i18n.t("strategy.preview.unhedged.body", {
                  asset: symbolOf(asset),
                  value: i18n.usd(worth(plan.unhedged[asset], funds, asset)),
                })}
              </StatusLine>
            ))}
            <p className="secondary">{i18n.t("strategy.summary.details.note")}</p>
            <div className="actions">
              <Button variant="primary" onClick={() => setOpening({ amount, plan })}>
                {i18n.t("strategy.hedgedJlp.open.button")}
              </Button>
            </div>
          </Card>
          <HeadroomCard risk={state.protect.risk} mode="protect" stale={false} acting={false} />
          <Card title={i18n.t("strategy.inside.label")}>
            {/* In dollars beside the amounts: each part can be set against the others. */}
            <dl className="rows">
              <div className="row">
                <dt>{i18n.t("preview.row.collateral")}</dt>
                <dd className="number">
                  {i18n.t("strategy.rebalance.short.value", {
                    amount: i18n.token(amount, DECIMALS, { symbol: "JLP" }),
                    value: i18n.usd(state.account.kamino.collateral, { precision: "whole" }),
                  })}
                </dd>
              </div>
              <div className="row">
                <dt>{i18n.t("strategy.glance.loan.label")}</dt>
                <dd className="number">{i18n.usd(plan.loan)}</dd>
              </div>
              <div className="row">
                <dt>{i18n.t("preview.row.margin")}</dt>
                <dd className="number">{i18n.usd(plan.loan)}</dd>
              </div>
              {ASSETS.map((asset) => (
                <div className="row" key={asset}>
                  <dt>{i18n.t("preview.row.short", { asset: symbolOf(asset) })}</dt>
                  <dd className="number">
                    {plan.shorts[asset] > 0n
                      ? i18n.t("strategy.rebalance.short.value", {
                          amount: i18n.token(plan.shorts[asset], 9, { symbol: symbolOf(asset) }),
                          value: i18n.usd(worth(plan.shorts[asset], funds, asset), {
                            precision: "whole",
                          }),
                        })
                      : i18n.t("preview.none")}
                  </dd>
                </div>
              ))}
            </dl>
          </Card>
          <Card title={i18n.t("strategy.preview.risks.title")}>
            <ul className="help-lines">
              <li>{i18n.t("strategy.hedgedJlp.backtest.body")}</li>
              <li>{i18n.t("strategy.hedgedJlp.risk")}</li>
              <li>{i18n.t("strategy.hedgedJlp.hedgeCut.body")}</li>
              <li>
                {i18n.t("strategy.hedgedJlp.borrowCap.body", {
                  load: i18n.bps(
                    Math.round(
                      (settings.lending.borrowCapLtv * 10_000) / Number(KAMINO.liquidationLtv),
                    ),
                  ),
                })}
              </li>
            </ul>
          </Card>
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
              {i18n.t("strategy.hedgedJlp.open.button")}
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
  const account = funds.reading.address;
  // The account is read again after each step, so the header shows what it now holds; each
  // step is built from the latest reading.
  const latest = useRef(funds);
  latest.current = funds;
  // The steps as they were when opening started: a reading after the settings' step no longer
  // asks for it, and the place in the steps mustn't shift.
  const [steps] = useState((): OpenStep[] => {
    const settings = templateSettings(funds);
    // One amount, one way of writing it, in the title and under it: USDC to the cent.
    const loanUsdc = i18n.token(plan.loan, DECIMALS, { symbol: "USDC", maxFractionDigits: 2 });
    return [
      ...(settings === null
        ? []
        : [
            {
              id: "settings",
              label: i18n.t("strategy.step.settings.label"),
              body: i18n.t("strategy.step.settings.body"),
              build: async () => [updateSettingsInstruction({ owner: wallet, account, settings })],
            },
          ]),
      // After "Close everything" klend has closed the obligation: it is created again first, in
      // a transaction of its own, since it and the deposit don't fit in one.
      ...(funds.obligationClosed
        ? [
            {
              id: "reopen",
              label: i18n.t("strategy.step.reopen.label"),
              body: i18n.t("strategy.step.reopen.body"),
              build: async () =>
                latest.current.obligationClosed
                  ? reopenKaminoInstructions(latest.current, wallet)
                  : null,
            },
          ]
        : []),
      {
        id: "collateral",
        label: i18n.t("strategy.step.collateral.label", {
          amount: i18n.token(amount, DECIMALS, { symbol: "JLP" }),
        }),
        body: i18n.t("strategy.step.collateral.body", {
          amount: i18n.token(amount, DECIMALS, { symbol: "JLP" }),
        }),
        // Done already when the account holds the JLP: opening resumed after this step.
        build: async () =>
          latest.current.reading.model.jlp >= amount * 1_000n
            ? null
            : depositInstructions(latest.current, wallet, "kamino", amount),
      },
      {
        id: "loan",
        label: i18n.t("strategy.step.loan.label", { amount: loanUsdc }),
        body: i18n.t("strategy.step.loan.body", { amount: loanUsdc }),
        // What the debt lacks of the loan: resumed, a loan already taken isn't taken twice.
        build: async () => {
          const left = lacking(plan.loan, latest.current.reading.model.debt);
          return left === 0n ? null : loanInstructions(latest.current, wallet, "borrow", left);
        },
      },
      {
        id: "margin",
        label: i18n.t("strategy.step.margin.label", { amount: loanUsdc }),
        body: i18n.t("strategy.step.margin.body", { amount: loanUsdc }),
        build: async () => {
          const left = lacking(plan.loan, latest.current.reading.model.margin);
          return left === 0n
            ? null
            : depositInstructions(latest.current, wallet, "phoenix", left, true);
        },
      },
      // Known limit: one transaction for each short. If three signatures prove a burden, pack
      // them as the close-all tool's `pack` does.
      ...ASSETS.filter((asset) => plan.shorts[asset] > 0n).map((asset) => ({
        id: asset,
        label: i18n.t("strategy.step.short.label", {
          amount: i18n.token(plan.shorts[asset], 9, { symbol: symbolOf(asset) }),
        }),
        body: i18n.t("strategy.step.short.body", {
          slippage: i18n.bps(slippageOf(funds), { fractionDigits: 1 }),
        }),
        build: () => shortInstructions(latest.current, wallet, asset, plan.shorts[asset]),
        verify: async () =>
          (await shortLeft(latest.current, wallet, asset, plan.shorts[asset])).left === 0n,
        uncross: () => uncrossInstructions(latest.current, asset),
      })),
    ];
  });
  return (
    <Run
      steps={steps}
      wallet={wallet}
      refresh
      focusFirst
      note={i18n.t("strategy.open.resume.note")}
      links={
        <p className="card-links">
          <RouteLink to={{ screen: "account", account, page: "hedge" }} go={go}>
            {i18n.t("strategy.rebalance.button")}
          </RouteLink>
          <RouteLink to={{ screen: "account", account, page: "deposit" }} go={go}>
            {i18n.t("funds.title")}
          </RouteLink>
          <RouteLink to={{ screen: "account", account, page: "loan" }} go={go}>
            {i18n.t("loan.title")}
          </RouteLink>
          <RouteLink to={{ screen: "account", account, page: "close" }} go={go}>
            {i18n.t("closeAll.title")}
          </RouteLink>
        </p>
      }
      done={(landed) => (
        <Finished
          title={i18n.t("strategy.result.title")}
          body={i18n.t("strategy.result.body")}
          account={account}
          go={go}
          landed={landed}
        />
      )}
    />
  );
}

/** The steps a signature each, then `done`. */
function Run({
  steps,
  wallet,
  note,
  again,
  done,
  outcome,
  refresh = false,
  links,
  children,
  focusFirst = false,
}: {
  readonly steps: readonly OpenStep[];
  readonly wallet: Address;
  /** What leaving midway leaves, under the step. */
  readonly note: string;
  /** What signing a step again does, in place of the stepper's own words. */
  readonly again?: string;
  /** What shows once the last step is done, given the transactions that landed. */
  readonly done: (landed: readonly Landed[]) => ReactNode;
  /** What the steps do, above them until the last is done. */
  readonly children?: ReactNode;
  /** What signing changes: beside the rest on a wide screen, as in the owner's forms. */
  readonly outcome?: ReactNode;
  /** Read the account again after each step: the header then shows what it holds. */
  readonly refresh?: boolean;
  /** Where to finish or leave from, under the note. */
  readonly links?: ReactNode;
  /**
   * The first step takes the place of a button pressed (opening the strategy): focus goes to
   * it. Where the steps are the screen itself, its title keeps focus until a step is signed.
   */
  readonly focusFirst?: boolean;
}) {
  const i18n = useI18n();
  const [at, setAt] = useState(0);
  const [landed, setLanded] = useState<readonly Landed[]>([]);
  const step = steps[at];
  if (step === undefined) {
    return done(landed);
  }
  // One step needs no steps around it: its button says what it signs.
  const single = steps.length === 1;
  const signing = (
    <>
      {single ? null : (
        <Stepper
          steps={steps.map(({ id, label }, index) => ({
            id,
            label,
            detail: "",
            status: index < at ? "done" : index === at ? "active" : "upcoming",
          }))}
          busy={false}
          note={again}
        />
      )}
      {at === 0 ? null : (
        <StatusLine tone="good">
          {i18n.t("strategy.step.confirmed.body", { number: String(at) })}
        </StatusLine>
      )}
      <StepCard
        key={step.id}
        step={step}
        number={single ? null : at + 1}
        wallet={wallet}
        focus={at > 0 || focusFirst}
        // Once per transaction confirmed: a step that fills in part has two.
        onLanded={(signature) => setLanded((now) => [...now, { label: step.label, signature }])}
        done={() => {
          if (refresh) {
            forgetAccounts();
          }
          setAt(at + 1);
        }}
      />
      <p className="note">{single && again !== undefined ? `${note} ${again}` : note}</p>
      {links}
    </>
  );
  return outcome === undefined ? (
    <div className="check-found">
      {children}
      {signing}
    </div>
  ) : (
    <div className="owner-form">
      <div className="owner-form-asks">{children}</div>
      <div className="owner-form-outcome">{outcome}</div>
      <div className="owner-form-send">{signing}</div>
    </div>
  );
}

/** The last card: the account is read again on the overview. */
function Finished({
  title,
  body,
  account,
  go,
  landed,
}: {
  readonly title: string;
  readonly body: string;
  readonly account: Address;
  readonly go: Go;
  readonly landed: readonly Landed[];
}) {
  const i18n = useI18n();
  // The last step's card is gone: focus comes to what it ended in.
  const headingId = useFocusedHeading();
  return (
    <Card title={title} headingId={headingId}>
      <p>{body}</p>
      <TxList landed={landed} />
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

/**
 * A strategy already open: the hedge brought back to JLP's crypto, whose mix drifts. Only
 * shorts are added; one larger than its asset in the JLP is said, not reduced. What signing
 * changes is shown before the first signature, as on every form that signs.
 */
function Rebalancing({
  funds,
  wallet,
  go,
}: {
  readonly funds: Funds;
  readonly wallet: Address;
  readonly go: Go;
}) {
  const i18n = useI18n();
  const { model, positions, address } = funds.reading;
  const plan = useMemo(() => rebalanceFor(funds), [funds]);
  const adds = useMemo(() => ASSETS.filter((asset) => plan.add[asset] > 0n), [plan]);
  // The shorts to sign as they were when the screen opened: one signed whole leaves `adds` at
  // the next reading, and the place in the steps mustn't shift onto the one after it.
  const [steps] = useState(adds);
  // What signing changes, as last shown: once the last short is signed the reading lacks
  // nothing, and the owner should see the steps' end, not "nothing to add".
  const shown = useRef<ReturnType<typeof stateFor>>(null);
  if (funds.kamino === null || funds.phoenix === null) {
    return (
      <Card title={i18n.t("strategy.rebalance.title")}>
        <p>{i18n.t("funds.noVenue.body")}</p>
        <div className="actions">
          <Button onClick={() => go({ screen: "new" })}>{i18n.t("create.resume.button")}</Button>
        </div>
      </Card>
    );
  }
  const before = stateFor(funds, model);
  if (before === null) {
    return (
      <Card title={i18n.t("strategy.rebalance.empty.title")}>
        <p>{i18n.t("strategy.rebalance.empty.body")}</p>
        <p className="card-links">
          <RouteLink
            className="button button-primary"
            to={{ screen: "account", account: address, page: "strategy" }}
            go={go}
          >
            {i18n.t("strategy.hedgedJlp.open.button")}
          </RouteLink>
        </p>
      </Card>
    );
  }
  const share = (account: Account) => {
    const ratio = hedgeRatio(account, positions.jlp, positions.prices);
    return ratio === null ? null : i18n.bps(Number(ratio), { fractionDigits: 0 });
  };
  const now = share(model);
  const list = (assets: readonly Asset[]) =>
    new Intl.ListFormat(i18n.locale, { type: "conjunction" }).format(assets.map(symbolOf));
  const live =
    adds.length === 0 ? null : stateFor(funds, rebalanced(model, plan, positions.prices));
  if (live !== null) {
    shown.current = live;
  }
  const after = steps.length > 0 ? shown.current : live;
  // The JLP that would even out an oversized short: in the JLP's base units (9 places), up to
  // a whole JLP, then in the form's units (6 places).
  const toMatch =
    ((jlpToMatch(model, positions.jlp, plan.over) + 999_999_999n) / 1_000_000_000n) * 1_000_000n;
  const matchJlp = i18n.token(toMatch, DECIMALS, { symbol: "JLP", maxFractionDigits: 0 });
  const warnings = (
    <>
      {plan.unhedgeable.length > 0 ? (
        <StatusLine tone="warning">
          {i18n.t("strategy.rebalance.unpinned", { assets: list(plan.unhedgeable) })}
        </StatusLine>
      ) : null}
      {plan.over.length > 0 ? (
        <>
          <StatusLine tone="warning">
            {i18n.t("strategy.rebalance.over", { assets: list(plan.over) })}
          </StatusLine>
          {/* The diagnosis, then the two ways out. */}
          <p>
            {i18n.t("strategy.rebalance.over.fix", {
              jlp: matchJlp,
              value: i18n.usd(jlpWorth(funds, toMatch), { precision: "whole" }),
            })}
          </p>
          <p className="card-links">
            {/* The form opens with the amount the advice names, to Kamino as collateral: the
                first step, a button above the shorts' own. */}
            <RouteLink
              className="button button-regular"
              to={{
                screen: "account",
                account: address,
                page: "deposit",
                amount: String(toMatch / 1_000_000n),
              }}
              go={go}
            >
              {i18n.t("strategy.rebalance.over.link", { jlp: matchJlp })}
            </RouteLink>
            <RouteLink to={{ screen: "account", account: address, page: "close" }} go={go}>
              {i18n.t("closeAll.title")}
            </RouteLink>
          </p>
        </>
      ) : null}
    </>
  );
  if (after === null) {
    return (
      <div className="check-found">
        <Card title={i18n.t("money.hedge.title")}>
          {now === null ? null : <p>{i18n.t("strategy.rebalance.share", { share: now })}</p>}
          <p>{i18n.t("strategy.rebalance.none")}</p>
          {warnings}
        </Card>
      </div>
    );
  }
  // The shorts that grow, first: what is signed; then what they do to the account.
  const shortRows = adds.map((asset): ChangeRow => {
    const symbol = symbolOf(asset);
    const held = -model.positions[asset].size;
    const sized = (size: bigint) =>
      i18n.t("strategy.rebalance.short.value", {
        amount: i18n.token(size, 9, { symbol }),
        value: i18n.usd(worth(size, funds, asset)),
      });
    return {
      id: `short.${asset}`,
      label: i18n.t("preview.row.short", { asset: symbol }),
      before: held > 0n ? sized(held) : i18n.t("preview.none"),
      after: sized(plan.target[asset]),
      worse: false,
    };
  });
  const change = stateChange(before, after, funds.settings.mode, i18n);
  // Each short is a market sell: what slippage can cost at most, on what is added.
  const slippage = slippageOf(funds);
  const trade = adds.reduce(
    (sum, asset) => sum + (worth(plan.add[asset], funds, asset) * BigInt(slippage)) / 10_000n,
    0n,
  );
  const shortBody = i18n.t("strategy.step.short.body", {
    slippage: i18n.bps(slippage, { fractionDigits: 1 }),
  });
  const level = after.account.phoenix.marginLevel;
  const { decision } = after;
  const protecting = funds.settings.mode === "protect";
  const below = level !== null && level < funds.settings.trading.min;
  const margin = {
    level: level === null ? "" : i18n.bps(level),
    min: i18n.bps(funds.settings.trading.min),
  };
  return (
    <Run
      steps={steps.map((asset) => ({
        id: asset,
        label: shortLabel(plan, asset, i18n),
        body: shortBody,
        // The whole short: what Phoenix holds already is not asked for again.
        build: () => shortInstructions(funds, wallet, asset, plan.target[asset]),
        verify: async () => (await shortLeft(funds, wallet, asset, plan.target[asset])).left === 0n,
        uncross: () => uncrossInstructions(funds, asset),
      }))}
      wallet={wallet}
      note={i18n.t("strategy.rebalance.resume.note")}
      again={i18n.t("strategy.rebalance.again.note")}
      outcome={
        <>
          <Preview
            change={{ ...change, rows: [...shortRows, ...change.rows] }}
            fees={i18n.t("strategy.rebalance.fees", {
              amount: i18n.usd(FEE_BOUND),
              slippage: i18n.bps(slippage, { fractionDigits: 1 }),
              trade: i18n.usd(trade, { rounding: "awayFromZero", precision: "whole" }),
            })}
          />
          {!below ? null : decision.kind === "topUpTrading" && protecting ? (
            <StatusLine tone="warning">
              {i18n.t("strategy.rebalance.topUp.note", {
                ...margin,
                amount: i18n.usd(decision.amount, { rounding: "awayFromZero", precision: "whole" }),
              })}
            </StatusLine>
          ) : decision.kind === "reduceTrading" && protecting ? (
            <StatusLine tone="critical">{i18n.t("strategy.rebalance.cut.note", margin)}</StatusLine>
          ) : (
            <StatusLine tone="warning">
              {i18n.t("strategy.rebalance.belowMin.note", margin)}
            </StatusLine>
          )}
        </>
      }
      done={(landed) => (
        <Finished
          title={i18n.t("strategy.rebalance.result.title")}
          body={i18n.t("strategy.rebalance.result.body")}
          account={address}
          go={go}
          landed={landed}
        />
      )}
    >
      {now === null ? null : (
        <p className="lead">
          {i18n.t("strategy.rebalance.share", { share: now })}{" "}
          {i18n.t("strategy.rebalance.after", {
            share: share(rebalanced(model, plan, positions.prices)) ?? "",
          })}
        </p>
      )}
      {warnings}
    </Run>
  );
}

function shortLabel(plan: Rebalance, asset: Asset, i18n: ReturnType<typeof useI18n>): string {
  return i18n.t("strategy.step.short.label", {
    amount: i18n.token(plan.add[asset], 9, { symbol: symbolOf(asset) }),
  });
}

function StepCard({
  step,
  number,
  wallet,
  done,
  onLanded,
  focus,
}: {
  readonly step: OpenStep;
  /** Its place in the steps, from 1; `null` for the only one. */
  readonly number: number | null;
  readonly wallet: Address;
  readonly done: () => void;
  /** Called with each of the step's transactions that landed: a short may take two. */
  readonly onLanded: (signature: string) => void;
  /** Whether focus comes to the step when it shows. */
  readonly focus: boolean;
}) {
  const i18n = useI18n();
  const { state, send, confirmed } = useTransaction();
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Whether Phoenix filled only part of the step's order, once its transaction landed. */
  const [landed, setLanded] = useState<"no" | "part">("no");
  // Clearing a crossed book: its block stays, busy, until the transaction ends.
  const [uncrossing, setUncrossing] = useState(false);
  const announce = useAnnounce();
  const signId = useId();
  // Each step takes the place of the button that signed the one before: focus comes here.
  const headingId = useFocusedHeading(focus);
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
        if (confirmed.current !== undefined) {
          onLanded(confirmed.current);
        }
        // Confirmed whole, the step is done: the next one asks at once, no "Continue" between.
        if ((await step.verify?.()) === false) {
          setLanded("part");
          // "Confirmed" was read out a moment ago: the order is not whole, and that is said too.
          announce(i18n.t("strategy.step.partial.body"));
        } else {
          done();
        }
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
  const crossed = uncross !== undefined && (uncrossing || state.problem?.kind === "compute");
  const body = (
    <>
      {landed === "part" ? (
        <StatusLine tone="warning">{i18n.t("strategy.step.partial.body")}</StatusLine>
      ) : null}
      <div className="actions">
        <Button
          id={signId}
          variant="primary"
          busy={state.busy || preparing}
          onClick={() => void sign()}
        >
          {number === null
            ? step.label
            : i18n.t("strategy.step.sign.button", { number: String(number) })}
        </Button>
      </div>
      {/* A part filled isn't "Confirmed": the warning above says what it is. */}
      {landed === "part" ? null : <TxStatus phase={state.phase} />}
      <SigningNote state={state} />
      {state.phase === "confirmed" ? null : <TxLink signature={state.signature} />}
      {crossed ? (
        <>
          <StatusLine tone="warning">{i18n.t("strategy.short.crossed.body")}</StatusLine>
          <div className="actions">
            <Button
              busy={state.busy}
              onClick={() => {
                setUncrossing(true);
                void send(wallet, uncross()).finally(() => {
                  setUncrossing(false);
                  // The book is clear: the step's own button is what to press next.
                  document.getElementById(signId)?.focus();
                });
              }}
            >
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
    </>
  );
  // The only step is the form's own button, under what it changes.
  return number === null ? (
    <div className="owner-form-send">
      {step.body === undefined ? null : <p className="note">{step.body}</p>}
      {body}
    </div>
  ) : (
    <Card title={step.label} className="card-strategy-step" headingId={headingId}>
      {step.body === undefined ? null : <p>{step.body}</p>}
      {body}
    </Card>
  );
}

/**
 * What `has` lacks of `wanted`, both in millionths of USDC: nothing within a hundredth of it,
 * which prices moving between two readings of a resumed opening account for.
 */
function lacking(wanted: bigint, has: bigint): bigint {
  const left = wanted - has;
  return left * 100n <= wanted ? 0n : left;
}
