/**
 * Telegram's Bot API, as much of it as the notifier uses. The bot's token is part of every
 * URL, so nothing here lets a URL, or an error that may quote one, into a message or a log.
 */

/** Telegram refused a request, or the request did not reach it. */
export class TelegramError extends Error {
  constructor(
    readonly method: string,
    /** Telegram's error code, which is HTTP's; 0 when the request did not reach it. */
    readonly code: number,
    description: string,
    /** How many seconds Telegram asks to wait, when it limits the rate. */
    readonly retryAfter: number | null = null,
  ) {
    super(`${method}: ${description}`);
    this.name = "TelegramError";
  }
}

/** What the notifier reads of an update: a message's chat and text. */
export interface Update {
  readonly update_id: number;
  readonly message?: { readonly chat: { readonly id: number }; readonly text?: string };
}

export interface Command {
  readonly command: string;
  readonly description: string;
}

export interface Telegram {
  /** Waits for updates from `offset` on, up to Telegram's long-poll timeout. */
  updates(offset: number): Promise<readonly Update[]>;
  /** Sends `html` (Telegram's HTML style) to `chat`. */
  send(chat: number, html: string): Promise<void>;
  /** Sets the bot's menu of commands. */
  setCommands(commands: readonly Command[]): Promise<void>;
}

/** How long Telegram holds a `getUpdates` open, in seconds. */
const LONG_POLL = 50;

export function telegram(token: string, request: typeof fetch = fetch): Telegram {
  async function call<T>(method: string, params: object, timeout = 15_000): Promise<T> {
    let response: Response;
    try {
      response = await request(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      // The cause may quote the URL, and the URL holds the token: it is not passed on.
      throw new TelegramError(method, 0, "the request did not reach Telegram");
    }
    const body = (await response.json().catch(() => null)) as {
      readonly ok?: boolean;
      readonly result?: T;
      readonly error_code?: number;
      readonly description?: string;
      readonly parameters?: { readonly retry_after?: number };
    } | null;
    if (body?.ok !== true) {
      throw new TelegramError(
        method,
        body?.error_code ?? response.status,
        body?.description ?? "an answer that is not Telegram's",
        body?.parameters?.retry_after ?? null,
      );
    }
    return body.result as T;
  }
  return {
    updates: (offset) =>
      call(
        "getUpdates",
        { offset, timeout: LONG_POLL, allowed_updates: ["message"] },
        (LONG_POLL + 10) * 1_000,
      ),
    send: async (chat, html) => {
      await call("sendMessage", {
        chat_id: chat,
        text: html,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      });
    },
    setCommands: async (commands) => {
      await call("setMyCommands", { commands });
    },
  };
}
