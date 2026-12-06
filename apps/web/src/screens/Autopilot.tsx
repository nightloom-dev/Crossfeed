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
import { SLIPPAGE_CEILING } from "@ballast/sdk/risk";
import {
  Button,
  Card,
  Choice,
  dangerous,
  modeChange,
  Preview,
  SettingsCard,
  StatusLine,
  TxStatus,
  useI18n,
} from "@ballast/ui";
import type { Address } from "@solana/kit";
import { useId, useState } from "react";
import { forgetAccounts, useAccount, useStaleReason } from "../account.js";
import { type Funds, settledMode, stateFor, useFunds } from "../funds.js";
import { EXAMPLE } from "../rpc.js";
import { RouteLink } from "../shell.js";
import { useTransaction } from "../tx.js";
import { useWallet } from "../wallet.js";
import { FEE_BOUND, Problem, SigningNote, TxLink } from "./fundsParts.js";
import { type Go, ReadError, Reading, ReadingCards, Title, useFocusedHeading } from "./parts.js";
import { SettingsEditor } from "./SettingsEditor.js";

const MODES = ["protect", "warnOnly", "off"] as const satisfies readonly Mode[];

export function Autopilot({ account, go }: { readonly account: Address; readonly go: Go }) {
  const i18n = useI18n();
  const { connected } = useWallet();
  const wallet = connected?.address ?? null;
  const [attempt, setAttempt] = useState(0);
  return (
    <>
      <Title>{i18n.t("autopilot.title")}</Title>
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
  // The settings show as values; the owner turns them into a form.
  const [editing, setEditing] = useState(false);
  // While they are edited, what the change does stays in sight in the side column.
  const [outcomeIn, setOutcomeIn] = useState<HTMLElement | null>(null);
  const editId = useId();
  switch (state.status) {
    case "loading":
      return <ReadingCards cards={2}>{i18n.t("account.loading")}</ReadingCards>;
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
      // Beside the settings on a wide screen: where they're told, and what they did. A form
      // being edited stays where the settings were, a little wider, and what it changes takes
      // the side, so that it stays in sight while the values are typed.
      const side = (
        <>
          <NotifyCard account={account} />
          <HistoryLink account={account} go={go} />
        </>
      );
      return (
        <div className="screen-split is-editing">
          <div className="split-main">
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
            {owner !== null && editing ? (
              <SettingsEditor
                funds={funds}
                owner={owner}
                again={again}
                outcomeIn={outcomeIn}
                cancel={() => {
                  setEditing(false);
                  // Back where the form was asked for.
                  requestAnimationFrame(() => document.getElementById(editId)?.focus());
                }}
              />
            ) : (
              <SettingsCard
                settings={funds.settings}
                slippageCeiling={SLIPPAGE_CEILING}
                {...(owner === null
                  ? {}
                  : {
                      action: (
                        <Button id={editId} onClick={() => setEditing(true)}>
                          {i18n.t("autopilot.settings.edit.button")}
                        </Button>
                      ),
                    })}
              />
            )}
          </div>
          <div className="split-side">
            {owner !== null && editing ? (
              <div ref={setOutcomeIn} className="settings-outcome-slot" />
            ) : (
              side
            )}
          </div>
        </div>
      );
    }
  }
}

/** The autopilot's own entries in the history. */
function HistoryLink({
  account,
  go,
}: {
  readonly account: Address | typeof EXAMPLE;
  readonly go: Go;
}) {
  const i18n = useI18n();
  // A card of its own beside Notifications: a link left under another card reads as its.
  return (
    <Card title={i18n.t("autopilot.card.history.button")}>
      <p className="secondary">{i18n.t("autopilot.card.history.body")}</p>
      <p className="card-links">
        <RouteLink
          className="button button-regular"
          to={{ screen: "account", account, page: "history", show: "autopilot" }}
          go={go}
        >
          {i18n.t("autopilot.card.history.link")}
        </RouteLink>
      </p>
    </Card>
  );
}

