/**
 * `/account/{id}/deposit` (`docs/ux/information-architecture.md`, «Пополнить и вывести»): the
 * token, the amount and where it goes, what that does to the account's risk, then one
 * transaction the owner signs. Margin also comes from the account's own free USDC.
 */
import { NETWORK_FEE } from "@ballast/sdk/risk";
import { Button, Card, Choice, Preview, stateChange, useI18n } from "@ballast/ui";
import type { Address } from "@solana/kit";
import { useState } from "react";
import {
  DECIMALS,
  type Destination,
  deposited,
  depositInstructions,
  type Funds,
  parseAmount,
  stateFor,
  TOKENS,
} from "../funds.js";
import { useTransaction } from "../tx.js";
import { AmountField, FundsTabs, Owned, Sending } from "./fundsParts.js";
import type { Go } from "./parts.js";

export function Deposit({ account, go }: { readonly account: Address; readonly go: Go }) {
  const i18n = useI18n();
  return (
    <Owned
      account={account}
      go={go}
      title={i18n.t("funds.deposit.title")}
      lead={<FundsTabs account={account} go={go} current="deposit" />}
    >
      {(funds, wallet, again) => {
        const open = (["kamino", "phoenix"] as const).filter((venue) => funds[venue] !== null);
        const [first] = open;
        return first === undefined ? (
          <Card title={i18n.t("funds.deposit.title")}>
            <p>{i18n.t("funds.noVenue.body")}</p>
          </Card>
        ) : (
          <Form funds={funds} wallet={wallet} open={open} first={first} go={go} again={again} />
        );
      }}
    </Owned>
  );
}

function Form({
  funds,
  wallet,
  open,
  first,
  go,
  again,
}: {
  readonly funds: Funds;
  readonly wallet: Address;
  readonly open: readonly Destination[];
  readonly first: Destination;
  readonly go: Go;
  readonly again: () => void;
}) {
  const i18n = useI18n();
  const { state, send } = useTransaction();
  const [to, setTo] = useState<Destination>(first);
  const [text, setText] = useState("");
  // Margin may come from the USDC the account already holds: what it borrowed, for one.
  const [fromFree, setFromFree] = useState(false);
  const { symbol } = TOKENS[to];
  const idle = funds.reading.model.idle;
  const free = to === "phoenix" && idle > 0n && fromFree;
  const max = free ? idle : funds.available[to];
  const parsed = parseAmount(text, max);
  const amount = "amount" in parsed ? parsed.amount : null;
  const account = funds.reading.address;

  if (state.phase === "confirmed" && amount !== null) {
    return (
      <Card title={i18n.t("funds.deposit.done.title")}>
        <p>
          {i18n.t("funds.deposit.done.body", {
            amount: i18n.token(amount, DECIMALS, { symbol }),
            where: i18n.t(`funds.to.${to}`),
          })}
        </p>
        <div className="actions">
          <Button variant="primary" onClick={() => go({ screen: "account", account })}>
            {i18n.t("nav.overview")}
          </Button>
          <Button onClick={again}>{i18n.t("funds.deposit.button")}</Button>
        </div>
      </Card>
    );
  }
  const before = stateFor(funds, funds.reading.model);
  const after =
    amount === null ? null : stateFor(funds, deposited(funds.reading.model, to, amount, free));
  return (
    <div className="check-found">
      <p>{i18n.t("funds.deposit.lead")}</p>
      {open.length > 1 ? (
        <Choice
          legend={i18n.t("funds.to.label")}
          options={open.map((value) => ({ value, label: i18n.t(`funds.to.${value}`) }))}
          value={to}
          onChange={(next) => {
            setTo(next);
            setText("");
          }}
        />
      ) : (
        <p>
          {i18n.t("funds.to.label")}: {i18n.t(`funds.to.${to}`)}
        </p>
      )}
      {to === "phoenix" && idle > 0n ? (
        <Choice
          legend={i18n.t("funds.from.label")}
          options={[
            { value: "wallet", label: i18n.t("funds.from.wallet") },
            { value: "free", label: i18n.t("funds.from.free") },
          ]}
          value={fromFree ? "free" : "wallet"}
          onChange={(next) => {
            setFromFree(next === "free");
            setText("");
          }}
        />
      ) : null}
      <AmountField text={text} onChange={setText} max={max} symbol={symbol} />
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
          onClick={() => {
            if (amount !== null) {
              void depositInstructions(funds, wallet, to, amount, free).then((instructions) =>
                send(wallet, instructions),
              );
            }
          }}
        >
          {i18n.t("funds.deposit.button")}
        </Button>
      </div>
      <Sending state={state} />
    </div>
  );
}
