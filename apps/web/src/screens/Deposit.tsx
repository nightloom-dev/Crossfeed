/**
 * `/account/{id}/deposit`: the token, the amount and where it goes, what that does to the
 * account's risk, then one transaction the owner signs. Margin also comes from the account's
 * own free USDC.
 */
import type { State } from "@ballast/sdk/risk";
import { Button, Card, Choice, stateChange, useI18n } from "@ballast/ui";
import type { Address } from "@solana/kit";
import { useState } from "react";
import {
  DECIMALS,
  type Destination,
  deposited,
  depositInstructions,
  type Funds,
  jlpWorth,
  parseAmount,
  reopenKaminoInstructions,
  stateFor,
  TOKENS,
} from "../funds.js";
import { useTransaction } from "../tx.js";
import { AmountField, Done, FundsTabs, GetJlp, Owned, OwnerForm, Sending } from "./fundsParts.js";
import type { Go } from "./parts.js";

export function Deposit({
  account,
  go,
  initial,
  fromFree = false,
}: {
  readonly account: Address;
  readonly go: Go;
  /** The amount the field starts with: where advice named one. */
  readonly initial?: string | undefined;
  /** Whether it starts as margin from the account's free USDC: after a loan, for one. */
  readonly fromFree?: boolean;
}) {
  const i18n = useI18n();
  return (
    <Owned
      account={account}
      go={go}
      title={i18n.t("funds.title")}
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
          <Form
            funds={funds}
            wallet={wallet}
            open={open}
            first={first}
            go={go}
            again={again}
            initial={initial ?? ""}
            fromFree={fromFree && open.includes("phoenix")}
          />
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
  initial,
  fromFree: startFree,
}: {
  readonly funds: Funds;
  readonly wallet: Address;
  readonly open: readonly Destination[];
  readonly first: Destination;
  readonly go: Go;
  readonly again: () => void;
  readonly initial: string;
  readonly fromFree: boolean;
}) {
  const i18n = useI18n();
  const { state, send } = useTransaction();
  // klend closed the obligation ("Close everything"): it is created again first, in a
  // transaction of its own, since it and the deposit don't fit in one.
  const reopening = useTransaction();
  const [to, setTo] = useState<Destination>(startFree ? "phoenix" : first);
  const [text, setText] = useState(initial);
  // Margin may come from the USDC the account already holds: what it borrowed, for one.
  const [fromFree, setFromFree] = useState(startFree);
  // The amount sent for signature: what the success screen names, whatever the field holds.
  const [signed, setSigned] = useState<bigint | null>(null);
  // The account as the preview showed it after signing, and whether it left the hedge short.
  const [outcome, setOutcome] = useState<{
    readonly after: State | null;
    readonly unhedged: boolean;
  } | null>(null);
  const { symbol } = TOKENS[to];
  const idle = funds.reading.model.idle;
  const free = to === "phoenix" && idle > 0n && fromFree;
  const max = free ? idle : funds.available[to];
  const parsed = parseAmount(text, max);
  const amount = "amount" in parsed ? parsed.amount : null;
  const account = funds.reading.address;
  const reopen = to === "kamino" && funds.obligationClosed && reopening.state.phase !== "confirmed";

  const sent = signed ?? amount;
  if (state.phase === "confirmed" && sent !== null) {
    return (
      <Done
        title={i18n.t("funds.deposit.done.title")}
        body={i18n.t("funds.deposit.done.body", {
          amount: i18n.token(sent, DECIMALS, { symbol }),
          where: i18n.t(`funds.to.${to}`),
        })}
        signature={state.signature}
        account={account}
        go={go}
        again={{ label: i18n.t("funds.deposit.more.button"), run: again }}
        after={outcome?.after ?? null}
        next={
          outcome?.unhedged === true
            ? {
                label: i18n.t("strategy.rebalance.title"),
                run: () => go({ screen: "account", account, page: "hedge" }),
              }
            : undefined
        }
      />
    );
  }
  const before = stateFor(funds, funds.reading.model);
  const after =
    amount === null ? null : stateFor(funds, deposited(funds.reading.model, to, amount, free));
  const change =
    before === null || after === null
      ? null
      : stateChange(before, after, funds.settings.mode, i18n);
  return (
    <OwnerForm
      change={change}
      invalid={text !== "" && amount === null}
      locked={state.busy || reopening.state.busy}
      send={
        <>
          {reopen ? <p className="note">{i18n.t("funds.deposit.reopen.note")}</p> : null}
          <div className="actions">
            <Button
              variant="primary"
              busy={state.busy || reopening.state.busy}
              unavailable={
                amount === null
                  ? i18n.t(text === "" ? "funds.amount.empty.note" : "funds.amount.fix.note")
                  : null
              }
              onClick={() => {
                if (amount !== null) {
                  setSigned(amount);
                  setOutcome({ after, unhedged: change?.hedge === "under" });
                  void (async () => {
                    if (
                      reopen &&
                      !(await reopening.send(wallet, reopenKaminoInstructions(funds, wallet)))
                    ) {
                      return;
                    }
                    await send(wallet, await depositInstructions(funds, wallet, to, amount, free));
                  })();
                }
              }}
            >
              {amount === null
                ? i18n.t("funds.deposit.button")
                : i18n.t("funds.deposit.amount.button", {
                    amount: i18n.token(amount, DECIMALS, { symbol }),
                  })}
            </Button>
          </div>
          {reopening.state.phase === "idle" && !reopening.state.busy ? null : (
            <Sending state={reopening.state} />
          )}
          <Sending state={state} />
        </>
      }
    >
      <p>{i18n.t("funds.deposit.lead")}</p>
      {open.length > 1 ? (
        <Choice
          legend={i18n.t("funds.to.label")}
          layout="stack"
          options={open.map((value) => ({
            value,
            label: i18n.t(`funds.to.${value}`),
            description: i18n.t(`funds.to.${value}.description`),
          }))}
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
          layout="stack"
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
      <AmountField
        text={text}
        onChange={setText}
        max={max}
        symbol={symbol}
        // Where the amount comes from: the wallet, or the account's own free USDC.
        available={i18n.t(fromFree ? "funds.available.account" : "funds.available.wallet", {
          amount: i18n.token(max, DECIMALS, { symbol }),
        })}
        worth={to === "kamino" ? (units) => jlpWorth(funds, units) : undefined}
      />
      {to === "kamino" && max === 0n ? <GetJlp /> : null}
    </OwnerForm>
  );
}
