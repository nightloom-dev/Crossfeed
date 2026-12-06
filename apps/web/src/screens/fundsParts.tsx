/** What adding and withdrawing funds share: the owner's account read, the amount, the transaction. */

import { shortAddress } from "@ballast/copy";
import type { State } from "@ballast/sdk/risk";
import {
  Address as AddressText,
  Button,
  Card,
  type Change,
  Disclosure,
  Icon,
  Preview,
  StatusLine,
  TxStatus,
  useI18n,
} from "@ballast/ui";
import type { Address } from "@solana/kit";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useAccount } from "../account.js";
import { DECIMALS, type Funds, maxText, parseAmount, useFunds } from "../funds.js";
import { LIVE } from "../rpc.js";
import { ISSUES, RouteLink } from "../shell.js";
import { problemText, reportOf, type Problem as TxProblem, type useTransaction } from "../tx.js";
import { useWallet } from "../wallet.js";
import { BackToOverview, type Go, ReadError, Reading, Title, useFocusedHeading } from "./parts.js";

/**
 * A screen only the account's owner acts on: its title, what `lead` puts under it, and
 * `children` once the owner's wallet is connected and the account is read.
 */
export function Owned({
  account,
  go,
  title,
  lead,
  back = false,
  children,
}: {
  readonly account: Address;
  readonly go: Go;
  readonly title: string;
  /** A way back to the overview above the title: for a screen it leads to, not a tab. */
  readonly back?: boolean;
  readonly lead?: ReactNode;
  readonly children: (funds: Funds, wallet: Address, again: () => void) => ReactNode;
}) {
  const i18n = useI18n();
  const { connected } = useWallet();
  const wallet = connected?.address ?? null;
  const [attempt, setAttempt] = useState(0);
  const again = () => setAttempt((n) => n + 1);
  // Someone else's account has nothing to switch between: its tabs would lead to the same "view only".
  const read = useAccount(account);
  const theirs = wallet !== null && read.status === "done" && read.account.owner !== wallet;
  return (
    <>
      {back ? <BackToOverview account={account} go={go} /> : null}
      <Title>{title}</Title>
      {theirs ? null : lead}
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
        <Read key={`${wallet}-${attempt}`} account={account} wallet={wallet} go={go} again={again}>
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
  go,
  again,
  children,
}: {
  readonly account: Address;
  readonly wallet: Address;
  readonly go: Go;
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
          <p>{i18n.t("banner.readOnly.owner.body")}</p>
          <div className="actions">
            <Button variant="primary" onClick={() => go({ screen: "account", account })}>
              {i18n.t("common.backToOverview.button")}
            </Button>
            <Button onClick={() => go({ screen: "connect" })}>
              {i18n.t("wallet.switch.button")}
            </Button>
          </div>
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
  worth,
  limit,
  available,
  maxButton = true,
}: {
  readonly text: string;
  readonly onChange: (text: string) => void;
  readonly max: bigint;
  readonly symbol: string;
  readonly tooMuch?: string;
  /** What an amount is worth in dollars, for a token that isn't one. */
  readonly worth?: ((amount: bigint) => bigint) | undefined;
  /** Why less than all of it can go, said before the owner runs into it. */
  readonly limit?: string | undefined;
  /** How the most there is reads, if not "Available: …". */
  readonly available?: string | undefined;
  /** Whether "Max" fills in the most there is: not for a loan, where the most is the most risk. */
  readonly maxButton?: boolean;
}) {
  const i18n = useI18n();
  const fieldId = useId();
  const hintId = useId();
  const errorId = useId();
  const tokens = (amount: bigint) => i18n.token(amount, DECIMALS, { symbol });
  const parsed = parseAmount(text, max);
  // Nothing is wrong with a field the owner has not typed in yet, nor with "0." on the way
  // to "0.5".
  const problem =
    text === "" ||
    "amount" in parsed ||
    (parsed.problem === "positive" && /^0*[.,]?0*$/u.test(text.trim()))
      ? null
      : parsed.problem;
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
        {maxButton ? (
          <Button onClick={() => onChange(maxText(max))}>{i18n.t("funds.max.button")}</Button>
        ) : null}
      </div>
      {/* What the amount is worth, next to it; what may be taken, after. */}
      {worth === undefined || !("amount" in parsed) ? null : (
        <p className="amount-worth">
          {i18n.t("funds.amount.worth", { amount: i18n.usd(worth(parsed.amount)) })}
        </p>
      )}
      <p id={hintId} className="note">
        {available ?? i18n.t("funds.available", { amount: tokens(max) })}
        {limit === undefined ? null : ` ${limit}`}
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
/**
 * What a transaction's network fee stays under, in micro-dollars: a cent. The exact fee, in
 * SOL, shows while the wallet asks; the site reads no SOL price to say it in dollars.
 */
export const FEE_BOUND = 10_000n;

export function OwnerForm({
  change,
  invalid = false,
  locked = false,
  why = null,
  send,
  children,
}: {
  /** `null` until an amount is entered. */
  readonly change: Change | null;
  /** The amount typed is wrong: what changes waits for a right one. */
  readonly invalid?: boolean;
  /**
   * A transaction is on its way: what it was made of can't change under it, so the amount and
   * its choices are disabled until the wallet answers.
   */
  readonly locked?: boolean;
  /** Why the risk moves, under what changes, when that isn't plain from the rows. */
  readonly why?: string | null;
  readonly send: ReactNode;
  readonly children: ReactNode;
}) {
  const i18n = useI18n();
  return (
    <div className="owner-form">
      <fieldset className="owner-form-asks" disabled={locked}>
        {children}
      </fieldset>
      <div className="owner-form-outcome">
        {change === null ? (
          <section className="preview">
            <h2 className="preview-title">{i18n.t("preview.title")}</h2>
            <p className="note">
              {i18n.t(invalid ? "preview.invalid.body" : "preview.empty.body")}
            </p>
          </section>
        ) : (
          <>
            <Preview
              change={change}
              fees={i18n.t("preview.fee.under", { amount: i18n.usd(FEE_BOUND) })}
            />
            {why === null ? null : <p className="note owner-form-why">{why}</p>}
          </>
        )}
      </div>
      <div className="owner-form-send">{send}</div>
    </div>
  );
}

/** While the wallet asks, in one line: how to change or cancel it, and what it costs. */
export function SigningNote({
  state,
}: {
  readonly state: ReturnType<typeof useTransaction>["state"];
}) {
  const i18n = useI18n();
  return state.phase === "awaitingSignature" ? (
    <p className="note">
      {i18n.t("tx.locked.note")}
      {state.fee === undefined
        ? null
        : ` ${i18n.t("tx.fee.note", {
            fee: i18n.token(state.fee, 9, { symbol: "SOL", maxFractionDigits: 7 }),
            bound: i18n.usd(FEE_BOUND),
          })}`}
    </p>
  ) : null;
}

/**
 * How the owner's transaction is going, and what went wrong with it. When the wallet starts
 * asking, the status is brought into view: on a short screen the button can sit at its foot.
 */
export function Sending({ state }: { readonly state: ReturnType<typeof useTransaction>["state"] }) {
  const status = useRef<HTMLDivElement>(null);
  const asking = state.phase === "awaitingSignature";
  useEffect(() => {
    if (asking) {
      status.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [asking]);
  return (
    <>
      <div ref={status} className="sending">
        {/* A failure has its card, titled: no "Failed" line over it as well. */}
        <TxStatus
          phase={state.phase === "failed" && state.problem !== undefined ? "idle" : state.phase}
        />
        <SigningNote state={state} />
        {/* Sent, failed or expired: where to see it, whatever the page could learn of it. */}
        {state.phase === "confirmed" ? null : <TxLink signature={state.signature} />}
      </div>
      {state.problem === undefined ? null : (
        <div role="alert">
          <ProblemCard problem={state.problem} landed={state.landed === true} />
        </div>
      )}
    </>
  );
}

/** A transaction's problem in a card of its own: what happened, and what to do. */
export function ProblemCard({
  problem,
  landed,
}: {
  readonly problem: TxProblem;
  readonly landed: boolean;
}) {
  const i18n = useI18n();
  return (
    <Card title={i18n.t("error.title")}>
      <p>{problemText(i18n, problem, landed)}</p>
      <Report problem={problem} />
    </Card>
  );
}

/** What went wrong with the owner's transaction, in a line under the form it belongs to. */
export function Problem({ state }: { readonly state: ReturnType<typeof useTransaction>["state"] }) {
  const i18n = useI18n();
  return state.problem === undefined ? null : (
    <div className="problem-inline" role="alert">
      <p className="field-error tone-critical">
        {problemText(i18n, state.problem, state.landed === true)}
      </p>
      <Report problem={state.problem} />
    </div>
  );
}

/**
 * For a problem the page can't explain: a short code to send, copied whole by its button,
 * what the network said under a disclosure, and where to report it.
 */
export function Report({ problem }: { readonly problem: TxProblem }) {
  const i18n = useI18n();
  const report = reportOf(problem);
  if (report === null) {
    return null;
  }
  const issue = new URLSearchParams({
    title: `Transaction failed: ${report.short}`,
    body: `What I was doing:\n\n\nWhat the network said:\n\n\`\`\`\n${report.full}\n\`\`\`\n`,
  });
  return (
    <div className="problem-report">
      <p>
        {i18n.t("tx.code.label")}{" "}
        <AddressText address={report.full} shown={report.short} label={i18n.t("tx.code.label")} />
      </p>
      <Disclosure label={i18n.t("tx.details.label")}>
        <pre className="problem-raw">{report.full}</pre>
      </Disclosure>
      <p>
        <a
          className="external-link"
          href={`${ISSUES}?${issue.toString()}`}
          target="_blank"
          rel="noreferrer"
        >
          <span>{i18n.t("tx.report.button")}</span>
          <Icon name="external" />
        </a>
      </p>
    </div>
  );
}

/**
 * A transaction that went through: what it did, a way to see it on an explorer, and where to
 * go next — the overview first, then the same again.
 */
export function Done({
  title,
  body,
  signature,
  account,
  go,
  again,
  after = null,
  next,
}: {
  readonly title: string;
  readonly body: ReactNode;
  readonly signature?: string | undefined;
  readonly account: Address;
  readonly go: Go;
  /** The same operation again: its button's text and what it does. */
  readonly again?: { readonly label: string; readonly run: () => void };
  /** The account as the preview showed it after signing: its venues' levels are the result. */
  readonly after?: State | null;
  /** The step this operation leaves to do, first among the buttons. */
  readonly next?: { readonly label: string; readonly run: () => void } | undefined;
}) {
  const i18n = useI18n();
  const margin = after?.account.phoenix.marginLevel ?? null;
  const headingId = useFocusedHeading();
  return (
    <Card title={title} className="card-done" headingId={headingId}>
      <StatusLine tone="good">{body}</StatusLine>
      <p className="note">
        {after === null
          ? i18n.t("common.updated.note")
          : margin === null
            ? i18n.t("common.done.kamino.note", { load: i18n.bps(after.account.kamino.debtLoad) })
            : i18n.t("common.done.levels.note", {
                load: i18n.bps(after.account.kamino.debtLoad),
                margin: i18n.bps(margin),
              })}
      </p>
      <TxLink signature={signature} />
      <div className="actions">
        {next === undefined ? null : (
          <Button variant="primary" onClick={next.run}>
            {next.label}
          </Button>
        )}
        <Button
          variant={next === undefined ? "primary" : "regular"}
          onClick={() => go({ screen: "account", account })}
        >
          {i18n.t("common.backToOverview.button")}
        </Button>
        {again === undefined ? null : <Button onClick={again.run}>{again.label}</Button>}
      </div>
    </Card>
  );
}

/**
 * The transaction, once it has a signature: on an explorer when the program is live; until
 * then the signature to copy, since a public explorer can't see the test network.
 */
export function TxLink({ signature }: { readonly signature?: string | undefined }) {
  const i18n = useI18n();
  if (signature === undefined) {
    return null;
  }
  return LIVE ? (
    <p>
      <a
        className="external-link"
        href={`https://solscan.io/tx/${signature}`}
        target="_blank"
        rel="noreferrer"
      >
        <span>{i18n.t("common.solscan.button")}</span>
        <Icon name="external" />
      </a>
    </p>
  ) : (
    <div className="tx-ref">
      <p>
        {i18n.t("common.signature.label")}{" "}
        <AddressText address={signature} label={i18n.t("common.signature.label")} />
      </p>
      <p className="note">{i18n.t("common.testNetwork.note")}</p>
    </div>
  );
}

/** The transactions of steps that landed, each named by its step: on Solscan, when live. */
export function TxList({
  landed,
}: {
  readonly landed: readonly { readonly label: string; readonly signature: string }[];
}) {
  const i18n = useI18n();
  return landed.length === 0 ? null : (
    <ul className="help-lines tx-list">
      {landed.map(({ label, signature }, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the list only grows at its end.
        <li key={index}>
          {label}
          {" · "}
          {LIVE ? (
            <a href={`https://solscan.io/tx/${signature}`} target="_blank" rel="noreferrer">
              {i18n.t("common.solscan.short")}
            </a>
          ) : (
            <code>{shortAddress(signature)}</code>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Where JLP is bought: Jupiter mints it for USDC. */
const GET_JLP_URL = "https://jup.ag/swap/USDC-JLP";

/** For a wallet with no JLP: where to get it, rather than a field that takes nothing. */
export function GetJlp() {
  const i18n = useI18n();
  return (
    <p className="note">
      {i18n.t("funds.noJlp.note")}{" "}
      <a href={GET_JLP_URL} target="_blank" rel="noreferrer">
        {i18n.t("funds.noJlp.link")}
      </a>
    </p>
  );
}
