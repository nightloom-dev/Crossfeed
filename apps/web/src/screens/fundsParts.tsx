/** What adding and withdrawing funds share: the owner's account read, the amount, the transaction. */
import { Button, Card, TxStatus, useI18n } from "@ballast/ui";
import type { Address } from "@solana/kit";
import { type ReactNode, useId, useState } from "react";
import { amountText, DECIMALS, type Funds, parseAmount, useFunds } from "../funds.js";
import { problemText, type useTransaction } from "../tx.js";
import { useWallet } from "../wallet.js";
import { type Go, ReadError, Reading, Title } from "./parts.js";

/**
 * A screen only the account's owner acts on: its title, the way back, and `children` once
 * the owner's wallet is connected and the account is read.
 */
export function Owned({
  account,
  go,
  title,
  children,
}: {
  readonly account: Address;
  readonly go: Go;
  readonly title: string;
  readonly children: (funds: Funds, wallet: Address, again: () => void) => ReactNode;
}) {
  const i18n = useI18n();
  const { connected } = useWallet();
  const wallet = connected?.address ?? null;
  const [attempt, setAttempt] = useState(0);
  const again = () => setAttempt((n) => n + 1);
  return (
    <>
      <Title>{title}</Title>
      <div className="actions">
        <Button variant="quiet" onClick={() => go({ screen: "account", account })}>
          {i18n.t("nav.overview")}
        </Button>
      </div>
      {wallet === null ? (
        <Card title={i18n.t("wallet.connect.title")}>
          <p>{i18n.t("funds.connect.body")}</p>
          <div className="actions">
            <Button variant="primary" onClick={() => go({ screen: "connect" })}>
              {i18n.t("wallet.connect.button")}
            </Button>
          </div>
        </Card>
      ) : (
        <Read key={`${wallet}-${attempt}`} account={account} wallet={wallet} again={again}>
          {(funds) => children(funds, wallet, again)}
        </Read>
      )}
    </>
  );
}

function Read({
  account,
  wallet,
  again,
  children,
}: {
  readonly account: Address;
  readonly wallet: Address;
  readonly again: () => void;
  readonly children: (funds: Funds) => ReactNode;
}) {
  const i18n = useI18n();
  const state = useFunds(account, wallet);
  switch (state.status) {
    case "loading":
      return <Reading>{i18n.t("funds.loading")}</Reading>;
    case "error":
      return <ReadError retry={again} />;
    case "none":
      return (
        <Card title={i18n.t("account.notFound.title")}>
          <p>{i18n.t("account.notFound.body")}</p>
        </Card>
      );
    case "done":
      return state.funds.reading.account.owner === wallet ? (
        children(state.funds)
      ) : (
        <Card title={i18n.t("banner.readOnly.title")}>
          <p>{i18n.t("banner.readOnly.body")}</p>
        </Card>
      );
  }
}

/**
 * The amount as the owner types it, with what is available and what is wrong with it.
 * `tooMuch` is said for an amount above `max`.
 */
export function AmountField({
  text,
  onChange,
  max,
  symbol,
  tooMuch,
}: {
  readonly text: string;
  readonly onChange: (text: string) => void;
  readonly max: bigint;
  readonly symbol: string;
  readonly tooMuch?: string;
}) {
  const i18n = useI18n();
  const fieldId = useId();
  const hintId = useId();
  const errorId = useId();
  const tokens = (amount: bigint) => i18n.token(amount, DECIMALS, { symbol });
  const parsed = parseAmount(text, max);
  // Nothing is wrong with a field the owner has not typed in yet.
  const problem = text === "" || "amount" in parsed ? null : parsed.problem;
  return (
    <div className="check-form">
      <label htmlFor={fieldId}>
        {i18n.t("funds.amount.label")}, {symbol}
      </label>
      <input
        id={fieldId}
        type="text"
        inputMode="decimal"
        className={`field${problem === null ? "" : " is-invalid"}`}
        autoComplete="off"
        value={text}
        aria-invalid={problem !== null || undefined}
        aria-describedby={problem === null ? hintId : `${errorId} ${hintId}`}
        onChange={(event) => onChange(event.target.value)}
      />
      <p id={hintId} className="note">
        {i18n.t("funds.available", { amount: tokens(max) })}
      </p>
      {problem === null ? null : (
        <p id={errorId} className="field-error tone-critical" role="alert">
          {problem === "tooMuch"
            ? (tooMuch ?? i18n.t("funds.amount.invalid.tooMuch", { max: tokens(max) }))
            : problem === "tooPrecise"
              ? i18n.t("funds.amount.invalid.tooPrecise", { asset: symbol, decimals: DECIMALS })
              : problem === "positive"
                ? i18n.t("funds.amount.invalid.positive")
                : i18n.t("funds.amount.invalid.notNumber", {
                    example: i18n.token(1_500_000n, DECIMALS),
                  })}
        </p>
      )}
      <div className="actions">
        <Button onClick={() => onChange(amountText(max))}>{i18n.t("funds.max.button")}</Button>
      </div>
    </div>
  );
}

/** How the owner's transaction is going, and what went wrong with it. */
export function Sending({ state }: { readonly state: ReturnType<typeof useTransaction>["state"] }) {
  const i18n = useI18n();
  return (
    <>
      <TxStatus phase={state.phase} />
      {state.phase === "awaitingSignature" ? (
        <p className="note">{i18n.t("tx.awaitingSignature.note")}</p>
      ) : null}
      {state.problem === undefined ? null : (
        <Card title={i18n.t("error.title")}>
          <p>
            {state.landed
              ? i18n.t("tx.failed.body", { reason: problemText(i18n, state.problem) })
              : problemText(i18n, state.problem)}
          </p>
        </Card>
      )}
    </>
  );
}