/**
 * The example account's autopilot: its mode among the three and its settings, read only.
 * An example has nothing to sign.
 */
export function ExampleAutopilot({ go }: { readonly go: Go }) {
  const i18n = useI18n();
  const read = useAccount(EXAMPLE);
  return (
    <>
      <Title>{i18n.t("autopilot.title")}</Title>
      {read.status === "error" ? (
        <ReadError retry={forgetAccounts} />
      ) : read.status !== "done" ? (
        <Reading>{i18n.t("account.loading")}</Reading>
      ) : (
        <>
          {/* Above both columns: what the example can't do, so the columns start level. */}
          <StatusLine tone="info">
            {i18n.t("autopilot.example.note", {
              delay: i18n.period(SETTINGS_DELAY_SECONDS * 1_000),
            })}
          </StatusLine>
          <div className="screen-split">
            <div className="split-main">
              <Card title={i18n.t("autopilot.mode.label")} className="card-mode">
                <ModeList current={read.account.settings.mode} />
              </Card>
              <SettingsCard settings={read.account.settings} slippageCeiling={SLIPPAGE_CEILING} />
            </div>
            <div className="split-side">
              <NotifyCard account={EXAMPLE} />
              <HistoryLink account={EXAMPLE} go={go} />
            </div>
          </div>
        </>
      )}
    </>
  );
}

