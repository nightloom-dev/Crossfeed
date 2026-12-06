/**
 * `/account/{id}/history` (`docs/ux/information-architecture.md`, «История операций»): what
 * the owner and the autopilot did with the account, newest first, by day, each with its
 * transaction. Read from the chain, without an indexer.
 */

import { shortAddress } from "@ballast/copy";
import type { HistoryTransaction } from "@ballast/sdk";
import { Button, Card, Choice, callerOf, type I18n, told, useI18n } from "@ballast/ui";
import type { Address as SolanaAddress } from "@solana/kit";
import { useState } from "react";
import { EXAMPLE_CAPITAL } from "../account.js";
import { EXAMPLE_BOT, type HistoryState, useHistory } from "../history.js";
import { EXAMPLE } from "../rpc.js";
import { TxLink } from "./fundsParts.js";
import { ReadError, ReadingCards, Title } from "./parts.js";

type Named = SolanaAddress | typeof EXAMPLE;
/** Whose transactions the list shows. */
type Shown = "all" | "autopilot" | "owner";

export function AccountHistory({
  account,
  show,
}: {
  readonly account: Named;
  /** The list shown at first: the autopilot's actions only, from its card's link. */
  readonly show?: "autopilot" | undefined;
}) {
  const i18n = useI18n();
  const [attempt, setAttempt] = useState(0);
  return (
    <>
      <Title>{i18n.t("history.title")}</Title>
      {account === EXAMPLE ? (
        <p className="screen-text">
          {i18n.t("account.demo.note", {
            strategy: i18n.t("strategy.hedgedJlp.name"),
            capital: i18n.usd(EXAMPLE_CAPITAL),
          })}
        </p>
      ) : null}
      <Read
        key={attempt}
        account={account}
        show={show ?? "all"}
        retry={() => setAttempt((n) => n + 1)}
      />
    </>
  );
}

function Read({
  account,
  show,
  retry,
}: {
  readonly account: Named;
  readonly show: Shown;
  readonly retry: () => void;
}) {
  const i18n = useI18n();
  const [state, more] = useHistory(account);
  switch (state.status) {
    case "loading":
      return (
        <ReadingCards cards={2} column>
          {i18n.t("history.loading")}
        </ReadingCards>
      );
    case "error":
      return <ReadError retry={retry} />;
    case "done":
      return <Days state={state} more={more} example={account === EXAMPLE} show={show} />;
  }
}

function Days({
  state,
  more,
  example,
  show,
}: {
  readonly state: HistoryState & { readonly status: "done" };
  readonly more: () => void;
  readonly example: boolean;
  readonly show: Shown;
}) {
  const i18n = useI18n();
  const [shown, setShown] = useState<Shown>(show);
  const now = new Date();
  const listed = state.transactions.filter(
    (transaction) => shown === "all" || byOf(transaction, i18n) === shown,
  );
  const bot = state.transactions.some((transaction) =>
    transaction.events.some((event) => callerOf(event) === EXAMPLE_BOT),
  );
  // On a wide screen what holds for every entry goes beside the days, which keep the column.
  return (
    // Empty, the card takes the whole column: no side for filters that have nothing to filter.
    <div
      className={state.transactions.length === 0 ? "history-split" : "screen-split history-split"}
    >
      {state.transactions.length === 0 ? null : (
        <div className="split-side">
          <Choice
            className="history-filter"
            legend={i18n.t("history.filter.label")}
            options={(["all", "autopilot", "owner"] as const).map((value) => ({
              value,
              label: i18n.t(`history.filter.${value}`),
            }))}
            value={shown}
            onChange={setShown}
          />
          {/* Who started the autopilot's actions, said once rather than under each of them. */}
          <p className="note history-notes">
            {i18n.t("history.timeZone.note", { zone: timeZone(now) })}
            {bot ? ` ${i18n.t("history.bot.note")}` : null}
          </p>
        </div>
      )}
      <div className="split-main">
        {state.transactions.length === 0 ? (
          <Card title={i18n.t("history.empty")}>
            <p>{i18n.t("history.empty.body")}</p>
            <p className="note">{i18n.t("history.fromChain.note")}</p>
          </Card>
        ) : null}
        {state.transactions.length > 0 && listed.length === 0 ? (
          <p className="note" role="status">
            {i18n.t("history.filter.empty")}
          </p>
        ) : null}
        {listed.length === 0
          ? null
          : byDay(listed, now, i18n).map((day) => (
              <Card key={day.heading} title={day.heading}>
                <ol className="history">
                  {day.transactions.map((transaction) => (
                    <Transaction
                      key={transaction.signature}
                      transaction={transaction}
                      lots={state.lots}
                      example={example}
                    />
                  ))}
                </ol>
              </Card>
            ))}
        {state.more ? (
          <div className="actions">
            <Button onClick={more} busy={state.reading}>
              {i18n.t("history.older.button")}
            </Button>
          </div>
        ) : null}
        {state.olderFailed === true ? (
          <p className="field-error tone-critical" role="alert">
            {i18n.t("error.rpcUnavailable")}
          </p>
        ) : null}
        {state.transactions.length > 0 && !example ? (
          <p className="note">{i18n.t("history.fromChain.note")}</p>
        ) : null}
      </div>
    </div>
  );
}

