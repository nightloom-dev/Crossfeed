/**
 * `/account/{id}/close` (`docs/ux/flows.md`, 8, «Закрыть всё»): what closing everything
 * would do, step by step, what would return to the wallet and what it would cost, from the
 * account as the chain has it. The estimate only: sending the steps needs the program on
 * mainnet, and until then the button says so instead of pretending.
 */
import { Button, Card, closeSteps, StatusLine, useI18n } from "@ballast/ui";
import type { Address as SolanaAddress } from "@solana/kit";
import { forgetAccounts, useAccount } from "../account.js";
import { EXAMPLE } from "../rpc.js";
import { useWallet } from "../wallet.js";
import { ReadError, Reading, Title } from "./parts.js";

export function CloseAll({ account }: { readonly account: SolanaAddress | typeof EXAMPLE }) {
  const i18n = useI18n();
  const read = useAccount(account);
  const { connected } = useWallet();
  const title = <Title>{i18n.t("closeAll.title")}</Title>;
  if (read.status === "loading") {
    return (
      <>
        {title}
        <Reading>{i18n.t("account.loading")}</Reading>
      </>
    );
  }
  if (read.status === "error") {
    return (
      <>
        {title}
        <ReadError retry={forgetAccounts} />
      </>
    );
  }
  const shown = read.status === "done" ? read.account : null;
  const view = shown?.state?.closeAll ?? null;
  if (shown === null || view === null) {
    return (
      <>
        {title}
        <p>{i18n.t(shown === null ? "account.notFound.body" : "closeAll.empty")}</p>
      </>
    );
  }
  const steps = closeSteps(view.steps, i18n);
  const sold = view.steps.find((step) => step.step === "repayDebt")?.sold ?? 0n;
  const reason =
    account === EXAMPLE
      ? "closeAll.start.example"
      : shown.owner !== connected?.address
        ? "closeAll.start.readOnly"
        : "closeAll.start.notYet";
  return (
    <div className="screen close-all">
      {title}
      <p className="lead">{i18n.t("closeAll.intro")}</p>
      <Card title={i18n.t("common.estimate.label")} className="card-close">
        <p className="close-figure">
          {i18n.t("closeAll.estimate", { amount: i18n.usd(view.returned) })}
        </p>
        <p className="secondary">
          {i18n.t("closeAll.costs", {
            amount: i18n.usd(view.costs, { rounding: "awayFromZero" }),
          })}
        </p>
        <h3 className="label">{i18n.t("closeAll.steps.title")}</h3>
        <ol className="close-steps">
          {steps.map((step, index) => (
            <li key={step.step}>
              <span className="close-step-number" aria-hidden="true">
                {index + 1}
              </span>
              <span className="step-label">{step.label}</span>
              <span className="step-detail">{step.detail}</span>
            </li>
          ))}
        </ol>
        {sold > 0n ? (
          <StatusLine tone="info">
            {i18n.t("closeAll.sellCollateral.body", {
              slippage: i18n.bps(shown.settings.maxSlippage),
            })}
          </StatusLine>
        ) : null}
      </Card>
      <div className="actions">
        <Button variant="primary" unavailable={i18n.t(reason)} onClick={() => {}}>
          {i18n.t("closeAll.start.button")}
        </Button>
      </div>
    </div>
  );
}
