/**
 * What the participant has done in a scenario: the autopilot's mode and a change waiting
 * for the timelock, the warn-only suggestion done, everything closed, and how far the
 * prototype's clock has been moved ahead. Starting the scenario again starts a new
 * session.
 *
 * Times are milliseconds on the prototype's clock: the real clock plus the minutes the
 * facilitator skipped.
 */
import type { Mode } from "../model/data.js";

export const MINUTE = 60_000;

export interface Session {
  /** The autopilot's mode in force. */
  readonly mode: Mode;
  /** A change that weakens protection, waiting for the timelock. */
  readonly pending: PendingChange | null;
  /** What became of the last change, until the participant has seen it. */
  readonly notice: Notice | null;
  /** The participant did what the autopilot suggested in the warn-only mode. */
  readonly suggestionDone: boolean;
  /** "Close everything" has finished: the account is empty. */
  readonly closed: boolean;
  /** When the scenario started, on the real clock. The data's times count back from it. */
  readonly start: number;
  /** Minutes the clock has been moved ahead. */
  readonly skipped: number;
}

export interface PendingChange {
  readonly from: Mode;
  readonly to: Mode;
  /** When it takes effect, on the prototype's clock. */
  readonly due: number;
}

export type Notice =
  /** A change took effect: at once, or when its timelock ran out. */
  | { readonly kind: "applied"; readonly from: Mode; readonly to: Mode }
  /** The participant cancelled the pending change. */
  | { readonly kind: "cancelled" };

export type SessionEvent =
  /** A mode change was signed at `at` (real clock); it waits `delay` minutes, or none. */
  | {
      readonly type: "modeChanged";
      readonly to: Mode;
      readonly delay: number | null;
      readonly at: number;
    }
  | { readonly type: "pendingCancelled" }
  | { readonly type: "suggestionDone" }
  | { readonly type: "closed" }
  /** The facilitator moved the clock ahead at `at` (real clock). */
  | { readonly type: "skipped"; readonly minutes: number; readonly at: number }
  /** Time passed: the real clock reads `at`. */
  | { readonly type: "ticked"; readonly at: number }
  | { readonly type: "noticeSeen" };

/** A new session of a scenario whose autopilot is in `mode`, started at `start`. */
export function startSession(mode: Mode, start: number): Session {
  return {
    mode,
    pending: null,
    notice: null,
    suggestionDone: false,
    closed: false,
    start,
    skipped: 0,
  };
}

/** The prototype's clock when the real one reads `real`. */
export function clockOf(session: Session, real: number): number {
  return real + session.skipped * MINUTE;
}

/** The session after `event`. */
export function reduce(session: Session, event: SessionEvent): Session {
  switch (event.type) {
    case "modeChanged": {
      if (event.delay === null) {
        // A change that tightens protection replaces any pending one and applies at once.
        return {
          ...session,
          mode: event.to,
          pending: null,
          notice: { kind: "applied", from: session.mode, to: event.to },
        };
      }
      return {
        ...session,
        pending: {
          from: session.mode,
          to: event.to,
          due: clockOf(session, event.at) + event.delay * MINUTE,
        },
        notice: null,
      };
    }
    case "pendingCancelled":
      return session.pending === null
        ? session
        : { ...session, pending: null, notice: { kind: "cancelled" } };
    case "suggestionDone":
      return { ...session, suggestionDone: true };
    case "closed":
      return { ...session, closed: true };
    case "skipped":
      return settle({ ...session, skipped: session.skipped + event.minutes }, event.at);
    case "ticked":
      return settle(session, event.at);
    case "noticeSeen":
      return session.notice === null ? session : { ...session, notice: null };
  }
}

/** Applies the pending change if its time has come by `real` (the real clock). */
function settle(session: Session, real: number): Session {
  const { pending } = session;
  if (pending === null || clockOf(session, real) < pending.due) {
    return session;
  }
  return {
    ...session,
    mode: pending.to,
    pending: null,
    notice: { kind: "applied", from: pending.from, to: pending.to },
  };
}
