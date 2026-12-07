/**
 * «Проверь кошелёк» (`docs/ux/information-architecture.md`): the home page, with what the
 * product is and the address field, and the result. Read-only: it needs no wallet and no Ballast program. Its last card leads
 * on to creating an account.
 */

import { loadBallastMath } from "@ballast/math";
import { BALLAST_PROGRAM_ADDRESS, type KaminoHolding, type WalletCheck } from "@ballast/sdk";
import {
  type CrashEvent,
  type CrashTest,
  crashTest,
  HEDGED_JLP,
  type Headroom,
  KAMINO,
  max,
  netValue,
  RATES,
  type RiskMap,
} from "@ballast/sdk/risk";
import {
  Address,
  Button,
  bound,
  Card,
  ChangeTable,
  Disclosure,
  edgeLine,
  edgesOf,
  HeadroomCard,
  HeadroomChart,
  HealthBadge,
  headroomWords,
  type I18n,
  SEARCH_LIMIT,
  StatusLine,
  shortBound,
  signedBound,
  unsignedBound,
  useI18n,
} from "@ballast/ui";
import { isAddress, type Address as SolanaAddress } from "@solana/kit";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { EXAMPLE_CAPITAL, useAccount } from "../account.js";
import { EXAMPLE_JLP, useWalletCheck } from "../check.js";
import { useMine } from "../mine.js";
import { EXAMPLE, LIVE } from "../rpc.js";
import { REPOSITORY, RouteLink } from "../shell.js";
import { Flow } from "./Flow.js";
import { type Go, ReadError, Reading, Title } from "./parts.js";

/**
 * The home page, for a visitor who has thirty seconds and no wallet: what goes wrong and what
 * Crossfeed does about it, the example's numbers without it and with it, and the way to see
 * it happen. Then the drawing, the crash test's outcome, the example's headroom, how it is
 * used, the wallet check for those who have positions, and what there is to trust.
 */
export function Home({ go }: { readonly go: Go }) {
  const i18n = useI18n();
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const hintId = useId();
  const errorId = useId();
  const howId = useId();
  const checkId = useId();
  const trustId = useId();
  const test = useRally();
  const example = useAccount(EXAMPLE);
  const risk = example.status === "done" ? (example.account.state?.protect.risk ?? null) : null;
  const headroom = risk?.headroom ?? null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const wallet = text.trim();
    if (!isAddress(wallet)) {
      setInvalid(true);
      return;
    }
    go({ screen: "check", wallet });
  };

  return (
    <div className="landing">
      <section className="landing-hero">
        <div className="landing-pitch">
          <p className="eyebrow">{i18n.t("home.eyebrow")}</p>
          {/* What goes wrong, then what Crossfeed does about it: one heading, the answer lighter. */}
          <Title className="landing-title">
            {i18n.t("home.problem")} <span className="landing-answer">{i18n.t("home.answer")}</span>
          </Title>
          <p className="landing-lead">{i18n.t("home.lead")}</p>
          <div className="actions">
            <Button variant="primary" onClick={() => go({ screen: "crash-test" })}>
              {i18n.t("home.crashTest.button")}
            </Button>
            <Button onClick={() => go({ screen: "account", account: EXAMPLE })}>
              {i18n.t("account.demo.button")}
            </Button>
            {/* The wallet check is further down the page: its field takes the focus. */}
            <Button
              variant="quiet"
              onClick={() => {
                field.current?.scrollIntoView({ block: "center" });
                field.current?.focus({ preventScroll: true });
              }}
            >
              {i18n.t("check.yours.button")}
            </Button>
          </div>
        </div>
        <Facts headroom={headroom} test={test} />
      </section>
      <Flow />
      <Proof go={go} test={test} />
      <ExampleFigure risk={risk} />
      <section className="home-section" aria-labelledby={howId}>
        <h2 id={howId} className="section-title">
          {i18n.t("home.how.title")}
        </h2>
        {/* The list numbers its steps for a screen reader; the figures are for the eye. */}
        <ol className="claims">
          {STEPS.map((step, index) => (
            <li key={step} className="claim">
              <p className="label" aria-hidden="true">
                {String(index + 1).padStart(2, "0")}
              </p>
              <h3 className="claim-title">{i18n.t(`home.step.${step}.title`)}</h3>
              <p>{i18n.t(`home.step.${step}.body`)}</p>
            </li>
          ))}
        </ol>
      </section>
      <section className="landing-check" aria-labelledby={checkId}>
        <div className="proof-text">
          <h2 id={checkId} className="section-title">
            {i18n.t("home.check.title")}
          </h2>
          <p id={hintId}>{i18n.t("check.body")}</p>
        </div>
        <form className="landing-form" onSubmit={submit} noValidate>
          <label className="label" htmlFor={fieldId}>
            {i18n.t("check.title")}
          </label>
          <div className="landing-field">
            <input
              ref={field}
              id={fieldId}
              type="text"
              className={`field check-field${invalid ? " is-invalid" : ""}`}
              autoComplete="off"
              spellCheck={false}
              placeholder={i18n.t("check.address.label")}
              value={text}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? `${errorId} ${hintId}` : hintId}
              onChange={(event) => {
                setText(event.target.value);
                setInvalid(false);
              }}
            />
            <Button variant="primary" type="submit" onClick={() => {}}>
              {i18n.t("check.submit.button")}
            </Button>
          </div>
          {invalid ? (
            <p id={errorId} className="field-error tone-critical" role="alert">
              {i18n.t("check.address.invalid")}
            </p>
          ) : null}
          <div className="actions">
            <Button onClick={() => go({ screen: "crash-test" })}>
              {i18n.t("home.crashTest.button")}
            </Button>
          </div>
        </form>
      </section>
      <section className="home-section" aria-labelledby={trustId}>
        <h2 id={trustId} className="section-title">
          {i18n.t("home.trust.title")}
        </h2>
        {/* Statements, in no order: a list, unnumbered. */}
        <ul className="claims">
          {LIVE ? (
            <li className="claim">
              <h3 className="claim-title">{i18n.t("home.trust.live.title")}</h3>
              <p>{i18n.t("home.trust.live.body")}</p>
              <p className="help-address">{BALLAST_PROGRAM_ADDRESS}</p>
            </li>
          ) : null}
          <li className="claim">
            <h3 className="claim-title">{i18n.t("home.claim.noPool.title")}</h3>
            <p>{i18n.t("home.claim.noPool.body")}</p>
          </li>
          <li className="claim">
            <h3 className="claim-title">{i18n.t("home.trust.fee.title")}</h3>
            <p>{i18n.t("home.trust.fee.body")}</p>
          </li>
          <li className="claim">
            <h3 className="claim-title">{i18n.t("home.trust.code.title")}</h3>
            <p>{i18n.t("home.trust.code.body")}</p>
            <p>
              <a href={REPOSITORY} rel="noreferrer">
                {i18n.t("footer.code")}
              </a>
            </p>
          </li>
        </ul>
      </section>
    </div>
  );
}

