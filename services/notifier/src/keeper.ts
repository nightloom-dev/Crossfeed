/**
 * What the keeper knows of an account and the chain does not (ADR 0012, "What the owner
 * hears"): its answer at `GET /accounts/{address}`, and what of it followers are told.
 *
 * A notice is given once for an episode, the time an account has needed something done: the
 * status's `outOfBandSince`. The keeper's `reason` is an operator's text and may quote an
 * RPC's error: it is never read here.
 */

/** What followers are told from the keeper's status. */
export type KeeperNotice = "uncross" | "noInstruction" | "waiting" | "broken";

/** The part of the keeper's status the notifier reads. */
export interface KeeperStatus {
  readonly outcome: string;
  /** What the keeper sent, or what fails: a remedy, `uncross`, a withdrawal's step. */
  readonly what: string | null;
  /** Since when the account has needed something done, as the keeper wrote it; `null` if it does not. */
  readonly episode: string | null;
  /** The same in milliseconds. */
  readonly since: number | null;
  /** When the keeper last checked the account, in milliseconds; `null` if never. */
  readonly checkedAt: number | null;
}

const REMEDIES = new Set(["topUpTrading", "reduceTrading", "repayLending", "returnExcess"]);

/** A status older than this says nothing of now: the keeper checks every 30 seconds. */
const STALE = 120_000;
/**
 * How long an account must have needed something before a wait or a refusal is told: a
 * payout a few seconds late, or Phoenix's pause after a deposit, passes on its own.
 */
const HOLD = 120_000;

const time = (value: unknown): number | null => {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(at) ? null : at;
};

/** The keeper's answer about `account` as a status; `null` for anything else. */
export function parseStatus(account: string, body: unknown): KeeperStatus | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const {
    account: about,
    outcome,
    detail,
    outOfBandSince,
    checkedAt,
  } = body as Record<string, unknown>;
  if (about !== account || typeof outcome !== "string") {
    return null;
  }
  const what =
    typeof detail === "object" && detail !== null ? (detail as { what?: unknown }).what : null;
  const since = time(outOfBandSince);
  return {
    outcome,
    what: typeof what === "string" ? what : null,
    episode: since === null ? null : String(outOfBandSince),
    since,
    checkedAt: time(checkedAt),
  };
}

/**
 * What followers are told of `status` at `now`; `null` for nothing: the account is in its
 * band, the status is stale, or the outcome is one the chain's events tell or the notifier
 * does not know (a new outcome is skipped).
 */
export function noticeOf(status: KeeperStatus, now: number): KeeperNotice | null {
  if (status.since === null || status.checkedAt === null || now - status.checkedAt > STALE) {
    return null;
  }
  const held = now - status.since >= HOLD;
  switch (status.outcome) {
    case "sent":
    case "landed":
      return status.what === "uncross" ? "uncross" : null;
    case "noInstruction":
      return "noInstruction";
    // Known limit: the withdrawal's second step writes over `waiting` within seconds, in the same
    // field of the keeper's status, so a poll rarely sees it; it is told reliably once the
    // keeper keeps the two apart.
    case "waiting":
      return held ? "waiting" : null;
    case "broken":
      // A withdrawal's step that fails is not about the band: it waits for that change too.
      return held && status.what !== null && REMEDIES.has(status.what) ? "broken" : null;
    default:
      return null;
  }
}

/** Reads the keeper's status of `account` at `url`; `null` if the keeper does not follow it. */
export async function readStatus(
  url: string,
  account: string,
  get: typeof fetch = fetch,
): Promise<KeeperStatus | null> {
  const response = await get(`${url}/accounts/${account}`, { signal: AbortSignal.timeout(5_000) });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`the keeper answered HTTP ${response.status}`);
  }
  return parseStatus(account, await response.json());
}
