/**
 * The account as every screen sees it: the scenario, what the participant has done, and
 * what follows from both. Also the prototype's stand-ins for time: when the data was
 * last updated and when the bot last checked the account.
 */
import { useMemo } from "react";
import { type Current, currentOf } from "../view/account.js";
import { usePrototype } from "./context.js";
import { MINUTE, type Session } from "./session.js";

/** The data refreshes every ten seconds. */
const REFRESH = 10_000;
/** Out of date: the last update came four minutes before the scenario started. */
const STALE_FOR = 4 * MINUTE;

/** When the account's data was last updated, on the prototype's clock. */
export function lastUpdate(session: Session, now: number, stale: boolean): number {
  return stale ? session.start - STALE_FOR : now - ((now - session.start) % REFRESH);
}

/** When the bot last checked the account: it checks every minute. */
export function lastCheck(session: Session, now: number): number {
  return now - ((now - session.start) % MINUTE);
}

/** When something `minutesAgo` before the scenario started happened, on the prototype's clock. */
export function timeOf(session: Session, minutesAgo: number): number {
  return session.start - minutesAgo * MINUTE;
}

export function useCurrent(): Current {
  const { scenario, session } = usePrototype();
  return useMemo(() => currentOf(scenario, session), [scenario, session]);
}
