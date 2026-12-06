/**
 * `/account/{id}/loan`: the Kamino loan by hand. Borrowed USDC stays in the account as free
 * USDC, from where the owner adds it to Phoenix margin or withdraws it; a repayment comes
 * from the wallet or from that free USDC. Each is one transaction: a borrow and a deposit of
 * margin together name more accounts than a transaction holds by address.
 */
import { KAMINO, type State } from "@ballast/sdk/risk";
import { Button, Card, Choice, dangerous, stateChange, useI18n } from "@ballast/ui";
import type { Address } from "@solana/kit";
import { useState } from "react";
import { useStaleReason } from "../account.js";
import {
  amountText,
  DECIMALS,
  type Funds,
  type LoanMove,
  loaned,
  loanInstructions,
  loanLimits,
  parseAmount,
  stateFor,
} from "../funds.js";
import { useLiveRates } from "../rates.js";
import { useTransaction } from "../tx.js";
import { AmountField, Done, Owned, OwnerForm, Sending } from "./fundsParts.js";
import type { Go } from "./parts.js";

const MOVES = ["borrow", "repayFromWallet", "repayFromFree"] as const satisfies readonly LoanMove[];

export function Loan({ account, go }: { readonly account: Address; readonly go: Go }) {
  const i18n = useI18n();
  return (
    <Owned account={account} go={go} title={i18n.t("loan.title")}>
      {(funds, wallet, again) => {
        const limits = funds.kamino === null ? null : loanLimits(funds);
        const possible = limits === null ? [] : MOVES.filter((move) => limits[move] > 0n);
        const [first] = possible;
        return limits === null || first === undefined ? (
          <Card title={i18n.t("loan.title")}>
            <p>{i18n.t("loan.none.body")}</p>
          </Card>
        ) : (
          <Form
            funds={funds}
            wallet={wallet}
            limits={limits}
            possible={possible}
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
  possible,
  first,
  go,
  again,
}: {
  readonly funds: Funds;
  readonly wallet: Address;
  readonly limits: Readonly<Record<LoanMove, bigint>>;
  readonly possible: readonly LoanMove[];
  readonly first: LoanMove;
  readonly go: Go;
  readonly again: () => void;
}) {
  const i18n = useI18n();
  const today = useLiveRates();
  const { state, send, reset } = useTransaction();
  const [move, setMove] = useState<LoanMove>(first);
  const [text, setText] = useState("");
  // The amount sent for signature: what the success screen names, whatever the field holds.
  const [signed, setSigned] = useState<bigint | null>(null);
  // The account as the preview showed it after signing: the success screen's result.
  const [signedAfter, setSignedAfter] = useState<State | null>(null);
  const max = limits[move];
  const usdc = (amount: bigint) => i18n.token(amount, DECIMALS, { symbol: "USDC" });
  const parsed = parseAmount(text, max);
  const amount = "amount" in parsed ? parsed.amount : null;
  const account = funds.reading.address;
  const borrowing = move === "borrow";
  const stale = useStaleReason(account, i18n);

  const sent = signed ?? amount;
  if (state.phase === "confirmed" && sent !== null) {
    return (
      <Done
        title={i18n.t(borrowing ? "loan.borrow.done.title" : "loan.repay.done.title")}
        body={i18n.t(borrowing ? "loan.borrow.done.body" : "loan.repay.done.body", {
          amount: usdc(sent),
        })}
        signature={state.signature}
        account={account}
        go={go}
        again={{ label: i18n.t("loan.more.button"), run: again }}
        after={signedAfter}
        // Borrowed USDC earns nothing where it waits: the step it is borrowed for, offered.
        next={
          borrowing
            ? {
                label: i18n.t("loan.borrow.next.button", { amount: usdc(sent) }),
                run: () =>
                  go({
                    screen: "account",
                    account,
                    page: "deposit",
                    amount: amountText(sent),
                    fromFree: true,
                  }),
              }
            : undefined
        }
      />
    );
  }
  const before = stateFor(funds, funds.reading.model);
  const after = amount === null ? null : stateFor(funds, loaned(funds.reading.model, move, amount));
  const change =
    before === null || after === null
      ? null
      : stateChange(before, after, funds.settings.mode, i18n);
  // The loan is the autopilot's room to borrow for Phoenix: why a loan moves the headroom.
  const why =
    change === null || change.headroom === null
      ? null
      : i18n.t(borrowing ? "loan.borrow.why.note" : "loan.repay.why.note");
  return (
    <OwnerForm
      change={change}
      why={why}
      invalid={text !== "" && amount === null}
      locked={state.busy}
      send={
        <>
          <div className="actions">
            <Button
              variant={dangerous(change) ? "danger" : "primary"}
              busy={state.busy}
              // Repaying lowers risk, so it stays available on data that is out of date.
              unavailable={
                (borrowing ? stale : null) ??
                (amount === null
                  ? i18n.t(text === "" ? "funds.amount.empty.note" : "funds.amount.fix.note")
                  : null)
              }
              onClick={() => {
                if (amount !== null) {
                  setSigned(amount);
                  setSignedAfter(after);
                  void loanInstructions(funds, wallet, move, amount).then((instructions) =>
                    send(wallet, instructions),
                  );
                }
              }}
            >
              {amount === null
                ? i18n.t(borrowing ? "loan.borrow.button" : "loan.repay.button")
                : i18n.t(borrowing ? "loan.borrow.amount.button" : "loan.repay.amount.button", {
                    amount: usdc(amount),
                  })}
            </Button>
          </div>
          <Sending state={state} />
        </>
      }
    >
      <dl className="rows">
        <div className="row">
          <dt>{i18n.t("loan.debt.label")}</dt>
          <dd className="number">{i18n.usd(funds.reading.model.debt)}</dd>
        </div>
      </dl>
      <Choice
        legend={i18n.t("loan.move.label")}
        layout="stack"
        options={possible.map((value) => ({ value, label: i18n.t(`loan.move.${value}`) }))}
        value={move}
        onChange={(next) => {
          setMove(next);
          setText("");
          reset();
        }}
      />
      {borrowing ? <p className="note">{i18n.t("loan.borrow.where.note")}</p> : null}
      <AmountField
        text={text}
        onChange={(next) => {
          setText(next);
          reset();
        }}
        max={max}
        symbol="USDC"
        {...(borrowing
          ? {
              maxButton: false,
              tooMuch: i18n.t("loan.borrow.limited", { max: usdc(max) }),
              available: i18n.t("loan.borrow.available", { amount: usdc(max) }),
            }
          : {})}
      />
      {borrowing ? (
        <p className="note">
          {i18n.t("loan.borrow.cap.note", {
            capLoad: i18n.bps(
              Math.round(
                (funds.settings.lending.borrowCapLtv * 10_000) / Number(KAMINO.liquidationLtv),
              ),
            ),
            trigger: i18n.bps(funds.settings.lending.trigger),
          })}
        </p>
      ) : null}
      {borrowing &&
      before !== null &&
      after !== null &&
      after.account.kamino.debt > before.account.kamino.debt &&
      today !== null ? (
        <p className="note">
          {i18n.t("loan.borrow.cost.live.note", {
            rate: i18n.rate(Number(today.borrow)),
            yearly: i18n.usd(
              ((after.account.kamino.debt - before.account.kamino.debt) * today.borrow) / 10_000n,
            ),
          })}
        </p>
      ) : borrowing && before !== null && after !== null && after.account.kamino.debt > 0n ? (
        <p className="note">
          {i18n.t("loan.borrow.cost.note", {
            rate: i18n.bps(
              Number((-after.yield.borrowInterest * 10_000n) / after.account.kamino.debt),
            ),
            yearly: i18n.usd(before.yield.borrowInterest - after.yield.borrowInterest),
          })}
        </p>
      ) : null}
    </OwnerForm>
  );
}
