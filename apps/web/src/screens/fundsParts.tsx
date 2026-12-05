/** What adding and withdrawing funds share: the owner's account read, the amount, the transaction. */
import { NETWORK_FEE } from "@ballast/sdk/risk";
import { Button, Card, type Change, Preview, TxStatus, useI18n } from "@ballast/ui";
import type { Address } from "@solana/kit";
import { type ReactNode, useId, useState } from "react";
import { amountText, DECIMALS, type Funds, parseAmount, useFunds } from "../funds.js";
import { RouteLink } from "../shell.js";
import { problemText, type useTransaction } from "../tx.js";
import { useWallet } from "../wallet.js";
import { type Go, ReadError, Reading, Title } from "./parts.js";

/**
 * A screen only the account's owner acts on: its title, what `lead` puts under it, and
 * `children` once the owner's wallet is connected and the account is read.
 */
export function Owned({
  account,
  go,
  title,
  lead,
  children,
}: {
  readonly account: Address;
  readonly go: Go;
  readonly title: string;
  readonly lead?: ReactNode;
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
      {lead}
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

/** Adding and withdrawing are one section of the account: this switches between the two. */
export function FundsTabs({
  account,
  go,
  current,
}: {
  readonly account: Address;
  readonly go: Go;
  readonly current: "deposit" | "withdraw";
}) {
  const i18n = useI18n();
  return (
    <nav className="subnav" aria-label={i18n.t("funds.tabs.label")}>
      {(["deposit", "withdraw"] as const).map((page) => (
        <RouteLink
          key={page}
          to={{ screen: "account", account, page }}
          go={go}
          current={page === current}
        >
          {i18n.t(`funds.${page}.title`)}
        </RouteLink>
      ))}
    </nav>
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
      <div className="amount-row">
        <input
          id={fieldId}
          type="text"
          inputMode="decimal"
          className={`field amount-field${problem === null ? "" : " is-invalid"}`}
          autoComplete="off"
          value={text}
          aria-invalid={problem !== null || undefined}
          aria-describedby={problem === null ? hintId : `${errorId} ${hintId}`}
          onChange={(event) => onChange(event.target.value)}
        />
        <Button onClick={() => onChange(amountText(max))}>{i18n.t("funds.max.button")}</Button>
      </div>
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
    </div>
  );
}

/**
 * A form of the owner's: what it asks, what signing changes, and the way to sign. On a wide
 * screen what changes stands beside the rest; the order to read and to tab through is the
 * same on any.
 */
export function OwnerForm({
  change,
  send,
  children,
}: {
  /** `null` until an amount is entered. */
  readonly change: Change | null;
  readonly send: ReactNode;
  readonly children: ReactNode;
}) {
  const i18n = useI18n();
  return (
    <div className="owner-form">
      <div className="owner-form-asks">{children}</div>
      <div className="owner-form-outcome">
        {change === null ? (
          <section className="preview">
            <h3 className="preview-title">{i18n.t("preview.title")}</h3>
            <p className="note">{i18n.t("preview.empty.body")}</p>
          </section>
        ) : (
          <Preview change={change} fees={i18n.usd(NETWORK_FEE, { rounding: "awayFromZero" })} />
        )}
      </div>
      <div className="owner-form-send">{send}</div>
    </div>
  );
}

/** While the wallet asks: what the transaction costs, and where to cancel it. */
export function SigningNote({
  state,
}: {
  readonly state: ReturnType<typeof useTransaction>["state"];
}) {
  const i18n = useI18n();
  return state.phase === "awaitingSignature" ? (
    <p className="note">
      {state.fee === undefined
        ? null
        : `${i18n.t("tx.fee.note", {
            fee: i18n.token(state.fee, 9, { symbol: "SOL", maxFractionDigits: 9 }),
          })} `}
      {i18n.t("tx.awaitingSignature.note")}
    </p>
  ) : null;
}

/** How the owner's transaction is going, and what went wrong with it. */
export function Sending({ state }: { readonly state: ReturnType<typeof useTransaction>["state"] }) {
  const i18n = useI18n();
  return (
    <>
      <TxStatus phase={state.phase} />
      <SigningNote state={state} />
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

/** What went wrong with the owner's transaction, in a line under the form it belongs to. */
export function Problem({ state }: { readonly state: ReturnType<typeof useTransaction>["state"] }) {
  const i18n = useI18n();
  return state.problem === undefined ? null : (
    <p className="field-error tone-critical" role="alert">
      {state.landed
        ? i18n.t("tx.failed.body", { reason: problemText(i18n, state.problem) })
        : problemText(i18n, state.problem)}
    </p>
  );
}
