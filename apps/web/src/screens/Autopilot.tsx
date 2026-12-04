/**
 * `/account/{id}/autopilot` (`docs/ux/information-architecture.md`, «Автопилот»): the mode,
 * each explained, and a pending change with its countdown. A change is signed after its
 * "before → after"; one that weakens protection waits for the program's delay, and until
 * then the owner can cancel it.
 */
import type { Mode, Settings } from "@ballast/math";
import {
  applySettingsInstruction,
  isKnownSettings,
  SETTINGS_DELAY_SECONDS,
  updateSettingsInstruction,
} from "@ballast/sdk";
import { NETWORK_FEE } from "@ballast/sdk/risk";
import {
  Button,
  Card,
  Choice,
  modeChange,
  Preview,
  StatusLine,
  TxStatus,
  useI18n,
} from "@ballast/ui";
import type { Address } from "@solana/kit";
import { useState } from "react";
import { type Funds, settledMode, stateFor, useFunds } from "../funds.js";
import { problemText, useTransaction } from "../tx.js";
import { useWallet } from "../wallet.js";
import { type Go, ReadError, Reading, Title } from "./parts.js";

const MODES = ["protect", "warnOnly", "off"] as const satisfies readonly Mode[];

export function Autopilot({ account, go }: { readonly account: Address; readonly go: Go }) {
  const i18n = useI18n();
  const { connected } = useWallet();
  const wallet = connected?.address ?? null;
  const [attempt, setAttempt] = useState(0);
  return (
    <>
      <Title>{i18n.t("autopilot.title")}</Title>
      <div className="actions">
        <Button variant="quiet" onClick={() => go({ screen: "account", account })}>
          {i18n.t("nav.overview")}
        </Button>
      </div>
      <Read
        key={`${wallet}-${attempt}`}
        account={account}
        wallet={wallet}
        go={go}
        again={() => setAttempt((n) => n + 1)}
      />
    </>
  );
}

function Read({
  account,
  wallet,
  go,
  again,
}: {
  readonly account: Address;
  readonly wallet: Address | null;
  readonly go: Go;
  readonly again: () => void;
}) {
  const i18n = useI18n();
  // Anyone may look: the account is read for its own address when no wallet is connected.
  const state = useFunds(account, wallet ?? account);
  switch (state.status) {
    case "loading":
      return <Reading>{i18n.t("account.loading")}</Reading>;
    case "error":
      return <ReadError retry={again} />;
    case "none":
      return (
        <Card title={i18n.t("account.notFound.title")}>
          <p>{i18n.t("account.notFound.body")}</p>
        </Card>
      );
    case "done": {
      const { funds } = state;
      const owner = funds.reading.account.owner === wallet ? wallet : null;
      return (
        <div className="check-found">
          {owner === null ? (
            <StatusLine tone="info">
              {i18n.t("banner.readOnly.title")}. {i18n.t("banner.readOnly.body")}
            </StatusLine>
          ) : null}
          {wallet === null ? (
            <div className="actions">
              <Button onClick={() => go({ screen: "connect" })}>
                {i18n.t("wallet.connect.button")}
              </Button>
            </div>
          ) : null}
          <PendingCard funds={funds} wallet={wallet} owner={owner} again={again} />
          <ModeCard funds={funds} owner={owner} again={again} />
        </div>
      );
    }
  }
}

/** The mode a stored mode shows as; one a newer program wrote has no name here. */
const named = (mode: Mode | number): Mode | null => (typeof mode === "string" ? mode : null);

