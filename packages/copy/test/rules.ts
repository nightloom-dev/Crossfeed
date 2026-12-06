/**
 * The rules every message obeys, in one place: `catalog.test.ts` checks them, the
 * generated glossary page lists the phrases we never say, and `docs/ux/voice-and-tone.md`
 * explains why.
 */
import type { Locale } from "../src/locale.js";

/** Something the interface never writes. */
export interface Forbidden {
  /** Matches the forbidden text in what a reader sees. */
  readonly pattern: RegExp;
  /** The forbidden text as a person would quote it, for the glossary page. */
  readonly says: string;
  /** Why not, in the locale's language. */
  readonly why: string;
}

/**
 * Promises Ballast cannot keep, and requests no honest interface makes. Negated forms
 * (“doesn’t guarantee”, «не гарантирует», “never share your seed phrase”) are allowed:
 * disclosures and safety tips need them.
 */
export const NEVER_SAY: Readonly<Record<Locale, readonly Forbidden[]>> = {
  ru: [
    {
      pattern: /(?<!не\s)гарантир/iu,
      says: "«гарантируем», «гарантированно»",
      why: "Ballast снижает риск, но ничего не гарантирует.",
    },
    {
      pattern: /без\s+риска|безрисков/iu,
      says: "«без риска», «безрисковый»",
      why: "Риск есть всегда: площадки, цены, сеть.",
    },
    {
      pattern: /защищ\S*\s+от\s+ликвидац|ликвидаци\S*\s+не\s+будет/iu,
      says: "«защищён от ликвидации», «ликвидации не будет»",
      why: "Автопилот снижает риск ликвидации, но не исключает её.",
    },
    {
      pattern:
        /(?<!не\s)(?:введите|вставьте|укажите|сообщите|отправьте|пришлите)[^.]*(?:seed|сид-|секретн\S*\s+фраз|приватн\S*\s+ключ)/iu,
      says: "«введите seed-фразу», «пришлите приватный ключ»",
      why: "Ballast никогда не просит seed-фразу и ключи. Так говорят мошенники.",
    },
    {
      pattern: /!/u,
      says: "«!»",
      why: "Спокойный тон: восклицания звучат как паника или реклама.",
    },
    {
      pattern: /\p{Extended_Pictographic}/u,
      says: "эмодзи",
      why: "Статус передаём словом и формой, а не картинкой.",
    },
  ],
  en: [
    {
      pattern: /(?<!(?:not|never|no|n’t)\s)guarantee/iu,
      says: "“guaranteed”, “we guarantee”",
      why: "Ballast lowers risk but guarantees nothing.",
    },
    {
      pattern: /risk[-\s]free|(?<![\p{L}\p{N}])no\s+risk(?![\p{L}\p{N}])/iu,
      says: "“risk-free”, “no risk”",
      why: "There is always risk: venues, prices, the network.",
    },
    {
      pattern: /liquidation[-\s]proof|can’t\s+be\s+liquidated|protected\s+from\s+liquidation/iu,
      says: "“liquidation-proof”, “can’t be liquidated”",
      why: "The autopilot lowers the risk of liquidation but doesn’t rule it out.",
    },
    {
      pattern:
        /(?<!(?:never|not|don’t)\s)(?:enter|paste|type|share|send|provide)[^.]*(?:seed|recovery\s+phrase|secret\s+phrase|private\s+key)/iu,
      says: "“enter your seed phrase”, “send your private key”",
      why: "Ballast never asks for a seed phrase or keys. Scammers do.",
    },
    { pattern: /!/u, says: "“!”", why: "A calm tone: exclamation marks read as panic or an ad." },
    {
      pattern: /\p{Extended_Pictographic}/u,
      says: "emoji",
      why: "Status is told by words and shapes, not pictures.",
    },
  ],
};

