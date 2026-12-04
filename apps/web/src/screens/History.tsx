/**
 * `/account/{id}/history` (`docs/ux/information-architecture.md`, «История операций»): what
 * the owner and the autopilot did with the account, newest first, by day, each with its
 * transaction. Read from the chain, without an indexer.
 */

import { shortAddress } from "@ballast/copy";
import type { HistoryTransaction } from "@ballast/sdk";
import { Address, Button, Card, type I18n, useI18n } from "@ballast/ui";
import type { Address as SolanaAddress } from "@solana/kit";
import { useState } from "react";
import { EXAMPLE_CAPITAL } from "../account.js";
import { callerOf, type HistoryState, told, useHistory } from "../history.js";
import { EXAMPLE } from "../rpc.js";
import { type Go, ReadError, Reading, Title } from "./parts.js";

type Named = SolanaAddress | typeof EXAMPLE;

export function AccountHistory({ account, go }: { readonly account: Named; readonly go: Go }) {
  const i18n = useI18n();
  const [attempt, setAttempt] = useState(0);
  return (
    <>
      <Title>{i18n.t("history.title")}</Title>
      {account === EXAMPLE ? (
        <p>
          {i18n.t("account.demo.note", {
            strategy: i18n.t("strategy.hedgedJlp.name"),
            capital: i18n.usd(EXAMPLE_CAPITAL),
          })}
        </p>
      ) : (
        <Address address={account} label={i18n.t("header.address.label")} />
      )}
      <div className="actions">
        <Button variant="quiet" onClick={() => go({ screen: "account", account })}>
          {i18n.t("nav.overview")}
        </Button>
      </div>
      <Read key={attempt} account={account} retry={() => setAttempt((n) => n + 1)} />
    </>
  );
}

function Read({ account, retry }: { readonly account: Named; readonly retry: () => void }) {
  const i18n = useI18n();
  const [state, more] = useHistory(account);
  switch (state.status) {
    case "loading":
      return <Reading>{i18n.t("history.loading")}</Reading>;
    case "error":
      return <ReadError retry={retry} />;
    case "done":
      return <Days state={state} more={more} example={account === EXAMPLE} />;
  }
}

function Days({
  state,
  more,
  example,
}: {
  readonly state: HistoryState & { readonly status: "done" };
  readonly more: () => void;
  readonly example: boolean;
}) {
  const i18n = useI18n();
  const now = new Date();
  return (
    <div className="check-found">
      {state.transactions.length === 0 ? (
        <Card title={i18n.t("history.empty")}>
          <p className="note">{i18n.t("history.fromChain.note")}</p>
        </Card>
      ) : (
        byDay(state.transactions, now, i18n).map((day) => (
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
        ))
      )}
      {state.more ? (
        <div className="actions">
          <Button onClick={more} busy={state.reading}>
            {i18n.t("history.older.button")}
          </Button>
        </div>
      ) : null}
      {state.transactions.length > 0 && !example ? (
        <p className="note">{i18n.t("history.fromChain.note")}</p>
      ) : null}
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
      {caller === null ? null : (
        <p className="note">
          {i18n.t("history.caller", { address: shortAddress(caller) })}{" "}
          {i18n.t("autopilot.history.by.note")}
        </p>
      )}
      {example ? null : (
        <a href={`https://solscan.io/tx/${transaction.signature}`} target="_blank" rel="noreferrer">
          {i18n.t("common.explorer.button")}
        </a>
      )}
    </li>
  );
}

const when = (seconds: bigint) => new Date(Number(seconds) * 1_000);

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
