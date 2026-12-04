/**
 * The bot's commands: what a chat wrote, and what to answer. Following an account takes
 * no signature: a chat asks for itself, and what it is told is what anyone reads on the
 * chain.
 */
import { shortAddress } from "@ballast/copy";
import { isAddress } from "@solana/kit";
import { MAX_ACCOUNTS, type Store } from "./store.js";
import type { Command } from "./telegram.js";
import { i18n, literal } from "./words.js";

/** In place of an address after `/start`: the example, as on the site. */
const EXAMPLE = "example";

const COMMANDS = ["watch", "unwatch", "list", "status", "example", "test", "stop", "help"] as const;

/** The bot's menu. */
export const MENU: readonly Command[] = COMMANDS.map((command) => ({
  command,
  description: i18n.t(`notify.bot.command.${command}.label`),
}));

const usage = (command: string) => `/${command} <address>`;

export interface Answer {
  /** Messages to send, in Telegram's HTML style. */
  readonly texts: readonly string[];
  /** Play the example to the chat after them. */
  readonly example?: true;
  /** Read these accounts and tell the chat how each stands. */
  readonly status?: readonly string[];
}

const say = (...paragraphs: readonly string[]): Answer => ({ texts: [paragraphs.join("\n\n")] });

/**
 * Answers `text` from `chat`, changing what `store` keeps about it. `live`: the program is
 * on the chain and the notifier reads it; until then the bot says there is nothing to
 * report.
 */
export function answer(text: string, chat: number, store: Store, live: boolean): Answer {
  const [head = "", argument] = text.trim().split(/\s+/u);
  // In a group Telegram adds the bot's name: `/watch@name`.
  const command = head.startsWith("/") ? head.slice(1).split("@")[0]?.toLowerCase() : null;
  const notLive = live ? [] : [literal(i18n.t("notify.bot.notLive.note"))];

  const watch = (address: string | undefined): Answer => {
    if (address === undefined) {
      return say(literal(i18n.t("notify.bot.address.hint", { usage: usage("watch") })));
    }
    if (!isAddress(address)) {
      return say(literal(i18n.t("notify.bot.address.invalid")));
    }
    const account = shortAddress(address);
    switch (store.follow(chat, address)) {
      case "done":
        return say(literal(i18n.t("notify.bot.watch.done.body", { account })), ...notLive);
      case "already":
        return say(literal(i18n.t("notify.bot.watch.already.body", { account })));
      case "limit":
        return say(literal(i18n.t("notify.bot.watch.limit.body", { max: String(MAX_ACCOUNTS) })));
    }
  };

  switch (command) {
    case null:
      // An address alone is the account to follow.
      return isAddress(head) ? watch(head) : say(literal(i18n.t("notify.bot.unknown.body")));
    case "start":
      // The site's link carries the account: `t.me/<bot>?start=<address>`.
      if (argument === EXAMPLE) {
        return { texts: [], example: true };
      }
      if (argument !== undefined) {
        return watch(argument);
      }
      return say(
        literal(i18n.t("notify.bot.start.body")),
        literal(i18n.t("notify.bot.start.hint")),
        ...notLive,
        literal(i18n.t("notify.bot.privacy.note")),
      );
    case "watch":
      return watch(argument);
    case "unwatch": {
      if (argument === undefined) {
        return say(literal(i18n.t("notify.bot.address.hint", { usage: usage("unwatch") })));
      }
      return store.unfollow(chat, argument)
        ? say(literal(i18n.t("notify.bot.unwatch.done.body", { account: shortAddress(argument) })))
        : say(literal(i18n.t("notify.bot.unwatch.unknown.body")));
    }
    case "list": {
      const followed = store.of(chat);
      return followed.length === 0
        ? say(literal(i18n.t("notify.bot.list.empty")))
        : say(
            [
              literal(i18n.t("notify.bot.list.title")),
              ...followed.map((one) => `<code>${literal(one)}</code>`),
            ].join("\n"),
          );
    }
    case "status": {
      if (!live) {
        return say(...notLive);
      }
      if (argument !== undefined && !isAddress(argument)) {
        return say(literal(i18n.t("notify.bot.address.invalid")));
      }
      const asked = argument === undefined ? store.of(chat) : [argument];
      return asked.length === 0
        ? say(literal(i18n.t("notify.bot.list.empty")))
        : { texts: [], status: asked };
    }
    case "example":
      return { texts: [], example: true };
    case "test":
      return say(literal(i18n.t("notify.test.message")));
    case "stop":
      store.forget(chat);
      return say(literal(i18n.t("notify.bot.stop.done.body")));
    case "help":
      return say(
        MENU.map(
          ({ command: name, description }) =>
            `${literal(name === "watch" || name === "unwatch" ? usage(name) : `/${name}`)}: ${literal(description)}`,
        ).join("\n"),
        literal(i18n.t("notify.bot.privacy.note")),
      );
    default:
      return say(literal(i18n.t("notify.bot.unknown.body")));
  }
}