function ModeCard({
  funds,
  owner,
  again,
}: {
  readonly funds: Funds;
  readonly owner: Address | null;
  readonly again: () => void;
}) {
  const i18n = useI18n();
  const { state, send } = useTransaction();
  const { settings } = funds;
  // The choice shows the mode that will be in force: the pending one, if a change waits.
  const settled = settledMode(funds);
  const [draft, setDraft] = useState<Mode>(settled);
  const next: Settings = { ...settings, mode: draft };
  const increase = funds.rule.isRiskIncrease(settings, next);
  // Back to the mode in force is the pending change's cancellation, which has its own button.
  const changing = draft !== settled && draft !== settings.mode;
  const account = funds.reading.address;

  if (state.phase === "confirmed") {
    return (
      <Card title={i18n.t("autopilot.mode.label")}>
        <StatusLine tone="good">
          {increase
            ? i18n.t("autopilot.settings.delayed.body", {
                delay: i18n.period(SETTINGS_DELAY_SECONDS * 1_000),
              })
            : i18n.t("autopilot.settings.immediate.body")}
        </StatusLine>
        <div className="actions">
          <Button onClick={again}>{i18n.t("common.continue.button")}</Button>
        </div>
      </Card>
    );
  }
  return (
    <Card title={i18n.t("autopilot.mode.label")} className="card-mode">
      <Choice<Mode>
        legend={i18n.t("autopilot.mode.label")}
        legendHidden
        layout="stack"
        className="mode-choice"
        options={MODES.map((mode) => ({
          value: mode,
          label: i18n.t(`autopilot.mode.${mode}`),
          description: i18n.t(`autopilot.mode.${mode}.description`),
        }))}
        value={draft}
        onChange={setDraft}
      />
      {changing && owner !== null ? (
        <>
          <p>
            <strong>
              {i18n.t("autopilot.change.mode", {
                from: i18n.t(`autopilot.mode.${settings.mode}`),
                to: i18n.t(`autopilot.mode.${draft}`),
              })}
            </strong>
          </p>
          <Preview
            change={modeChange(
              stateFor(funds, funds.reading.model),
              settings.mode,
              draft,
              increase,
              i18n,
            )}
            fees={i18n.usd(NETWORK_FEE, { rounding: "awayFromZero" })}
          />
          <p>
            {increase
              ? `${i18n.t("autopilot.settings.delayed.body", {
                  delay: i18n.period(SETTINGS_DELAY_SECONDS * 1_000),
                })} ${i18n.t("autopilot.settings.whyDelay.body")}`
              : i18n.t("autopilot.settings.immediate.body")}
          </p>
          <div className="actions">
            <Button
              variant="primary"
              busy={state.busy}
              onClick={() =>
                void send(owner, [updateSettingsInstruction({ owner, account, settings: next })])
              }
            >
              {i18n.t("tx.sign.button")}
            </Button>
          </div>
        </>
      ) : null}
      <TxStatus phase={state.phase} />
      <Problem state={state} />
    </Card>
  );
}

/**
 * A change that waits for its delay: what it is and when it takes effect. The owner can
 * cancel it; once it is due, anyone with a wallet can apply it.
 */
function PendingCard({
  funds,
  wallet,
  owner,
  again,
}: {
  readonly funds: Funds;
  readonly wallet: Address | null;
  readonly owner: Address | null;
  readonly again: () => void;
}) {
  const i18n = useI18n();
  const { state, send } = useTransaction();
  const { pending } = funds.reading.account;
  if (pending === null) {
    return null;
  }
  const account = funds.reading.address;
  const at = Number(pending.effectiveAt) * 1_000;
  const remaining = at - Date.now();
  const to = named(pending.settings.mode);
  const change =
    to !== null && to !== funds.settings.mode
      ? i18n.t("autopilot.change.mode", {
          from: i18n.t(`autopilot.mode.${funds.settings.mode}`),
          to: i18n.t(`autopilot.mode.${to}`),
        })
      : i18n.t("autopilot.change.settings");
  if (state.phase === "confirmed") {
    return (
      <Card title={i18n.t("autopilot.pending.title")}>
        <div className="actions">
          <Button onClick={again}>{i18n.t("common.continue.button")}</Button>
        </div>
        <TxStatus phase={state.phase} />
      </Card>
    );
  }
  return (
    <Card title={i18n.t("autopilot.pending.title")}>
      {remaining > 0 ? (
        <p>
          {i18n.t("autopilot.pending.body", {
            change,
            remaining: i18n.duration(remaining),
            time: i18n.time(new Date(at)),
          })}
        </p>
      ) : (
        <p>
          {change}. {i18n.t("autopilot.pending.due.body")}
        </p>
      )}
      <div className="actions">
        {remaining <= 0 && wallet !== null ? (
          <Button
            variant="primary"
            busy={state.busy}
            onClick={() => void send(wallet, [applySettingsInstruction({ account })])}
          >
            {i18n.t("autopilot.pending.apply.button")}
          </Button>
        ) : null}
        {owner !== null && isKnownSettings(funds.reading.account.settings) ? (
          <Button
            busy={state.busy}
            onClick={() =>
              // The settings in force are no change: the program applies them at once and
              // clears the pending ones.
              void send(owner, [
                updateSettingsInstruction({ owner, account, settings: funds.settings }),
              ])
            }
          >
            {i18n.t("autopilot.pending.cancel.button")}
          </Button>
        ) : null}
      </div>
      <TxStatus phase={state.phase} />
      <Problem state={state} />
    </Card>
  );
}

function Problem({ state }: { readonly state: ReturnType<typeof useTransaction>["state"] }) {
  const i18n = useI18n();
  return state.problem === undefined ? null : (
    <p className="field-error tone-critical" role="alert">
      {state.landed
        ? i18n.t("tx.failed.body", { reason: problemText(i18n, state.problem) })
        : problemText(i18n, state.problem)}
    </p>
  );
}
