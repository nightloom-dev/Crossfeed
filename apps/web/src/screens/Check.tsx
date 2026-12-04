/**
 * «Проверь кошелёк» (`docs/ux/information-architecture.md`): the home page, with what the
 * product is and the address field, and the result. Read-only: it needs no wallet and no Ballast program. Its last card leads
 * on to creating an account.
 */

import { loadBallastMath } from "@ballast/math";
import type { KaminoHolding, WalletCheck } from "@ballast/sdk";
import { type CrashTest, crashTest } from "@ballast/sdk/risk";
import {
  Address,
  Button,
  Card,
  HeadroomCard,
  HeadroomChart,
  headroomWords,
  type I18n,
  StatusLine,
  useI18n,
} from "@ballast/ui";
import { isAddress, type Address as SolanaAddress } from "@solana/kit";
import { type FormEvent, useEffect, useId, useState } from "react";
import { EXAMPLE_CAPITAL, useAccount } from "../account.js";
import { EXAMPLE_DEBT, EXAMPLE_JLP, useWalletCheck } from "../check.js";
import { EXAMPLE } from "../rpc.js";
import { Flow } from "./Flow.js";
import { type Go, ReadError, Reading, Title } from "./parts.js";

export function Home({ go }: { readonly go: Go }) {
  const i18n = useI18n();
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  const fieldId = useId();
  const hintId = useId();
  const errorId = useId();
  const howId = useId();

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
      <div className="landing-backdrop" aria-hidden="true" />
      <section className="landing-hero">
        <div className="landing-pitch">
          <p className="eyebrow">{i18n.t("home.eyebrow")}</p>
          <Title className="landing-title">{i18n.t("home.title")}</Title>
          <p className="landing-lead">{i18n.t("app.tagline")}</p>
          <form className="landing-form" onSubmit={submit} noValidate>
            <label className="label" htmlFor={fieldId}>
              {i18n.t("check.title")}
            </label>
            <div className="landing-field">
              <input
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
            <p id={hintId} className="note">
              {i18n.t("check.body")}
            </p>
            <div className="actions">
              <Button onClick={() => go({ screen: "check", wallet: EXAMPLE })}>
                {i18n.t("check.demo.button")}
              </Button>
              <Button variant="quiet" onClick={() => go({ screen: "account", account: EXAMPLE })}>
                {i18n.t("account.demo.button")}
              </Button>
            </div>
          </form>
        </div>
        <ExampleFigure />
      </section>
      <Flow />
      <section className="home-section" aria-labelledby={howId}>
        <h2 id={howId} className="section-title">
          {i18n.t("home.how.title")}
        </h2>
        <ol className="claims">
          {CLAIMS.map((claim, i) => (
            <li key={claim} className="claim">
              <span className="label" aria-hidden="true">
                {String(i + 1).padStart(2, "0")}
              </span>
              <h3 className="claim-title">{i18n.t(`home.claim.${claim}.title`)}</h3>
              <p>{i18n.t(`home.claim.${claim}.body`)}</p>
            </li>
          ))}
        </ol>
      </section>
      <Proof go={go} />
    </div>
  );
}

const CLAIMS = ["protect", "noPool", "exit"] as const;

/**
 * The crash test in two lines: what the model's invented rally does to each of the two
 * accounts. Counted here from the same run the crash test plays, never written by hand.
 */
