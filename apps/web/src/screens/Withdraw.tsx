/**
 * `/account/{id}/withdraw` (`docs/ux/information-architecture.md`, «Пополнить и вывести»):
 * where from and how much, what that does to the account's risk, then one transaction the
 * owner signs. The owner's wallet is the only place the account pays to.
 */

import { shortAddress } from "@ballast/copy";
import { hasPositions, lending, type State } from "@ballast/sdk/risk";
import { Button, Card, Choice, dangerous, stateChange, useI18n } from "@ballast/ui";
import type { Address } from "@solana/kit";
import { useState } from "react";
import { useStaleReason } from "../account.js";
import {
  DECIMALS,
  type Funds,
  jlpWorth,
  parseAmount,
  SOURCE_SYMBOL,
  type Source,
  stateFor,
  withdrawInstructions,
  withdrawLimits,
  withdrawn,
} from "../funds.js";
import { type Problem, useTransaction } from "../tx.js";
import { AmountField, Done, FundsTabs, Owned, OwnerForm, Sending } from "./fundsParts.js";
import { type Go, useFocusedHeading } from "./parts.js";

const SOURCES = ["free", "kamino", "phoenix"] as const satisfies readonly Source[];

/** Kamino's debt load once the most JLP that may leave has left, in basis points. */
function loadAtMax(funds: Funds, max: bigint): number {
  const { model, positions } = funds.reading;
  const after = lending(withdrawn(model, "kamino", max), positions.jlp, positions.prices);
  return after.liquidationDebt > 0n ? Number((after.debt * 10_000n) / after.liquidationDebt) : 0;
}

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
      title={i18n.t("funds.title")}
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
  // The amount sent for signature: what the success screen names, whatever the field holds.
  const [signed, setSigned] = useState<bigint | null>(null);
  // The account as the preview showed it after signing: the success screen's result.
  const [signedAfter, setSignedAfter] = useState<State | null>(null);
  const symbol = SOURCE_SYMBOL[from];
  const max = limits[from];
  const tokens = (amount: bigint) => i18n.token(amount, DECIMALS, { symbol });
  const parsed = parseAmount(text, max);
  const amount = "amount" in parsed ? parsed.amount : null;
  const account = funds.reading.address;
  // Taking funds from a venue brings it closer to its limit; free USDC backs nothing.
  const stale = useStaleReason(account, i18n);
  const unavailable = from === "free" ? null : stale;
  // Phoenix would queue it: the question takes the button's place, and focus.
  const queueId = useFocusedHeading(
    from === "phoenix" && !queued && !state.busy && wouldQueue(state.problem),
  );
  const name = (source: Source) =>
    source === "free" ? i18n.t("funds.from.free") : i18n.t(`funds.to.${source}`);
  const submit = (queue: boolean) => {
    if (amount !== null) {
      setQueued(queue);
      setSigned(amount);
      setSignedAfter(queue ? null : stateFor(funds, withdrawn(funds.reading.model, from, amount)));
      void withdrawInstructions(funds, wallet, from, amount, max, queue).then((instructions) =>
        send(wallet, instructions),
      );
    }
  };

  const sent = signed ?? amount;
  if (state.phase === "confirmed" && sent !== null) {
    return (
      <Done
        title={i18n.t(queued ? "funds.withdraw.queued.done.title" : "funds.withdraw.done.title")}
        body={i18n.t(queued ? "funds.withdraw.queued.done.body" : "funds.withdraw.done.body", {
          amount: tokens(sent),
        })}
        signature={state.signature}
        account={account}
        go={go}
        again={{ label: i18n.t("funds.withdraw.more.button"), run: again }}
        after={signedAfter}
      />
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
  // What each source holds, and how much of it can leave.
  const holds: Record<Source, bigint> = {
    free: funds.reading.model.idle + funds.unclaimed,
    kamino: funds.reading.model.jlp / 1_000n,
    phoenix: funds.reading.model.margin,
  };
  const described = (source: Source) => {
    // As the field's "Available" and the button say it: one precision on the screen.
    const amount = (value: bigint) =>
      i18n.token(value, DECIMALS, { symbol: SOURCE_SYMBOL[source] });
    return limits[source] >= holds[source]
      ? i18n.t("funds.from.holds.description", { held: amount(holds[source]) })
      : i18n.t("funds.from.limited.description", {
          held: amount(holds[source]),
          max: amount(limits[source]),
        });
  };
  const change =
    before === null || after === null
      ? null
      : stateChange(before, after, funds.settings.mode, i18n);
  return (
    <OwnerForm
      change={change}
      invalid={text !== "" && amount === null}
      locked={state.busy}
      send={
        queueing ? (
          <Card title={i18n.t("funds.withdraw.queued.done.title")} headingId={queueId}>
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
                // JLP out leaves the shorts larger than what they hedge: no undo but to add it back.
                variant={dangerous(change) || change?.hedge === "over" ? "danger" : "primary"}
                busy={state.busy}
                unavailable={
                  unavailable ??
                  (amount === null
                    ? i18n.t(text === "" ? "funds.amount.empty.note" : "funds.amount.fix.note")
                    : null)
                }
                onClick={() => submit(false)}
              >
                {amount === null
                  ? i18n.t("funds.withdraw.button")
                  : i18n.t("funds.withdraw.amount.button", { amount: tokens(amount) })}
              </Button>
            </div>
            <Sending state={state} />
          </>
        )
      }
    >
      <p>{i18n.t("funds.withdraw.lead")}</p>
      {held.length > 1 ? (
        <Choice
          legend={i18n.t("funds.from.label")}
          layout="stack"
          options={held.map((value) => ({
            value,
            label: name(value),
            description: described(value),
          }))}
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
      {from === "kamino" && hasPositions(funds.reading.model) ? (
        <p className="note">{i18n.t("funds.withdraw.kamino.shorts.note")}</p>
      ) : null}
      <AmountField
        text={text}
        onChange={(next) => {
          setText(next);
          reset();
        }}
        max={max}
        symbol={symbol}
        available={i18n.t("funds.available.withdraw", { amount: tokens(max) })}
        {...(limited === undefined
          ? {}
          : {
              tooMuch: limited,
              // What the maximum does, in the autopilot's own terms.
              limit:
                from === "phoenix"
                  ? i18n.t("funds.withdraw.limit.phoenix.note", {
                      min: i18n.bps(funds.settings.trading.min),
                    })
                  : i18n.t("funds.withdraw.limit.kamino.note", {
                      load: i18n.bps(loadAtMax(funds, max)),
                      trigger: i18n.bps(funds.settings.lending.trigger),
                    }),
            })}
        worth={from === "kamino" ? (units) => jlpWorth(funds, units) : undefined}
      />
      {from === "free" && funds.unclaimed > 0n ? (
        <p className="note">
          {i18n.t("funds.withdraw.unclaimed.note", { amount: tokens(funds.unclaimed) })}
        </p>
      ) : null}
      <p className="note">
        {i18n.t("funds.withdraw.destination", { address: shortAddress(wallet) })}
      </p>
    </OwnerForm>
  );
}