function Transaction({
  transaction,
  lots,
  example,
}: {
  readonly transaction: HistoryTransaction;
  readonly lots: (symbol: string) => number | undefined;
  readonly example: boolean;
}) {
  const i18n = useI18n();
  const events = transaction.events.map((event) => ({
    seq: event.seq,
    caller: callerOf(event),
    ...told(event, i18n, lots),
  }));
  const [first] = events;
  const caller = events.find((event) => event.caller !== null)?.caller ?? null;
  const bought = example ? swapped(transaction) : 0n;
  return (
    <li className="history-item">
      <p className="secondary">
        {transaction.time === null ? null : `${i18n.time(when(transaction.time))} · `}
        {i18n.t(first?.by === "autopilot" ? "history.by.autopilot" : "history.by.owner")}
      </p>
      {events.map((event) => (
        <div key={String(event.seq)}>
          <p>{event.title}</p>
          {event.details.map((line) => (
            <p key={line} className="note">
              {line}
            </p>
          ))}
        </div>
      ))}
      {bought > 0n ? (
        <p className="note">{i18n.t("history.example.swap.note", { amount: i18n.usd(bought) })}</p>
      ) : null}
      {/* Crossfeed's own bot is said once, above the days; anyone else here. */}
      {caller === null || caller === EXAMPLE_BOT ? null : (
        <p className="note">{i18n.t("history.caller", { address: shortAddress(caller) })}</p>
      )}
      {example ? null : <TxLink signature={transaction.signature} />}
    </li>
  );
}

const when = (seconds: bigint) => new Date(Number(seconds) * 1_000);

/** Who a transaction is told as by: its first event's, as its entry says. */
function byOf(transaction: HistoryTransaction, i18n: I18n): "autopilot" | "owner" {
  const [first] = transaction.events;
  return first === undefined ? "owner" : told(first, i18n).by;
}

/**
 * What of a loan the same transaction didn't send on to Phoenix: in the example it bought
 * the strategy's second half of JLP, a swap made outside the account.
 */
function swapped(transaction: HistoryTransaction): bigint {
  let borrowed = 0n;
  let margin = 0n;
  for (const event of transaction.events) {
    if (event.name === "FundsMoved" && event.operation === "borrow") {
      borrowed += event.amount;
    }
    if (event.name === "FundsMoved" && event.operation === "depositMargin") {
      margin += event.amount;
    }
  }
  return borrowed > margin ? borrowed - margin : 0n;
}

/** The reader's time zone as an offset from UTC on `now`: "UTC+2", "UTC−3:30", "UTC". */
function timeZone(now: Date): string {
  const minutes = -now.getTimezoneOffset();
  if (minutes === 0) {
    return "UTC";
  }
  const sign = minutes > 0 ? "+" : "\u2212";
  const hours = Math.floor(Math.abs(minutes) / 60);
  const rest = Math.abs(minutes) % 60;
  return `UTC${sign}${hours}${rest === 0 ? "" : `:${String(rest).padStart(2, "0")}`}`;
}

/** The transactions by the local day they landed on, in the order given. */
function byDay(
  transactions: readonly HistoryTransaction[],
  now: Date,
  i18n: I18n,
): readonly { readonly heading: string; readonly transactions: HistoryTransaction[] }[] {
  const days: { heading: string; transactions: HistoryTransaction[] }[] = [];
  for (const transaction of transactions) {
    const heading = transaction.time === null ? "—" : i18n.day(when(transaction.time), now);
    const last = days[days.length - 1];
    if (last?.heading === heading) {
      last.transactions.push(transaction);
    } else {
      days.push({ heading, transactions: [transaction] });
    }
  }
  return days;
}
