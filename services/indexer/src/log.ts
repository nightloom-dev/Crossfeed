/**
 * Structured logs: one JSON object a line, with a level, a message and fields. Every secret
 * the indexer was given is replaced wherever it appears, whatever an error quoted: an RPC's
 * address holds its API key. Nothing about who reads the API is ever logged (ADR 0017,
 * "Privacy").
 */

export type Level = "info" | "warn" | "error";

export type Fields = Readonly<Record<string, unknown>>;

export interface Log {
  info(message: string, fields?: Fields): void;
  warn(message: string, fields?: Fields): void;
  error(message: string, fields?: Fields): void;
}

/** A log that writes lines to `write`, with `secrets` replaced by "[secret]". */
export function jsonLog(
  secrets: readonly string[],
  write: (line: string) => void,
  now: () => Date = () => new Date(),
): Log {
  const hidden = secrets.filter((secret) => secret.length > 0);
  const redact = (text: string) =>
    hidden.reduce((result, secret) => result.replaceAll(secret, "[secret]"), text);
  const value = (_: string, v: unknown): unknown => {
    if (typeof v === "string") {
      return redact(v);
    }
    if (typeof v === "bigint") {
      return v.toString();
    }
    return v instanceof Error ? redact(v.message) : v;
  };
  const emit = (level: Level, message: string, fields: Fields = {}) => {
    // Values are redacted before they are quoted, and the line after, for what quoting changed.
    const line = JSON.stringify({ time: now().toISOString(), level, message, ...fields }, value);
    write(redact(line));
  };
  return {
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
  };
}

/** A log that writes nothing, for tests that do not read it. */
export const silentLog: Log = { info: () => {}, warn: () => {}, error: () => {} };
