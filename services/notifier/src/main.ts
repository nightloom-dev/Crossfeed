/**
 * The notifier: answers the bot's commands, and tells an account's followers what the
 * autopilot did on it. Configured by the environment (`.env.example`); neither the bot's
 * token nor the RPC's or the keeper's address is ever written to the log.
 */

import { shortAddress } from "@ballast/copy";
import { loadBallastMath } from "@ballast/math";
import { BALLAST_PROGRAM_ADDRESS, readAccount, readHistory, readingState } from "@ballast/sdk";
import type { HealthLevel } from "@ballast/sdk/risk";
import { type Address, createSolanaRpc, type Signature } from "@solana/kit";
import { answer, MENU } from "./bot.js";
import { noticeOf, readStatus } from "./keeper.js";
import { Store } from "./store.js";
import { TelegramError, telegram } from "./telegram.js";
import { healthChanged, news } from "./watch.js";
import {
  eventMessage,
  exampleMessages,
  i18n,
  keeperMessage,
  literal,
  notable,
  standingMessage,
} from "./words.js";

/** How often followed accounts are read, in milliseconds. */
const CHECK_EVERY = 20_000;
/** Between two messages of the example: Telegram takes about one a second to a chat. */
const EXAMPLE_PACE = 1_500;

const env = (name: string): string | null => process.env[name]?.trim() || null;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const token = env("TELEGRAM_BOT_TOKEN");
if (token === null) {
  console.error("TELEGRAM_BOT_TOKEN is not set: copy .env.example to .env and fill it in.");
  process.exit(1);
}
const rpcUrl = env("RPC_URL");
const site = siteOf(env("SITE_URL"));
const keeperUrl = keeperOf(env("KEEPER_URL"));

/** The keeper's address without a slash at its end: `/accounts/{address}` is added to it. */
function keeperOf(url: string | null): string | null {
  if (url === null) {
    return null;
  }
  if (!/^https?:$/u.test(new URL(url).protocol)) {
    throw new Error("KEEPER_URL must be an http or https address");
  }
  return url.replace(/\/+$/u, "");
}

/** Messages link only to the site named in the configuration, and only over HTTPS. */
function siteOf(url: string | null): string | null {
  if (url === null) {
    return null;
  }
  const { protocol, hostname, origin } = new URL(url);
  if (protocol !== "https:" && hostname !== "localhost") {
    throw new Error("SITE_URL must be an https address");
  }
  return origin;
}

/** A line of the log, with nothing secret in it whatever an error quoted. */
function log(what: string, error?: unknown): void {
  const why = error === undefined ? "" : `: ${error instanceof Error ? error.message : error}`;
  const line = [token, rpcUrl, keeperUrl].reduce<string>(
    (text, secret) => (secret === null ? text : text.replaceAll(secret, "[secret]")),
    `${what}${why}`,
  );
  console.log(`${new Date().toISOString()} ${line}`);
}

const store = new Store(env("NOTIFIER_STORE") ?? "data/subscriptions.json");
const bot = telegram(token);
const rpc = rpcUrl === null ? null : createSolanaRpc(rpcUrl);
/** The program is on the chain the RPC reads: there is something to report. */
let live = false;

/** Sends `html` to `chat`. A chat that blocked the bot is forgotten. */
async function deliver(chat: number, html: string): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await bot.send(chat, html);
      return;
    } catch (error) {
      if (error instanceof TelegramError && error.code === 403) {
        store.forget(chat);
        return;
      }
      if (error instanceof TelegramError && error.retryAfter !== null && attempt === 0) {
        await sleep(error.retryAfter * 1_000);
        continue;
      }
      log("a message was not sent", error);
      return;
    }
  }
}

/** How `account` stands on `chain`: `state` is `null` if it holds nothing; `undefined` if it is not there. */
async function standing(chain: NonNullable<typeof rpc>, account: string) {
  const reading = await readAccount(chain, account as Address);
  return reading === null
    ? undefined
    : {
        state: readingState(reading, await loadBallastMath()),
        protecting: reading.account.settings.mode === "protect",
      };
}

/** Tells `chat` how each of `accounts` stands. */
async function tellStatus(chat: number, accounts: readonly string[]): Promise<void> {
  for (const account of accounts) {
    const named = { account: shortAddress(account) };
    try {
      const found = rpc === null ? undefined : await standing(rpc, account);
      await deliver(
        chat,
        found === undefined
          ? literal(i18n.t("notify.bot.status.none.body", named))
          : found.state === null
            ? literal(i18n.t("notify.bot.status.empty.body", named))
            : standingMessage(account, found.state, found.protecting, site),
      );
    } catch (error) {
      log("an account's standing was not read", error);
      await deliver(chat, literal(i18n.t("notify.bot.status.failed.body", named)));
    }
  }
}

