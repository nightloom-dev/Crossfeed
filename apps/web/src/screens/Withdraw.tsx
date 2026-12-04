/**
 * `/account/{id}/withdraw` (`docs/ux/information-architecture.md`, «Пополнить и вывести»):
 * where from and how much, what that does to the account's risk, then one transaction the
 * owner signs. The owner's wallet is the only place the account pays to.
 */
import { shortAddress } from "@ballast/copy";
import { NETWORK_FEE } from "@ballast/sdk/risk";
import { Button, Card, Choice, Preview, stateChange, useI18n } from "@ballast/ui";
import type { Address } from "@solana/kit";
import { useState } from "react";
import { useStaleReason } from "../account.js";
import {
  DECIMALS,
  type Funds,
  parseAmount,
  SOURCE_SYMBOL,
  type Source,
  stateFor,
  withdrawInstructions,
  withdrawLimits,
  withdrawn,
} from "../funds.js";
import { type Problem, useTransaction } from "../tx.js";
import { AmountField, FundsTabs, Owned, Sending } from "./fundsParts.js";
import type { Go } from "./parts.js";

const SOURCES = ["free", "kamino", "phoenix"] as const satisfies readonly Source[];

/**
 * Whether a refusal is SPL Token's "insufficient funds": Phoenix queued the request, so
 * nothing reached the account for the last instruction to send on.
 */
export function wouldQueue(problem: Problem | undefined): boolean {
  return problem?.kind === "chain" && /"Custom":1\}/u.test(problem.code);
}

export function Withdraw({ account, go }: { readonly account: Address; readonly go: Go }) {
  const i18n = useI18n();
  return (
    <Owned
      account={account}
      go={go}
      title={i18n.t("funds.withdraw.title")}
      lead={<FundsTabs account={account} go={go} current="withdraw" />}
    >
      {(funds, wallet, again) => {
        const limits = withdrawLimits(funds);
        const held = SOURCES.filter((source) => limits[source] > 0n);
        const [first] = held;
        return first === undefined ? (
          <Card title={i18n.t("funds.withdraw.title")}>
            <p>{i18n.t("funds.withdraw.none.body")}</p>
          </Card>
        ) : (
          <Form
            funds={funds}
            wallet={wallet}
            limits={limits}
            held={held}
            first={first}
            go={go}
            again={again}
          />
        );
      }}
    </Owned>
  );
}

function Form({
  funds,
  wallet,
  limits,
  held,
  first,
  go,
  again,
}: {
  readonly funds: Funds;
  readonly wallet: Address;
  readonly limits: Readonly<Record<Source, bigint>>;
  readonly held: readonly Source[];
  readonly first: Source;
  readonly go: Go;
  readonly again: () => void;
}) {
  const i18n = useI18n();
  const { state, send, reset } = useTransaction();
  const [from, setFrom] = useState<Source>(first);
  const [text, setText] = useState("");
  // Set once the owner agreed to queue a request Phoenix would not pay at once.
  const [queued, setQueued] = useState(false);
  const symbol = SOURCE_SYMBOL[from];
  const max = limits[from];
  const tokens = (amount: bigint) => i18n.token(amount, DECIMALS, { symbol });
  const parsed = parseAmount(text, max);
  const amount = "amount" in parsed ? parsed.amount : null;
  const account = funds.reading.address;
  // Taking funds from a venue brings it closer to its limit; free USDC backs nothing.
  const stale = useStaleReason(account, i18n);
  const unavailable = from === "free" ? null : stale;
  const name = (source: Source) =>
    source === "free" ? i18n.t("funds.from.free") : i18n.t(`funds.to.${source}`);
  const submit = (queue: boolean) => {
    if (amount !== null) {
      setQueued(queue);
      void withdrawInstructions(funds, wallet, from, amount, max, queue).then((instructions) =>
        send(wallet, instructions),
      );
    }
  };

  if (state.phase === "confirmed" && amount !== null) {
    return (
      <Card
        title={i18n.t(queued ? "funds.withdraw.queued.done.title" : "funds.withdraw.done.title")}
      >
        <p>
          {i18n.t(queued ? "funds.withdraw.queued.done.body" : "funds.withdraw.done.body", {
            amount: tokens(amount),
          })}
        </p>
        <div className="actions">
          <Button variant="primary" onClick={() => go({ screen: "account", account })}>
            {i18n.t("nav.overview")}
          </Button>
          <Button onClick={again}>{i18n.t("funds.withdraw.button")}</Button>
        </div>
      </Card>
    );
  }
  const before = stateFor(funds, funds.reading.model);
  const after =
    amount === null ? null : stateFor(funds, withdrawn(funds.reading.model, from, amount));
  // Phoenix would queue the request: the owner chooses whether to.
  const queueing = from === "phoenix" && !queued && !state.busy && wouldQueue(state.problem);
  // A venue holds more than it lets out when the rest keeps it away from liquidation.
  const limited =
    from === "free" ||
    max >= (from === "kamino" ? funds.reading.model.jlp / 1_000n : funds.reading.model.margin)
      ? undefined
      : i18n.t("funds.withdraw.limited", {
          max: tokens(max),
          venue: i18n.t(`venue.${from}`),
        });
  return (
    <div className="check-found">
      <p>{i18n.t("funds.withdraw.lead")}</p>
      {held.length > 1 ? (
        <Choice
          legend={i18n.t("funds.from.label")}
          layout="stack"
          options={held.map((value) => ({ value, label: name(value) }))}
          value={from}
          onChange={(next) => {
            setFrom(next);
            setText("");
            reset();
          }}
        />
      ) : (
        <p>
          {i18n.t("funds.from.label")}: {name(from)}
        </p>
      )}
      <AmountField
        text={text}
        onChange={(next) => {
          setText(next);
          reset();
        }}
        max={max}
        symbol={symbol}
        {...(limited === undefined ? {} : { tooMuch: limited })}
      />
      {from === "free" && funds.unclaimed > 0n ? (
        <p className="note">
          {i18n.t("funds.withdraw.unclaimed.note", { amount: tokens(funds.unclaimed) })}
        </p>
      ) : null}
      <p className="note">
        {i18n.t("funds.withdraw.destination", { address: shortAddress(wallet) })}
      </p>
      {before === null || after === null ? null : (
        <Preview
          change={stateChange(before, after, funds.settings.mode, i18n)}
          fees={i18n.usd(NETWORK_FEE, { rounding: "awayFromZero" })}
        />
      )}
      {queueing ? (
        <Card title={i18n.t("funds.withdraw.queued.done.title")}>
          <p>{i18n.t("funds.withdraw.queue.body")}</p>
          <div className="actions">
            <Button variant="primary" unavailable={unavailable} onClick={() => submit(true)}>
              {i18n.t("funds.withdraw.queue.button")}
            </Button>
          </div>
        </Card>
      ) : (
        <>
          <div className="actions">
            <Button
              variant="primary"
              busy={state.busy}
              unavailable={unavailable}
              onClick={() => submit(false)}
            >
              {i18n.t("funds.withdraw.button")}
            </Button>
          </div>
          <Sending state={state} />
        </>
      )}
    </div>
  );
}
