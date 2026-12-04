/**
 * `/account/{id}/loan`: the Kamino loan by hand. Borrowed USDC stays in the account as free
 * USDC, from where the owner adds it to Phoenix margin or withdraws it; a repayment comes
 * from the wallet or from that free USDC. Each is one transaction: a borrow and a deposit of
 * margin together name more accounts than a transaction holds by address.
 */
import { NETWORK_FEE } from "@ballast/sdk/risk";
import { Button, Card, Choice, Preview, stateChange, useI18n } from "@ballast/ui";
import type { Address } from "@solana/kit";
import { useState } from "react";
import { useStaleReason } from "../account.js";
import {
  DECIMALS,
  type Funds,
  type LoanMove,
  loaned,
  loanInstructions,
  loanLimits,
  parseAmount,
  stateFor,
} from "../funds.js";
import { useTransaction } from "../tx.js";
import { AmountField, Owned, Sending } from "./fundsParts.js";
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
  const { state, send, reset } = useTransaction();
  const [move, setMove] = useState<LoanMove>(first);
  const [text, setText] = useState("");
  const max = limits[move];
  const usdc = (amount: bigint) => i18n.token(amount, DECIMALS, { symbol: "USDC" });
  const parsed = parseAmount(text, max);
  const amount = "amount" in parsed ? parsed.amount : null;
  const account = funds.reading.address;
  const borrowing = move === "borrow";
  const stale = useStaleReason(account, i18n);

  if (state.phase === "confirmed" && amount !== null) {
    return (
      <Card title={i18n.t(borrowing ? "loan.borrow.done.title" : "loan.repay.done.title")}>
        <p>
          {i18n.t(borrowing ? "loan.borrow.done.body" : "loan.repay.done.body", {
            amount: usdc(amount),
          })}
        </p>
        <div className="actions">
          {borrowing ? (
            <>
              <Button
                variant="primary"
                onClick={() => go({ screen: "account", account, page: "deposit" })}
              >
                {i18n.t("funds.deposit.button")}
              </Button>
              <Button onClick={() => go({ screen: "account", account, page: "withdraw" })}>
                {i18n.t("funds.withdraw.button")}
              </Button>
            </>
          ) : (
            <Button variant="primary" onClick={() => go({ screen: "account", account })}>
              {i18n.t("nav.overview")}
            </Button>
          )}
          <Button onClick={again}>{i18n.t("loan.button")}</Button>
        </div>
      </Card>
    );
  }
  const before = stateFor(funds, funds.reading.model);
  const after = amount === null ? null : stateFor(funds, loaned(funds.reading.model, move, amount));
  return (
    <div className="check-found">
      <p>{i18n.t("loan.debt.note", { debt: i18n.usd(funds.reading.model.debt) })}</p>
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
      <AmountField
        text={text}
        onChange={(next) => {
          setText(next);
          reset();
        }}
        max={max}
        symbol="USDC"
        {...(borrowing ? { tooMuch: i18n.t("loan.borrow.limited", { max: usdc(max) }) } : {})}
      />
      {before === null || after === null ? null : (
        <Preview
          change={stateChange(before, after, funds.settings.mode, i18n)}
          fees={i18n.usd(NETWORK_FEE, { rounding: "awayFromZero" })}
        />
      )}
      <div className="actions">
        <Button
          variant="primary"
          busy={state.busy}
          // Repaying lowers risk, so it stays available on data that is out of date.
          unavailable={borrowing ? stale : null}
          onClick={() => {
            if (amount !== null) {
              void loanInstructions(funds, wallet, move, amount).then((instructions) =>
                send(wallet, instructions),
              );
            }
          }}
        >
          {i18n.t(borrowing ? "loan.borrow.button" : "loan.repay.button")}
        </Button>
      </div>
      <Sending state={state} />
    </div>
  );
}