function Proof({ go }: { readonly go: Go }) {
  const i18n = useI18n();
  const [test, setTest] = useState<CrashTest | null>(null);
  useEffect(() => {
    let live = true;
    // The page is whole without it: a failure leaves the words and the button.
    loadBallastMath().then(
      (math) => live && setTest(crashTest("rally", math)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  const outcome = (account: "plain" | "guarded") => {
    const events = test?.events.filter((event) => event.account === account) ?? [];
    const liquidated = events.find((event) => event.event.kind.endsWith("Liquidation"));
    const moves = events.filter((event) => event.event.kind === "acted").length;
    return {
      verdict:
        liquidated === undefined
          ? i18n.t("home.proof.kept")
          : i18n.t("home.proof.liquidated", {
              period: i18n.duration(liquidated.minute * 60_000),
            }),
      failed: liquidated !== undefined,
      moves: moves === 0 ? null : i18n.t("home.proof.moves", { count: moves }),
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
            const { verdict, failed, moves } = outcome(account);
            return (
              <div key={account} className={`proof-result${failed ? " is-failed" : ""}`}>
                <dt className="label">{i18n.t(`crashTest.${account}.title`)}</dt>
                <dd>
                  <StatusLine tone={failed ? "critical" : "good"}>{verdict}</StatusLine>
                  {moves === null ? null : <p className="note">{moves}</p>}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </section>
  );
}

/** The example account's headroom, the overview's figure in short: the product at a glance. */
function ExampleFigure() {
  const i18n = useI18n();
  const example = useAccount(EXAMPLE);
  const state = example.status === "done" ? example.account.state : null;
  if (state === null) {
    return null;
  }
  const { headroom } = state.protect.risk;
  const words = headroomWords(headroom, i18n);
  return (
    <figure className="landing-example">
      <Card title={i18n.t("headroom.title")} className="card-headroom">
        <div className="headroom">
          <p className="hero" aria-hidden="true">
            <span className="nowrap">{words.hero[0]}</span> /{" "}
            <span className="nowrap">{words.hero[1]}</span>
          </p>
          <p className="headroom-summary">{words.summary}</p>
          <HeadroomChart headroom={headroom} marker={null} stale={false} />
        </div>
        <p>{words.compare}</p>
      </Card>
      <figcaption className="note">
        {i18n.t("home.example.caption", {
          strategy: i18n.t("strategy.hedgedJlp.name"),
          capital: i18n.usd(EXAMPLE_CAPITAL),
        })}
      </figcaption>
    </figure>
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
  return (
    <>
      <Title>{i18n.t("check.result.title")}</Title>
      {wallet === EXAMPLE ? (
        <p>
          {i18n.t("check.demo.note", {
            jlp: i18n.usd(EXAMPLE_JLP),
            debt: i18n.usd(EXAMPLE_DEBT),
          })}
        </p>
      ) : (
        <Address address={wallet} label={i18n.t("check.address.label")} />
      )}
      <Checked key={attempt} wallet={wallet} go={go} retry={() => setAttempt((n) => n + 1)} />
    </>
  );
}

function Checked({
  wallet,
  go,
  retry,
}: {
  readonly wallet: SolanaAddress | typeof EXAMPLE;
  readonly go: Go;
  readonly retry: () => void;
}) {
  const i18n = useI18n();
  const state = useWalletCheck(wallet);
  if (state.status === "loading") {
    return <Reading>{i18n.t("check.loading")}</Reading>;
  }
  if (state.status === "error") {
    return <ReadError retry={retry} />;
  }
  return <Found check={state.check} go={go} />;
}

function Found({ check, go }: { readonly check: WalletCheck; readonly go: Go }) {
  const i18n = useI18n();
  const { kamino, phoenix } = check.positions;
  const trading = phoenix.subaccounts.filter((sub) => sub.positions.length > 0);
  if (kamino.length === 0 && trading.length === 0) {
    return (
      <Card title={i18n.t("check.empty.title")}>
        <p>{i18n.t("check.empty.body")}</p>
      </Card>
    );
  }
  return (
    <div className="check-found">
      {kamino.map((holding, i) => (
        <KaminoCard key={holding.address} holding={holding} alone={check.kaminoAlone[i] ?? null} />
      ))}
      {trading.length > 0 ? <PhoenixCard check={check} /> : null}
      <BallastCard check={check} go={go} />
    </div>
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
  const load =
    holding.collateralValue === 0n
      ? null
      : Number((holding.debt * 10_000n) / holding.collateralValue);
  return (
    <Card title={i18n.t("check.kamino.title")}>
      <dl className="rows">
        <Row label={i18n.t("money.collateral")} value={i18n.usd(holding.collateralValue)} />
        <Row label={i18n.t("money.debt")} value={i18n.usd(holding.debt)} />
        {load === null ? null : (
          <Row label={i18n.t("venue.debtLoad.label")} value={i18n.bps(load)} />
        )}
      </dl>
      {holding.jlp === null ? null : (
        <p className="check-verdict">
          <span>{i18n.t("headroom.alone", { venue: i18n.t("venue.kamino") })}: </span>
          <strong>{liquidation(alone, i18n)}</strong>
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
                  {". "}
                  {position.liquidationPrice === null
                    ? i18n.t("headroom.table.noLiquidation")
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
          <span>{i18n.t("headroom.alone", { venue: i18n.t("venue.phoenix") })}: </span>
          <strong>{liquidation(check.phoenixAlone, i18n)}</strong>
        </p>
      )}
    </Card>
  );
}

function BallastCard({ check, go }: { readonly check: WalletCheck; readonly go: Go }) {
  const i18n = useI18n();
  const estimate = check.withBallast;
  if (estimate === null) {
    return (
      <Card title={i18n.t("headroom.withBallast")}>
        <p>{i18n.t("check.result.noLending")}</p>
      </Card>
    );
  }
  const capital = i18n.usd(estimate.capital);
  const jlp = i18n.usd(estimate.jlp);
  const { replay } = estimate;
  return (
    <HeadroomCard
      risk={estimate.risk}
      mode="protect"
      stale={false}
      acting={false}
      title={i18n.t("headroom.withBallast")}
      lead={
        <p>
          {estimate.reduced
            ? i18n.t("check.result.reduced", {
                capital,
                jlp,
                walletJlp: i18n.usd(estimate.walletJlp),
              })
            : i18n.t("check.result.same", { capital, jlp })}
        </p>
      }
    >
      <p>
        <strong>
          {i18n.t(
            !replay.alone
              ? "check.result.replay.survived"
              : replay.withBallast
                ? "check.result.replay.liquidatedAnyway"
                : "check.result.replay.liquidated",
          )}
        </strong>
      </p>
      <p className="note">{i18n.t("check.result.estimate.note")}</p>
      <div className="actions">
        <Button variant="primary" onClick={() => go({ screen: "new" })}>
          {i18n.t("check.create.button")}
        </Button>
        <Button onClick={() => go({ screen: "account", account: EXAMPLE })}>
          {i18n.t("account.demo.button")}
        </Button>
      </div>
    </HeadroomCard>
  );
}

function Row({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="row">
      <dt>{label}</dt>
      <dd className="number">{value}</dd>
    </div>
  );
}

function liquidation(move: number | null, i18n: I18n): string {
  return move === null
    ? i18n.t("headroom.table.noLiquidation")
    : i18n.t("headroom.liquidationAt", { move: i18n.move(move) });
}