let example: Promise<readonly string[]> | null = null;
const playing = new Set<number>();

/** Plays the example to `chat`, one message at a time. */
async function playExample(chat: number): Promise<void> {
  if (playing.has(chat)) {
    await deliver(chat, i18n.t("notify.bot.example.busy.body"));
    return;
  }
  playing.add(chat);
  try {
    example ??= loadBallastMath().then(exampleMessages);
    for (const html of await example) {
      await deliver(chat, html);
      await sleep(EXAMPLE_PACE);
    }
  } catch (error) {
    example = null;
    log("the example was not played", error);
  } finally {
    playing.delete(chat);
  }
}

/** Answers what chats write, for as long as the process lives. */
async function commands(): Promise<never> {
  let offset = 0;
  for (;;) {
    try {
      for (const update of await bot.updates(offset)) {
        offset = update.update_id + 1;
        const text = update.message?.text;
        if (update.message === undefined || text === undefined) {
          continue;
        }
        const chat = update.message.chat.id;
        const reply = answer(text, chat, store, live);
        for (const html of reply.texts) {
          await deliver(chat, html);
        }
        if (reply.example) {
          void playExample(chat);
        }
        if (reply.status) {
          void tellStatus(chat, reply.status);
        }
      }
    } catch (error) {
      log("reading the bot's updates failed", error);
      await sleep(
        error instanceof TelegramError && error.retryAfter ? error.retryAfter * 1_000 : 5_000,
      );
    }
  }
}

/** Reads followed accounts and tells their followers, for as long as the process lives. */
async function watching(chain: NonNullable<typeof rpc>): Promise<never> {
  for (;;) {
    try {
      if (!live) {
        const program = await chain
          .getAccountInfo(BALLAST_PROGRAM_ADDRESS, {
            encoding: "base64",
            dataSlice: { offset: 0, length: 0 },
          })
          .send();
        live = program.value?.executable === true;
        if (live) {
          log("the program is on the chain: following accounts");
        }
      }
      for (const account of live ? store.accounts() : []) {
        try {
          const { events, cursor } = await news(
            (options) => readHistory(chain, account as Address, options),
            store.cursor(account) as Signature | null | undefined,
          );
          for (const event of events.filter(notable)) {
            for (const chat of store.followers(account)) {
              await deliver(chat, eventMessage(event, site));
            }
          }
          store.setCursor(account, cursor);
          // After what happened, how the account stands now: a venue nearing its limit is
          // told before the autopilot or a liquidator acts on it.
          const found = await standing(chain, account);
          const state = found?.state ?? null;
          const was = store.health(account);
          const now = state?.health ?? null;
          if (found !== undefined && state !== null && healthChanged(was, now)) {
            const told = standingMessage(
              account,
              state,
              found.protecting,
              site,
              was as HealthLevel,
            );
            for (const chat of store.followers(account)) {
              await deliver(chat, told);
            }
          }
          store.setHealth(account, now);
        } catch (error) {
          // The cursor stays: the next check reads the same transactions again.
          log("an account was not read", error);
        }
      }
    } catch (error) {
      log("the chain was not read", error);
    }
    await sleep(CHECK_EVERY);
  }
}

/**
 * Asks the keeper about followed accounts and tells their followers what only it knows, for
 * as long as the process lives.
 */
async function keeping(keeper: string): Promise<never> {
  for (;;) {
    for (const account of store.accounts()) {
      try {
        const status = await readStatus(keeper, account);
        const notice = status === null ? null : noticeOf(status, Date.now());
        if (
          status?.episode != null &&
          notice !== null &&
          store.tell(account, status.episode, notice)
        ) {
          for (const chat of store.followers(account)) {
            await deliver(chat, keeperMessage(notice, account, site));
          }
        }
      } catch (error) {
        // A keeper that is down is down for every account: one line, and the next check.
        log("the keeper's status was not read", error);
        break;
      }
    }
    await sleep(CHECK_EVERY);
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => process.exit(0));
}
await bot.setCommands(MENU).catch((error: unknown) => log("the bot's menu was not set", error));
log(rpc === null ? "started; RPC_URL is not set, so no account is read" : "started");
await Promise.all([
  commands(),
  ...(rpc === null ? [] : [watching(rpc)]),
  ...(keeperUrl === null ? [] : [keeping(keeperUrl)]),
]);
