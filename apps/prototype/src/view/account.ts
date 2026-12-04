/**
 * Which state and which mode's view are in force after what the participant did.
 */
import type { Session } from "../app/session.js";
import type { ActionRecord, Mode, ModeView, Scenario, State, Suggestion } from "../model/data.js";

/** What the account screens show now. */
export interface Current {
  /** `null` for an empty account, or once everything is closed. */
  readonly state: State | null;
  readonly mode: Mode;
  /** The view of the mode in force: its actions in flight and its headroom. */
  readonly view: ModeView | null;
  /** The autopilot's actions on their way: only when it protects. */
  readonly acting: readonly ActionRecord[];
  /** The warn-only suggestion, until the participant has done it. */
  readonly suggestion: Suggestion | null;
}

export function currentOf(scenario: Scenario, session: Session): Current {
  const mode = session.mode;
  const state = session.closed
    ? null
    : session.suggestionDone && scenario.suggestion !== null
      ? scenario.suggestion.after
      : scenario.now;
  if (state === null) {
    return { state, mode, view: null, acting: [], suggestion: null };
  }
  const view = mode === "protect" ? state.protect : state.notActing;
  return {
    state,
    mode,
    view,
    acting: view.acting,
    suggestion: mode === "warnOnly" && !session.suggestionDone ? scenario.suggestion : null,
  };
}
