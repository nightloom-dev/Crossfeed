/**
 * The facilitator's bar: not part of Ballast. It chooses the scenario, the language and
 * the theme, turns disruptions on (data out of date, a venue with problems, a wallet that
 * rejects), moves the clock an hour ahead to pass the timelock, starts the scenario again
 * and hides itself. Every choice is in the address, so any state of a session is a link.
 */
import type { Locale } from "@ballast/copy";
import { useId } from "react";
import { useI18n, useNow, usePrototype } from "../app/context.js";
import { SCENARIO_IDS, type ThemeChoice } from "../app/route.js";
import type { ScenarioId, Venue } from "../model/data.js";

const LOCALES = ["ru", "en"] as const satisfies readonly Locale[];
const THEMES = ["light", "dark"] as const satisfies readonly ThemeChoice[];
const VENUES = ["kamino", "phoenix"] as const satisfies readonly Venue[];

/** The value a select uses for "none" or "as the system has it". */
const NONE = "";

export function PrototypeBar() {
  const { route, navigate, restart, dispatch } = usePrototype();
  const i18n = useI18n();
  const now = useNow();
  const hideNoteId = useId();
  return (
    <aside className="proto-bar" aria-label={i18n.p("bar.label")}>
      <div className="proto-bar-inner">
        <div className="proto-bar-head">
          <p className="proto-bar-title">{i18n.p("bar.title")}</p>
          <p className="proto-bar-note">{i18n.p("bar.note")}</p>
        </div>
        <div className="proto-bar-controls">
          <label className="proto-field">
            <span>{i18n.p("bar.scenario.label")}</span>
            <select
              value={route.scenario}
              onChange={(event) => navigate({ scenario: event.target.value as ScenarioId })}
            >
              {SCENARIO_IDS.map((id) => (
                <option key={id} value={id}>
                  {i18n.p(`scenario.${id}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="proto-field">
            <span>{i18n.t("settings.language.label")}</span>
            <select
              value={route.lang ?? NONE}
              onChange={(event) => {
                const value = event.target.value;
                navigate({ lang: LOCALES.find((locale) => locale === value) ?? null });
              }}
            >
              <option value={NONE}>{i18n.p("bar.lang.auto")}</option>
              {LOCALES.map((locale) => (
                <option key={locale} value={locale} lang={locale}>
                  {i18n.p(`bar.lang.${locale}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="proto-field">
            <span>{i18n.t("settings.theme.label")}</span>
            <select
              value={route.theme ?? NONE}
              onChange={(event) => {
                const value = event.target.value;
                navigate({ theme: THEMES.find((theme) => theme === value) ?? null });
              }}
            >
              <option value={NONE}>{i18n.t("settings.theme.system")}</option>
              <option value="light">{i18n.t("settings.theme.light")}</option>
              <option value="dark">{i18n.t("settings.theme.dark")}</option>
            </select>
          </label>
          <fieldset className="proto-group">
            <legend>{i18n.p("bar.overlays.label")}</legend>
            <label className="proto-check">
              <input
                type="checkbox"
                checked={route.stale}
                onChange={(event) => navigate({ stale: event.target.checked })}
              />
              <span>{i18n.t("banner.stale.title")}</span>
            </label>
            <label className="proto-check">
              <input
                type="checkbox"
                checked={route.walletRejects}
                onChange={(event) => navigate({ walletRejects: event.target.checked })}
              />
              <span>{i18n.p("bar.walletRejects.label")}</span>
            </label>
            <label className="proto-field">
              <span>{i18n.p("bar.degraded.label")}</span>
              <select
                value={route.degraded ?? NONE}
                onChange={(event) => {
                  const value = event.target.value;
                  navigate({ degraded: VENUES.find((venue) => venue === value) ?? null });
                }}
              >
                <option value={NONE}>{i18n.p("bar.degraded.none")}</option>
                <option value="kamino">{i18n.t("venue.kamino")}</option>
                <option value="phoenix">{i18n.t("venue.phoenix")}</option>
              </select>
            </label>
          </fieldset>
          <div className="proto-actions">
            <p className="proto-clock">{i18n.p("bar.clock", { time: i18n.time(new Date(now)) })}</p>
            <button
              type="button"
              className="button button-regular button-small"
              onClick={() => dispatch({ type: "skipped", minutes: 60, at: Date.now() })}
            >
              {i18n.p("bar.skip.button")}
            </button>
            <button type="button" className="button button-regular button-small" onClick={restart}>
              {i18n.p("bar.reset.button")}
            </button>
            <button
              type="button"
              className="button button-quiet button-small"
              aria-describedby={hideNoteId}
              onClick={() => navigate({ bar: false })}
            >
              {i18n.p("bar.hide.button")}
            </button>
            <p id={hideNoteId} className="proto-bar-note">
              {i18n.p("bar.hide.note")}
            </p>
          </div>
        </div>
      </div>
    </aside>
  );
}
