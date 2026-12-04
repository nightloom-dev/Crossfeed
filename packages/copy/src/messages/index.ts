import { account } from "./account.js";
import { autopilot } from "./autopilot.js";
import { channels } from "./channels.js";
import { common } from "./common.js";
import { entry } from "./entry.js";
import { glossary } from "./glossary.js";
import { operations } from "./operations.js";

export type { Message, Messages } from "./message.js";

/** The catalog in parts, as it is written. Keys never repeat across parts (a test checks). */
export const sections = { common, entry, account, autopilot, operations, channels, glossary };

/** Every message, by key. */
export const messages = {
  ...common,
  ...entry,
  ...account,
  ...autopilot,
  ...operations,
  ...channels,
  ...glossary,
};

/** The key of a message in the catalog. */
export type MessageKey = keyof typeof messages;

/** Whether `key` names a message in the catalog. */
export function isMessageKey(key: string): key is MessageKey {
  return Object.hasOwn(messages, key);
}