/** Typography of what a reader sees, by locale. */
export const TYPOGRAPHY: Readonly<Record<Locale, readonly Forbidden[]>> = {
  ru: [
    { pattern: /["']/u, says: "\" '", why: "Кавычки — «ёлочки»; апостроф в ICU — служебный." },
    { pattern: /[“”„]/u, says: "“ ”", why: "Кавычки в русском тексте — «ёлочки»." },
    { pattern: /\.\.\./u, says: "...", why: "Многоточие — один знак «…»." },
    { pattern: / {2}/u, says: "два пробела", why: "Лишний пробел." },
    {
      pattern: /\s[,.:;?)…]|\(\s/u,
      says: "пробел у знака",
      why: "Пробел перед знаком препинания.",
    },
    { pattern: /\s-\s/u, says: " - ", why: "Между словами — тире « — », а не дефис." },
    {
      pattern: /\d ?%/u,
      says: "100%",
      why: "Перед знаком процента — неразрывный пробел, как в числах из форматтера: «71 %».",
    },
    { pattern: /(?<!\p{L})(?:еще|ее)(?!\p{L})/iu, says: "еще, ее", why: "Пишем «ещё», «её»." },
    { pattern: /(?<!\p{L})сч[е]т(?:ом)?(?!\p{L})/iu, says: "счет", why: "Пишем «счёт»." },
  ],
  en: [
    {
      pattern: /["']/u,
      says: "\" '",
      why: "Curly quotes and the ’ apostrophe; ' is ICU’s escape.",
    },
    { pattern: /[«»„]/u, says: "« »", why: "English text uses “curly quotes”." },
    { pattern: /\.\.\./u, says: "...", why: "An ellipsis is one character: …" },
    { pattern: / {2}/u, says: "double space", why: "A stray space." },
    {
      pattern: /\s[,.:;?)…]|\(\s/u,
      says: "space at punctuation",
      why: "Space before punctuation.",
    },
    { pattern: /\s-\s/u, says: " - ", why: "Between words, a dash —, not a hyphen." },
    { pattern: /\d\s%/u, says: "100 %", why: "No space before the percent sign: 71%." },
    { pattern: /\p{Script=Cyrillic}/u, says: "Cyrillic", why: "Cyrillic letters in English text." },
  ],
};

/**
 * What kind of text a key holds, told by the last of its segments that names a kind:
 * `autopilot.action.reduceTrading.why.margin` is a sentence because of `why`. A key that
 * names no kind (`trade.side.long`) is checked by every rule but these.
 */
export const KEY_KINDS = {
  /** Headings, labels, buttons and names: fragments, without a final period or colon. */
  fragment: ["title", "label", "button", "term", "name"],
  /** Explanations and errors: sentences, ending with `.`, `?` or `…`. */
  sentence: [
    "body",
    "description",
    "hint",
    "note",
    "why",
    "definition",
    "invalid",
    "error",
    "disclosure",
    "summary",
    "empty",
  ],
} as const;

/** The kind a key promises, if any. */
export function kindOf(key: string): keyof typeof KEY_KINDS | undefined {
  const segments = key.split(".");
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i] ?? "";
    for (const kind of ["fragment", "sentence"] as const) {
      if ((KEY_KINDS[kind] as readonly string[]).includes(segment)) {
        return kind;
      }
    }
  }
  return undefined;
}

/** How a sentence ends: a period, a question or an ellipsis, maybe inside quotes. */
export const SENTENCE_END = /[.?…][»”)]?$/u;

/** How a fragment never ends. */
export const FRAGMENT_END = /[.:;,]$/u;

/**
 * How a text ends, for comparing locales: a translation that ends differently from its
 * original (a period in one, none in the other) is almost always a slip in one of them.
 */
export function endingOf(text: string): "sentence" | "colon" | "open" {
  if (SENTENCE_END.test(text)) {
    return "sentence";
  }
  return text.endsWith(":") ? "colon" : "open";
}

/**
 * Error messages: everything under `error.`, and the bodies of errors, failures,
 * expiries and cancellations. Each says what happened, what it means for the money and
 * what to do (principle 7), so it has at least two sentences; review checks what they say.
 */
export const ERROR_KEY =
  /^error\.(?!title$)|\.(?:error|failed|expired|rejected)\.body$|Failed\.body$/u;

/** How many sentences a text has, counted by their ends. */
export function sentences(text: string): number {
  return (text.match(/[.?…][»”)]?(?=\s|$)/gu) ?? []).length;
}

/**
 * The longest a button may be in any locale, an argument counted as eight characters:
 * a button longer than this wraps on a 360 px screen.
 */
export const BUTTON_MAX = 32;

/** The labels of the bottom navigation on a phone, and their longest length: five fit at 360 px. */
export const TAB_KEYS = [
  "nav.overview",
  "nav.strategies",
  "nav.trade",
  "nav.autopilot",
  "nav.more",
  "nav.mine",
  "nav.exampleTab",
] as const;
export const TAB_MAX = 12;
