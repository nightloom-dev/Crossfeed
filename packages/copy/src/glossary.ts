/**
 * The glossary's rules: what each term is called in code, and what the interface never
 * calls it. Names and definitions are messages (`messages/glossary.ts`); tests check
 * every message against these rules, and generate `docs/ux/glossary.md` from both.
 */
import type { Locale } from "./locale.js";
import type { glossary } from "./messages/glossary.js";

type TermIdOf<K> = K extends `glossary.${infer Id}.term` ? Id : never;

/** A term of the glossary, such as `headroom`. */
export type TermId = TermIdOf<keyof typeof glossary>;

/** What the glossary knows about a term besides its name and definition. */
export interface TermRules {
  /**
   * The concept's name in code, as the code or `ballast-tech.md` has it, so code and
   * interface can be read side by side. Code not written yet takes this name.
   */
  readonly code?: string;
  /**
   * Words the interface never uses for this concept, by locale. Matched without regard
   * to case, as whole words; a `*` at the end of a word matches any ending (`буфер*`
   * matches `буфера`, `безопасн* зон*` matches `безопасной зоны`).
   */
  readonly avoid?: Readonly<Partial<Record<Locale, readonly string[]>>>;
  /** Why, for the generated glossary page. Russian, like the rest of `docs/ux`. */
  readonly note?: string;
}

/** Every term's rules. A term without rules still needs an entry, so none is forgotten. */
export const TERMS: Readonly<Record<TermId, TermRules>> = {
  account: {
    code: "BallastAccount",
    avoid: { ru: ["PDA", "obligation*", "облигаци*"], en: ["PDA", "obligation*"] },
    note: "Счёт — только наш. Аккаунтами называем аккаунты площадок и Solana. Внутренние имена (PDA, obligation) — только в «Технических подробностях».",
  },
  wallet: { code: "owner" },
  venue: { code: "venue" },
  netValue: {
    avoid: { ru: ["эквити"], en: ["equity"] },
    note: "У Phoenix equity — это капитал на площадке. Чтобы не путать, для всего счёта говорим «капитал».",
  },
  headroom: {
    code: "headroom",
    avoid: {
      ru: ["буфер*", "безопасн* зон*", "запас прочности"],
      en: ["runway", "buffer*", "safety zone*", "cushion*"],
    },
    note: "Главная цифра продукта. Одно имя везде, иначе человек решит, что это разные числа.",
  },
  health: {
    avoid: { ru: ["health factor", "хелс*", "фактор здоровья"], en: ["health factor"] },
    note: "У Crossfeed нет одного «health factor»: здоровье — это уровень из четырёх, его выводит правило решений.",
  },
  debtLoad: {
    code: "LendingHealth: debt ÷ liquidation_debt",
    avoid: { ru: ["утилизаци*"], en: ["utilization"] },
    note: "«Утилизация» в кредитных протоколах — загрузка пула, а не займа пользователя.",
  },
  marginLevel: {
    code: "TradingHealth: equity ÷ maintenance",
    avoid: { ru: ["маржин-рейт*", "коэффициент маржи"], en: ["margin ratio"] },
    note: "У бирж margin ratio часто означает обратную величину (требование ÷ капитал). Не используем, чтобы не путать.",
  },
  margin: {},
  maintenanceMargin: { code: "maintenance" },
  collateral: {},
  debt: {
    code: "debt",
    avoid: { ru: ["займ", "заем"] },
    note: "Нормативно — «заём» (и «займа», «займом»). Где можно, говорим «долг».",
  },
  autopilot: {
    code: "decide(), protect_*, return_excess, deleverage",
    avoid: { ru: ["робот*", "ИИ"], en: ["robot*", "AI"] },
    note: "Автопилот — детерминированные правила в программе, а не ИИ и не наш сервер.",
  },
  bot: {
    code: "keeper",
    avoid: { ru: ["кипер*", "keeper*"], en: ["keeper*"] },
  },
  marginBand: { code: "TradingBand" },
  debtBand: { code: "LendingBand" },
  borrowCap: { code: "borrow_cap_ltv" },
  returnThreshold: { code: "return_threshold" },
  slippage: { code: "max_slippage" },
  reductionOrder: {
    code: "DeleverageOrder",
    avoid: { ru: ["делеверидж*", "делевередж*"], en: ["deleverag*"] },
  },
  pendingChange: {
    code: "pending_settings",
    avoid: { ru: ["таймлок*"], en: ["timelock*", "time lock*"] },
    note: "Механизм — таймлок, но человеку важно другое: изменение вступит позже, и его можно отменить.",
  },
  closeEverything: {
    code: "close_*",
    avoid: { ru: ["закрыть все"], en: ["close all"] },
    note: "«Всё» — с «ё»: «закрыть все» читается как «закрыть все позиции», а закрывается весь счёт.",
  },
  strategy: {
    note: "В SDK стратегия — шаблон: инструкции открытия и настройки автопилота по умолчанию. В программе стратегий нет, есть только счёт.",
  },
  hedge: {},
  funding: {
    avoid: { ru: ["funding"] },
    note: "В русском тексте — «фандинг» кириллицей.",
  },
  netYield: {
    avoid: { ru: ["APY", "APR"], en: ["APY", "APR"] },
    note: "Пишем «годовых» и всегда за вычетом расходов, без аббревиатур, которые считают по-разному.",
  },
  liquidation: {},
  withdrawalQueue: {},
  rent: {},
  pnl: {},
  freshness: {},
};

/** The term ids in the order of the glossary. */
export const TERM_IDS = Object.keys(TERMS) as TermId[];

/** A matcher for one `avoid` entry: whole words, any case, `*` as any ending of a word. */
export function avoidPattern(entry: string): RegExp {
  const words = entry.split(" ").map((word) => {
    const prefix = word.endsWith("*");
    const stem = (prefix ? word.slice(0, -1) : word).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    return prefix ? `${stem}[\\p{L}\\p{N}]*` : `${stem}(?![\\p{L}\\p{N}])`;
  });
  return new RegExp(`(?<![\\p{L}\\p{N}])${words.join("\\s+")}`, "iu");
}
