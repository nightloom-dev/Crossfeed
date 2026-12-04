/**
 * «Проверь кошелёк» (`docs/ux/information-architecture.md`): the home page's address field
 * and the result. Read-only: it needs no wallet and no Ballast program. Its last card leads
 * on to creating an account.
 */
import type { KaminoHolding, WalletCheck } from "@ballast/sdk";
import { Address, Button, Card, HeadroomCard, type I18n, useI18n } from "@ballast/ui";
import { isAddress, type Address as SolanaAddress } from "@solana/kit";
import { type FormEvent, useId, useState } from "react";
import { EXAMPLE_DEBT, EXAMPLE_JLP, useWalletCheck } from "../check.js";
import { EXAMPLE } from "../rpc.js";
import { type Go, ReadError, Reading, Title } from "./parts.js";

export function Home({ go }: { readonly go: Go }) {
  const i18n = useI18n();
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  const fieldId = useId();
  const hintId = useId();
  const errorId = useId();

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
    <>
      <Title>{i18n.t("check.title")}</Title>
      <p>{i18n.t("check.body")}</p>
      <form className="check-form" onSubmit={submit} noValidate>
        <label htmlFor={fieldId}>{i18n.t("check.address.label")}</label>
        <input
          id={fieldId}
          type="text"
          className={`field check-field${invalid ? " is-invalid" : ""}`}
          autoComplete="off"
          spellCheck={false}
          value={text}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${errorId} ${hintId}` : hintId}
          onChange={(event) => {
            setText(event.target.value);
            setInvalid(false);
          }}
        />
        <p id={hintId} className="note">
          {i18n.t("check.address.hint")}
        </p>
        {invalid ? (
          <p id={errorId} className="field-error tone-critical" role="alert">
            {i18n.t("check.address.invalid")}
          </p>
        ) : null}
        <div className="actions">
          <Button variant="primary" type="submit" onClick={() => {}}>
            {i18n.t("check.submit.button")}
          </Button>
          <Button onClick={() => go({ screen: "check", wallet: EXAMPLE })}>
            {i18n.t("check.demo.button")}
          </Button>
          <Button variant="quiet" onClick={() => go({ screen: "crash-test" })}>
            {i18n.t("home.crashTest.button")}
          </Button>
        </div>
      </form>
    </>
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