/** The three modes as a list, the one in force marked: for an account the reader can't change. */
function ModeList({ current }: { readonly current: Mode | number }) {
  const i18n = useI18n();
  return (
    <ul className="mode-list">
      {MODES.map((mode) => (
        <li key={mode} className={mode === current ? "is-current" : ""}>
          <span className="mode-name">
            {i18n.t(`autopilot.mode.${mode}`)}
            {mode === current ? (
              <span className="tag">{i18n.t("autopilot.mode.inForce")}</span>
            ) : null}
          </span>
          <span className="secondary">{i18n.t(`autopilot.mode.${mode}.description`)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Crossfeed's bot in Telegram (`services/notifier`). */
const TELEGRAM_BOT = "trycrossfeedbot";

/**
 * Where the autopilot's actions are told without the site open. The link carries the
 * account to the bot; for the example the bot plays the crash test's messages.
 */
function NotifyCard({ account }: { readonly account: Address | typeof EXAMPLE }) {
  const i18n = useI18n();
  return (
    <Card title={i18n.t("notify.title")}>
      <p>{i18n.t(account === EXAMPLE ? "notify.telegram.example.body" : "notify.telegram.body")}</p>
      {account === EXAMPLE ? null : <p className="note">{i18n.t("notify.telegram.status.note")}</p>}
      <div className="actions">
        <a
          className="button button-regular"
          href={`https://t.me/${TELEGRAM_BOT}?start=${account}`}
          target="_blank"
          rel="noreferrer"
        >
          {i18n.t("notify.telegram.button")}
        </a>
      </div>
    </Card>
  );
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
  // Warn only reaches the owner through the bot alone, which this page can't see: the owner
  // says it answered before the switch is signed.
  const [botAnswered, setBotAnswered] = useState(false);
  const botId = useId();
  const next: Settings = { ...settings, mode: draft };
  const increase = funds.rule.isRiskIncrease(settings, next);
  // Back to the mode in force is the pending change's cancellation, which has its own button.
  const changing = draft !== settled && draft !== settings.mode;
  const change = modeChange(
    stateFor(funds, funds.reading.model),
    settings.mode,
    draft,
    increase,
    i18n,
  );
  const account = funds.reading.address;
  const stale = useStaleReason(account, i18n);
  // Once signed, the result takes the button's place: focus goes to it.
  const doneId = useFocusedHeading(state.phase === "confirmed");

  if (state.phase === "confirmed") {
    // A weaker mode waits: said as scheduled, with when, not as done.
    const at = new Date(Date.now() + SETTINGS_DELAY_SECONDS * 1_000);
    return (
      <Card title={i18n.t("autopilot.mode.label")} headingId={doneId}>
        {increase ? (
          <>
            <StatusLine tone="info">
              {i18n.t("autopilot.scheduled.note", {
                change: i18n.t("autopilot.change.mode", {
                  from: i18n.t(`autopilot.mode.${settings.mode}`),
                  to: i18n.t(`autopilot.mode.${draft}`),
                }),
                time: i18n.time(at),
                delay: i18n.period(SETTINGS_DELAY_SECONDS * 1_000),
              })}
            </StatusLine>
            <p>{i18n.t("autopilot.scheduled.body")}</p>
          </>
        ) : (
          <StatusLine tone="good">{i18n.t("autopilot.settings.immediate.body")}</StatusLine>
        )}
        <TxLink signature={state.signature} />
        <div className="actions">
          <Button onClick={again}>
            {i18n.t(increase ? "autopilot.scheduled.button" : "common.continue.button")}
          </Button>
        </div>
      </Card>
    );
  }
  if (owner === null) {
    // Only the owner changes the mode: anyone else reads it, with nothing to click.
    return (
      <Card title={i18n.t("autopilot.mode.label")} className="card-mode">
        <ModeList current={settings.mode} />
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
          tag:
            mode === settings.mode
              ? i18n.t("autopilot.mode.inForce")
              : mode === draft && changing
                ? i18n.t("autopilot.mode.draft")
                : undefined,
        }))}
        value={draft}
        onChange={setDraft}
        // The mode being signed stays the one chosen.
        disabled={state.busy}
      />
      {/* Warnings that reach no one protect no one: where they come, as soon as it's chosen. */}
      {draft === "warnOnly" ? (
        <StatusLine tone="warning">{i18n.t("autopilot.warnOnly.telegram.note")}</StatusLine>
      ) : null}
      {draft === "warnOnly" && changing ? (
        <div className="bot-check">
          <p>
            <a
              className="button button-regular"
              href={`https://t.me/${TELEGRAM_BOT}?start=${account}`}
              target="_blank"
              rel="noreferrer"
            >
              {i18n.t("notify.telegram.button")}
            </a>
          </p>
          <p className="check-line">
            <input
              id={botId}
              type="checkbox"
              checked={botAnswered}
              onChange={(event) => setBotAnswered(event.target.checked)}
            />
            <label htmlFor={botId}>{i18n.t("autopilot.warnOnly.bot.label")}</label>
          </p>
        </div>
      ) : null}
      {changing ? (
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
            change={change}
            fees={i18n.t("preview.fee.under", { amount: i18n.usd(FEE_BOUND) })}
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
              variant={dangerous(change) ? "danger" : "primary"}
              busy={state.busy}
              // Out-of-date data: nothing that weakens protection.
              unavailable={
                draft === "warnOnly" && !botAnswered
                  ? i18n.t("autopilot.warnOnly.bot.unavailable")
                  : increase
                    ? stale
                    : null
              }
              onClick={() =>
                void send(owner, [updateSettingsInstruction({ owner, account, settings: next })])
              }
            >
              {draft === "off"
                ? i18n.t("autopilot.mode.off.switch.button")
                : i18n.t("autopilot.mode.switch.button", {
                    mode: i18n.t(`autopilot.mode.${draft}`),
                  })}
            </Button>
          </div>
        </>
      ) : null}
      <TxStatus phase={state.phase} />
      <SigningNote state={state} />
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
  const doneId = useFocusedHeading(state.phase === "confirmed");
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
      <Card title={i18n.t("autopilot.pending.title")} headingId={doneId}>
        <TxStatus phase={state.phase} />
        <TxLink signature={state.signature} />
        <div className="actions">
          <Button onClick={again}>{i18n.t("common.continue.button")}</Button>
        </div>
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
      <SigningNote state={state} />
      <Problem state={state} />
    </Card>
  );
}