const STEPS = ["deposit", "autopilot", "exit"] as const;

/**
 * The crash test's invented move, played on the model: the home page's numbers are counted
 * from the same run the crash test plays, never written by hand. `null` until it is counted;
 * the page is whole without it.
 */
function useRally(): CrashTest | null {
  const [test, setTest] = useState<CrashTest | null>(null);
  useEffect(() => {
    let live = true;
    loadBallastMath().then(
      (math) => live && setTest(crashTest("rally", math)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  return test;
}

/** What `account` of the crash test is worth when it ends, and what both began with. */
function leftOf(test: CrashTest, account: CrashEvent["account"]) {
  const first = test.frames[0];
  const last = test.frames.at(-1);
  return first === undefined || last === undefined
    ? null
    : {
        start: netValue(first[account], test.jlp, first.prices),
        left: netValue(last[account], test.jlp, last.prices),
      };
}

/**
 * The product in three rows: the example portfolio without Crossfeed and with it. How far
 * crypto can rise and fall before a venue liquidates or the autopilot runs out of money to
 * move, and what the crash test's move leaves of it. A dash stands for a number until the
 * model has counted it, so nothing under the table moves when it does.
 */
function Facts({
  headroom,
  test,
}: {
  readonly headroom: Headroom | null;
  readonly test: CrashTest | null;
}) {
  const i18n = useI18n();
  const move = (value: number | null | undefined, direction: 1 | -1) =>
    value === undefined ? null : shortBound(bound(value, direction), i18n);
  const left = (account: CrashEvent["account"]) => {
    const worth = test === null ? null : leftOf(test, account);
    return worth === null ? null : i18n.usd(worth.left, { precision: "whole" });
  };
  const rows = [
    [i18n.t("home.facts.rise.label"), move(headroom?.phoenix, 1), move(headroom?.up, 1)],
    [i18n.t("home.facts.fall.label"), move(headroom?.kamino, -1), move(headroom?.down, -1)],
    [
      i18n.t("home.facts.left.label", { capital: i18n.usd(EXAMPLE_CAPITAL) }),
      left("plain"),
      left("guarded"),
    ],
  ] as const;
  return (
    <div className="facts">
      <table className="data-table facts-table">
        <caption className="visually-hidden">{i18n.t("home.facts.caption")}</caption>
        <thead>
          <tr>
            <td />
            <th scope="col">{i18n.t("crashTest.pair.plain")}</th>
            <th scope="col">{i18n.t("crashTest.pair.guarded")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, without, withIt]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td className="number">{without ?? "—"}</td>
              <td className="number is-with">{withIt ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="note">
        {i18n.t("home.facts.note", {
          strategy: i18n.t("strategy.hedgedJlp.name"),
          capital: i18n.usd(EXAMPLE_CAPITAL),
        })}
      </p>
    </div>
  );
}

/** `/check`: the wallet check on a screen of its own, apart from the landing. */
export function CheckStart({ go }: { readonly go: Go }) {
  const i18n = useI18n();
  const [text, setText] = useState("");
  // What is wrong with the address: nothing typed yet, or not an address.
  const [problem, setProblem] = useState<"empty" | "invalid" | null>(null);
  const invalid = problem !== null;
  const field = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const hintId = useId();
  const errorId = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const wallet = text.trim();
    if (!isAddress(wallet)) {
      setProblem(wallet === "" ? "empty" : "invalid");
      // The field is where the fix goes.
      field.current?.focus();
      return;
    }
    go({ screen: "check", wallet });
  };
  return (
    <div className="screen-text check-start">
      <Title>{i18n.t("nav.check")}</Title>
      <p className="lead">{i18n.t("walletCheck.lead")}</p>
      <form className="look-form" onSubmit={submit} noValidate>
        <label htmlFor={fieldId}>{i18n.t("walletCheck.address.label")}</label>
        <div className="look-field">
          <input
            ref={field}
            id={fieldId}
            type="text"
            className={`field look-address${invalid ? " is-invalid" : ""}`}
            autoComplete="off"
            spellCheck={false}
            value={text}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? `${errorId} ${hintId}` : hintId}
            onChange={(event) => {
              setText(event.target.value);
              setProblem(null);
            }}
          />
          <Button variant="primary" type="submit" onClick={() => {}}>
            {i18n.t("walletCheck.submit.button")}
          </Button>
        </div>
        {invalid ? (
          <p id={errorId} className="field-error tone-critical" role="alert">
            {i18n.t(
              problem === "empty" ? "walletCheck.address.empty" : "walletCheck.address.invalid",
            )}
          </p>
        ) : null}
        <p id={hintId} className="note">
          {i18n.t("check.address.hint")}
        </p>
      </form>
      <p>
        <RouteLink to={{ screen: "check", wallet: EXAMPLE }} go={go}>
          {i18n.t("walletCheck.example.link")}
        </RouteLink>
      </p>
    </div>
  );
}

/**
 * The crash test in two lines: what the model's invented move does to each of the two
 * accounts, and what it leaves of each. Counted from the same run the crash test plays.
 */
function Proof({ go, test }: { readonly go: Go; readonly test: CrashTest | null }) {
  const i18n = useI18n();
  const outcome = (account: CrashEvent["account"]) => {
    const events = test?.events.filter((event) => event.account === account) ?? [];
    const liquidated = events.find((event) => event.event.kind.endsWith("Liquidation"));
    const moves = events.filter((event) => event.event.kind === "acted").length;
    const worth = test === null ? null : leftOf(test, account);
    return {
      verdict:
        liquidated === undefined
          ? i18n.t("home.proof.kept")
          : i18n.t("home.proof.liquidated", {
              period: i18n.duration(liquidated.minute * 60_000),
            }),
      failed: liquidated !== undefined,
      notes: [
        worth === null
          ? null
          : i18n.t("home.proof.left", {
              left: i18n.usd(worth.left, { precision: "whole" }),
              start: i18n.usd(worth.start, { precision: "whole" }),
            }),
        moves === 0 ? null : i18n.t("home.proof.moves", { count: moves }),
      ].filter((note) => note !== null),
    };
  };
  return (
    <section className="proof">
      <div className="proof-text">
        <p className="label">{i18n.t("crashTest.title")}</p>
        <h2 className="section-title">{i18n.t("crashTest.scenario.rally")}</h2>
        <p>{i18n.t("home.crashTest.body")}</p>
        <div className="actions">
          <Button onClick={() => go({ screen: "crash-test" })}>
            {i18n.t("home.crashTest.button")}
          </Button>
        </div>
      </div>
      {test === null ? null : (
        <dl className="proof-results">
          {(["plain", "guarded"] as const).map((account) => {
            const { verdict, failed, notes } = outcome(account);
            return (
              <div key={account} className={`proof-result${failed ? " is-failed" : ""}`}>
                <dt className="label">{i18n.t(`crashTest.${account}.title`)}</dt>
                <dd>
                  <StatusLine tone={failed ? "critical" : "good"}>{verdict}</StatusLine>
                  {notes.length === 0 ? null : <p className="note">{notes.join(" · ")}</p>}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </section>
  );
}

/**
 * The example account's headroom, the overview's figure in short: the product at a glance.
 * The two figures and what they are an example of, and beside them the same portfolio with
 * Crossfeed and on each venue alone.
 */
function ExampleFigure({ risk }: { readonly risk: RiskMap | null }) {
  const i18n = useI18n();
  const titleId = useId();
  if (risk === null) {
    return null;
  }
  const { headroom } = risk;
  const words = headroomWords(headroom, i18n);
  // As the example account says it: past an edge the autopilot cuts the hedge, which a dot
  // (liquidation) must not suggest.
  const edges = edgesOf(risk, "protect", i18n);
  const cut = edges.some((edge) => edge.past === "reduceTrading");
  return (
    <section className="landing-example" aria-labelledby={titleId}>
      <div className="landing-example-figure">
        <h2 id={titleId} className="label">
          {i18n.t("home.example.title")}
        </h2>
        {/* The problem first: where each venue alone liquidates; then the same with Crossfeed. */}
        <p className="landing-example-compare">{words.compare}</p>
        <p className="hero" aria-hidden="true">
          <span className="hero-part">
            <span className="hero-label">{i18n.t("headroom.fall.label")}</span>
            <span className="nowrap">{words.fall}</span>
          </span>
          <span className="hero-part">
            <span className="hero-label">{i18n.t("headroom.rise.label")}</span>
            <span className="nowrap">{words.rise}</span>
          </span>
        </p>
        {edges.map((edge) => (
          <p key={edge.side} className="headroom-summary">
            {edgeLine(edge, i18n)}
          </p>
        ))}
        <p className="note">
          {i18n.t("home.example.caption", {
            strategy: i18n.t("strategy.hedgedJlp.name"),
            capital: i18n.usd(EXAMPLE_CAPITAL),
          })}
        </p>
      </div>
      <div className="landing-example-chart">
        <HeadroomChart
          headroom={headroom}
          marker={null}
          stale={false}
          cut={edges
            .filter((edge) => edge.past === "reduceTrading")
            .map((edge) => (edge.side === "fall" ? "left" : "right"))}
        />
        <p className="note headroom-legend">
          {i18n.t(cut ? "headroom.legend.cut" : "headroom.legend")}
        </p>
      </div>
    </section>
  );
}

export function CheckResult({
  wallet,
  go,
}: {
  readonly wallet: SolanaAddress | typeof EXAMPLE;
  readonly go: Go;
}) {
  const i18n = useI18n();
  const [attempt, setAttempt] = useState(0);
  const account = useMine(wallet === EXAMPLE ? null : wallet);
  return (
    <>
      <Title>{i18n.t("check.result.title")}</Title>
      {wallet === EXAMPLE ? (
        <p className="screen-text">{i18n.t("check.demo.note", { jlp: i18n.usd(EXAMPLE_JLP) })}</p>
      ) : (
        <Address address={wallet} label={i18n.t("check.address.label")} />
      )}
      {account === null ? null : (
        // What the account holds isn't the wallet's: the check would read it as empty.
        <Card title={i18n.t("check.owns.title")} className="screen-text">
          <p>{i18n.t("check.owns.body")}</p>
          <div className="actions">
            <Button variant="primary" onClick={() => go({ screen: "account", account })}>
              {i18n.t("check.owns.button")}
            </Button>
          </div>
        </Card>
      )}
      <Checked
        key={attempt}
        wallet={wallet}
        go={go}
        retry={() => setAttempt((n) => n + 1)}
        owns={account !== null}
      />
    </>
  );
}

function Checked({
  wallet,
  go,
  retry,
  owns,
}: {
  readonly wallet: SolanaAddress | typeof EXAMPLE;
  readonly go: Go;
  readonly retry: () => void;
  /** The wallet owns a Crossfeed account: it isn't offered to create one. */
  readonly owns: boolean;
}) {
  const i18n = useI18n();
  const state = useWalletCheck(wallet);
  if (state.status === "loading") {
    return <Reading>{i18n.t("check.loading")}</Reading>;
  }
  if (state.status === "error") {
    return (
      <ReadError retry={retry}>
        <RouteLink className="button button-regular" to={{ screen: "wallet-check" }} go={go}>
          {i18n.t("check.another.button")}
        </RouteLink>
      </ReadError>
    );
  }
  return <Found check={state.check} go={go} example={wallet === EXAMPLE} owns={owns} />;
}

function Found({
  check,
  go,
  example,
  owns,
}: {
  readonly check: WalletCheck;
  readonly go: Go;
  readonly example: boolean;
  readonly owns: boolean;
}) {
  const i18n = useI18n();
  const { kamino, phoenix } = check.positions;
  const trading = phoenix.subaccounts.filter((sub) => sub.positions.length > 0);
  if (kamino.length === 0 && trading.length === 0) {
    // Not a dead end: an account, another wallet, or what an account looks like.
    return (
      <Card title={i18n.t("check.empty.title")}>
        <p>{i18n.t("check.empty.body")}</p>
        <div className="actions">
          {owns ? null : (
            <Button variant="primary" onClick={() => go({ screen: "new" })}>
              {i18n.t("check.create.button")}
            </Button>
          )}
          <RouteLink className="button button-regular" to={{ screen: "wallet-check" }} go={go}>
            {i18n.t("check.another.button")}
          </RouteLink>
          <RouteLink
            className="button button-quiet"
            to={{ screen: "account", account: EXAMPLE }}
            go={go}
          >
            {i18n.t("account.demo.button")}
          </RouteLink>
        </div>
      </Card>
    );
  }
  return (
    <div className="check-found screen-text">
      <CheckVerdict check={check} />
      {kamino.map((holding, i) => (
        <KaminoCard key={holding.address} holding={holding} alone={check.kaminoAlone[i] ?? null} />
      ))}
      {trading.length > 0 ? <PhoenixCard check={check} /> : null}
      <BallastCard check={check} go={go} example={example} owns={owns} />
    </div>
  );
}

/**
 * The check in two lines, before its cards: where a venue liquidates the wallet today, and
 * where one would with Crossfeed. Nothing where there is no estimate to set beside today.
 */
function CheckVerdict({ check }: { readonly check: WalletCheck }) {
  const i18n = useI18n();
  const estimate = check.withBallast;
  if (estimate === null) {
    return null;
  }
  const lines = (fall: number | null, rise: number | null) => {
    const said = [
      fall === null
        ? null
        : i18n.t("check.verdict.fall", { move: unsignedBound(bound(fall, -1), i18n) }),
      rise === null
        ? null
        : i18n.t("check.verdict.rise", { move: unsignedBound(bound(rise, 1), i18n) }),
    ].filter((line) => line !== null);
    return {
      safe: said.length === 0,
      said: said.length === 0 ? [i18n.t("check.verdict.none", { limit: withinLimit(i18n) })] : said,
    };
  };
  const sides = [
    ["check.table.today", lines(check.kaminoAlone[0] ?? null, check.phoenixAlone)],
    [
      "check.table.with",
      lines(liquidatesWith(estimate.risk, -1), liquidatesWith(estimate.risk, 1)),
    ],
  ] as const;
  return (
    <section className="check-short" aria-label={i18n.t("check.verdict.label")}>
      <dl className="proof-results">
        {sides.map(([label, { safe, said }]) => (
          <div key={label} className="proof-result">
            <dt className="label">{i18n.t(label)}</dt>
            <dd>
              {said.map((line) => (
                <StatusLine key={line} tone={safe ? "good" : "critical"}>
                  {line}
                </StatusLine>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function KaminoCard({
  holding,
  alone,
}: {
  readonly holding: KaminoHolding;
  readonly alone: number | null;
}) {
  const i18n = useI18n();
  // Debt load is the debt as a share of the debt at which Kamino liquidates, as on every
  // other screen; the loan-to-value beside it is the debt as a share of the collateral.
  const ltv =
    holding.collateralValue === 0n
      ? null
      : Number((holding.debt * 10_000n) / holding.collateralValue);
  const load = ltv === null ? null : Math.floor((ltv * 10_000) / Number(KAMINO.liquidationLtv));
  // Health in the words of every other screen: past the trigger of the strategy's defaults, it
  // needs attention.
  const { trigger } = HEDGED_JLP.settings.lending;
  const health =
    load === null ? null : load >= 10_000 ? "liquidating" : load > trigger ? "watch" : "ok";
  return (
    <Card
      title={i18n.t("check.kamino.title")}
      action={health === null ? undefined : <HealthBadge level={health} size="card" />}
    >
      <dl className="rows">
        <Row label={i18n.t("money.collateral")} value={i18n.usd(holding.collateralValue)} />
        <Row label={i18n.t("money.debt")} value={i18n.usd(holding.debt)} />
        {load === null ? null : (
          <Row label={i18n.t("venue.debtLoad.label")} value={i18n.bps(load)} />
        )}
      </dl>
      {load === null || ltv === null ? null : (
        <>
          {/* The scale of the figure above, where it is read; the other measure behind it. */}
          <p className="note">{i18n.t("check.kamino.load.note", { trigger: i18n.bps(trigger) })}</p>
          <Disclosure>
            <dl className="rows">
              <Row label={i18n.t("check.kamino.ltv.label")} value={i18n.bps(ltv)} />
            </dl>
          </Disclosure>
        </>
      )}
      {holding.jlp === null ? null : (
        <p className="check-verdict">
          <span>{i18n.t("check.kamino.today.label")}: </span>
          {/* In the units of Crossfeed's headroom beside it: how far crypto can fall. */}
          <strong>
            {alone === null
              ? i18n.t("check.today.none", { limit: withinLimit(i18n) })
              : i18n.t("check.kamino.today.fall", {
                  move: unsignedBound(bound(alone, -1), i18n),
                })}
          </strong>
        </p>
      )}
    </Card>
  );
}

function PhoenixCard({ check }: { readonly check: WalletCheck }) {
  const i18n = useI18n();
  const { phoenix, markets } = check.positions;
  return (
    <Card title={i18n.t("venue.phoenix")}>
      <dl className="rows">
        {phoenix.subaccounts.map((sub) =>
          sub.positions.map((position) => {
            const decimals = markets.get(position.symbol)?.baseLotsDecimals ?? 0;
            const name = sub.index === 0 ? position.symbol : `${position.symbol} #${sub.index}`;
            return (
              <div key={`${sub.index}-${position.symbol}`} className="row">
                <dt>
                  {name} {i18n.token(position.baseLots, decimals)}
                </dt>
                <dd className="number">
                  {i18n.t("check.phoenix.entry", { price: i18n.usd(position.entryPrice) })}
                  {" · "}
                  {position.liquidationPrice === null
                    ? i18n.t("check.phoenix.liquidationPrice.none")
                    : i18n.t("check.phoenix.liquidationPrice", {
                        price: i18n.usd(position.liquidationPrice),
                      })}
                </dd>
              </div>
            );
          }),
        )}
        {phoenix.subaccounts
          .filter((sub) => sub.index === 0)
          .map((sub) => (
            <Row key="margin" label={i18n.t("money.margin")} value={i18n.usd(sub.collateral)} />
          ))}
      </dl>
      {check.unsupported.length > 0 ? (
        <p className="note">{i18n.t("check.phoenix.unsupported")}</p>
      ) : (
        <p className="check-verdict">
          <span>{i18n.t("check.phoenix.today.label")}: </span>
          <strong>
            {check.phoenixAlone === null
              ? i18n.t("check.today.none", { limit: withinLimit(i18n) })
              : i18n.t("check.phoenix.today.rise", {
                  move: unsignedBound(bound(check.phoenixAlone, 1), i18n),
                })}
          </strong>
        </p>
      )}
    </Card>
  );
}

function BallastCard({
  check,
  go,
  example,
  owns,
}: {
  readonly check: WalletCheck;
  readonly go: Go;
  readonly example: boolean;
  readonly owns: boolean;
}) {
  const i18n = useI18n();
  const estimate = check.withBallast;
  if (estimate === null) {
    return (
      <Card title={i18n.t("headroom.withBallast")}>
        <p>{i18n.t("check.result.noLending")}</p>
        {/* Not a dead end: the strategy opens from JLP in the wallet, or see what it looks like. */}
        <div className="actions">
          {owns ? null : (
            <Button variant="primary" onClick={() => go({ screen: "new" })}>
              {i18n.t("check.create.button")}
            </Button>
          )}
          <Button onClick={() => go({ screen: "account", account: EXAMPLE })}>
            {i18n.t("account.demo.button")}
          </Button>
        </div>
      </Card>
    );
  }
  const capital = i18n.usd(estimate.capital);
  const jlp = i18n.usd(estimate.jlp);
  const { replay } = estimate;
  const today = bound(check.kaminoAlone[0] ?? null, -1);
  // With no position on Phoenix the wallet never liquidates on a rise: an arrow to the edge.
  const noShorts =
    check.unsupported.length === 0 &&
    check.positions.phoenix.subaccounts.every((sub) => sub.positions.length === 0);
  const todayUp = noShorts ? null : bound(check.phoenixAlone, 1);
  // The hedge's margin is borrowed too: the debt beyond what bought the JLP (none at 1×).
  const margin = estimate.debt - max(estimate.jlp - estimate.capital, 0n);
  // Where the autopilot starts closing part of the hedge, if that comes before a liquidation:
  // the move the card's headline names.
  const cut =
    estimate.risk.headroom.up !== null &&
    estimate.risk.headroom.up !== liquidatesWith(estimate.risk, 1)
      ? estimate.risk.headroom.up
      : null;
  // A year at the example rates, as the account's yield counts it: the change is either way.
  const income = estimate.income;
  const change = income.withBallast - income.today;
  // The same to a dollar: a hedge held by hand earns what the account's does.
  const earned = i18n.usd(income.withBallast, { precision: "whole" });
  const same = i18n.usd(income.today, { precision: "whole" }) === earned;
  const fall = i18n.bps(-estimate.fall.move, { fractionDigits: 0 });
  const worth = (value: bigint | null) =>
    value === null
      ? i18n.t("check.table.value.liquidated")
      : i18n.t("check.table.value.value", { amount: i18n.usd(value, { precision: "whole" }) });
  return (
    <HeadroomCard
      risk={estimate.risk}
      mode="protect"
      stale={false}
      acting={false}
      title={i18n.t("check.result.withBallast.title")}
      alone="noAutopilot"
      today={{ down: today, up: todayUp }}
      estimate={i18n.t("check.result.estimate.note")}
      actions={
        // Seen the example's check, the next step is what such an account looks like, which
        // leads to one's own; then one's own wallet. Seen one's own, an account.
        example ? (
          <>
            <Button variant="primary" onClick={() => go({ screen: "account", account: EXAMPLE })}>
              {i18n.t("account.demo.button")}
            </Button>
            <RouteLink className="button button-regular" to={{ screen: "wallet-check" }} go={go}>
              {i18n.t("check.yours.button")}
            </RouteLink>
          </>
        ) : (
          <>
            {owns ? null : (
              <Button variant="primary" onClick={() => go({ screen: "new" })}>
                {i18n.t("check.create.button")}
              </Button>
            )}
            <Button onClick={() => go({ screen: "account", account: EXAMPLE })}>
              {i18n.t("account.demo.button")}
            </Button>
            <RouteLink className="button button-quiet" to={{ screen: "wallet-check" }} go={go}>
              {i18n.t("check.another.button")}
            </RouteLink>
          </>
        )
      }
      {...(example ? {} : { actionsNote: i18n.t("check.create.untouched.note") })}
      compare={
        <>
          {/* Like for like: where each venue liquidates, today and with Crossfeed. */}
          <h3 className="subheading">{i18n.t("check.table.title")}</h3>
          <ChangeTable
            before={i18n.t("check.table.today")}
            after={i18n.t("check.table.with")}
            marked={() => false}
            rows={[
              {
                id: "fall",
                label: i18n.t("check.table.fall.label"),
                before: liquidationMove(check.kaminoAlone[0] ?? null, -1, i18n),
                after: liquidationMove(liquidatesWith(estimate.risk, -1), -1, i18n),
                worse: false,
              },
              {
                id: "rise",
                label: i18n.t("check.table.rise.label"),
                before: noShorts
                  ? i18n.t("headroom.table.noLiquidation")
                  : liquidationMove(check.phoenixAlone, 1, i18n),
                after: liquidationMove(liquidatesWith(estimate.risk, 1), 1, i18n),
                worse: false,
              },
              ...(cut === null
                ? []
                : [
                    {
                      id: "cut",
                      label: i18n.t("check.table.cut.label"),
                      before: i18n.t("preview.none"),
                      after: signedBound(bound(cut, 1), i18n),
                      worse: false,
                    },
                  ]),
              {
                id: "value",
                label: i18n.t("check.table.value.label", { fall }),
                before: worth(estimate.fall.today),
                after: worth(estimate.fall.withBallast),
                worse: false,
              },
            ]}
          />
          {estimate.fall.withBallast === null ? null : (
            <p>
              {estimate.hedged && !estimate.reduced && check.phoenixAlone !== null
                ? i18n.t("check.result.hedge.kept", {
                    rise: unsignedBound(bound(check.phoenixAlone, 1), i18n),
                  })
                : i18n.t(
                    estimate.reduced ? "check.result.hedge.reduced" : "check.result.hedge.same",
                    {
                      capital,
                      fall,
                      unhedged: i18n.usd(estimate.fall.unhedged, { precision: "whole" }),
                      hedged: i18n.usd(estimate.fall.withBallast, { precision: "whole" }),
                    },
                  )}
            </p>
          )}
          {/* What the account holds and earns: for whoever wants the sums. */}
          <Disclosure>
            <ChangeTable
              before={i18n.t("check.table.today")}
              after={i18n.t("check.table.with")}
              marked={() => false}
              rows={[
                {
                  id: "jlp",
                  label: i18n.t("check.table.jlp.label"),
                  before: i18n.usd(estimate.walletJlp),
                  after: jlp,
                  worse: false,
                },
                {
                  id: "margin",
                  label: i18n.t("check.table.margin.label"),
                  before:
                    estimate.walletMargin === 0n
                      ? i18n.t("preview.none")
                      : i18n.usd(estimate.walletMargin),
                  after: i18n.usd(margin),
                  worse: false,
                },
                {
                  id: "loan",
                  label: i18n.t("check.table.loan.label"),
                  before: i18n.usd(estimate.walletDebt),
                  after: i18n.usd(estimate.debt),
                  worse: false,
                },
                // The sum of the rows above: the same money of one's own in both.
                {
                  id: "own",
                  label: i18n.t("check.table.own.label"),
                  before: capital,
                  after: capital,
                  worse: false,
                },
                {
                  id: "income",
                  label: i18n.t("check.table.income.label"),
                  before: i18n.t("check.table.income.today", {
                    amount: i18n.usd(income.today, { precision: "whole" }),
                  }),
                  after: same
                    ? i18n.t("check.table.income.same", { amount: earned })
                    : change < 0n
                      ? i18n.t("check.table.income.value", {
                          amount: earned,
                          less: i18n.usd(-change, { precision: "whole" }),
                        })
                      : i18n.t("check.table.income.more", {
                          amount: earned,
                          more: i18n.usd(change, { precision: "whole" }),
                        }),
                  worse: false,
                },
              ]}
            />
            <p className="note">
              {i18n.t("check.table.income.note", {
                jlpRate: i18n.bps(Number(RATES.jlp), { fractionDigits: 0 }),
                borrowRate: i18n.bps(Number(RATES.borrow), { fractionDigits: 1 }),
                fundingRate: i18n.bps(Number(RATES.funding), { fractionDigits: 0 }),
              })}
            </p>
          </Disclosure>
        </>
      }
      lead={
        <p>
          {estimate.reduced
            ? i18n.t("check.result.reduced", { capital })
            : estimate.hedged
              ? i18n.t("check.result.hedged", { jlp })
              : i18n.t("check.result.same", { capital, jlp })}
        </p>
      }
    >
      {/* Where that day would have liquidated the wallet, it is the card's point; where it
          wouldn't have, a fact among the others. */}
      {replay.alone ? (
        <p>
          <strong>
            {i18n.t(
              replay.withBallast
                ? "check.result.replay.liquidatedAnyway"
                : replay.hedgeOnly
                  ? "check.result.replay.liquidated"
                  : "check.result.replay.hedge",
            )}
          </strong>
        </p>
      ) : (
        <p className="note">{i18n.t("check.result.replay.survived")}</p>
      )}
    </HeadroomCard>
  );
}

/** With the autopilot acting: the first move on a side at which a venue still liquidates. */
function liquidatesWith(risk: RiskMap, direction: 1 | -1): number | null {
  const first = risk.whatIf
    .filter((point) => point.move * direction > 0 && point.liquidated.length > 0)
    .sort((a, b) => Math.abs(a.move) - Math.abs(b.move))[0];
  return first === undefined ? null : first.move;
}

/** How far the model looks either way, as words say it: "90%". */
const withinLimit = (i18n: I18n) => i18n.bps(SEARCH_LIMIT, { fractionDigits: 0 });

/** A liquidation move for a table's cell: "−18%", or "beyond −90%" as on the scale. */
/** Where a venue liquidates; past the scale, that it doesn't up to its edge, not "beyond". */
function liquidationMove(move: number | null, direction: 1 | -1, i18n: I18n): string {
  return move === null
    ? i18n.t("headroom.table.cut.none", { limit: signedBound(bound(null, direction), i18n) })
    : signedBound(bound(move, direction), i18n);
}

function Row({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="row">
      <dt>{label}</dt>
      <dd className="number">{value}</dd>
    </div>
  );
}
