/**
 * The glossary's rules: what each term is called in code, and what the interface never
 * calls it. Names and definitions are messages (`messages/glossary.ts`); tests check
 * every message against these rules. A comment above a term says why its rules are so.
 */
import type { Locale } from "./locale.js";
import type { glossary } from "./messages/glossary.js";

type TermIdOf<K> = K extends `glossary.${infer Id}.term` ? Id : never;

/** A term of the glossary, such as `headroom`. */
export type TermId = TermIdOf<keyof typeof glossary>;

/** What the glossary knows about a term besides its name and definition. */
export interface TermRules {
  /**
   * The concept's name in code, so code and interface can be read side by side. New code
   * for the concept takes this name.
   */
  readonly code?: string;
  /**
   * Words the interface never uses for this concept, by locale. Matched without regard
   * to case, as whole words; a `*` at the end of a word matches any ending (`буфер*`
   * matches `буфера`, `безопасн* зон*` matches `безопасной зоны`).
   */
  readonly avoid?: Readonly<Partial<Record<Locale, readonly string[]>>>;
}

/** Every term's rules. A term without rules still needs an entry, so none is forgotten. */
export const TERMS: Readonly<Record<TermId, TermRules>> = {
  // "Account" is ours alone; the venues' and Solana's accounts are «аккаунты» in Russian.
  // Internal names (PDA, obligation) appear only under "Technical details".
  account: {
    code: "BallastAccount",
    avoid: { ru: ["PDA", "obligation*", "облигаци*"], en: ["PDA", "obligation*"] },
  },
  wallet: { code: "owner" },
  venue: { code: "venue" },
  // Phoenix's equity is the capital on that venue alone; the whole account's is its net value.
  netValue: {
    avoid: { ru: ["эквити"], en: ["equity"] },
  },
  // The product's main number: one name everywhere, or a reader takes it for several numbers.
  headroom: {
    code: "headroom",
    avoid: {
      ru: ["буфер*", "безопасн* зон*", "запас прочности"],
      en: ["runway", "buffer*", "safety zone*", "cushion*"],
    },
  },
  // Crossfeed has no single health factor: health is one of four levels the decision rule gives.
  health: {
    avoid: { ru: ["health factor", "хелс*", "фактор здоровья"], en: ["health factor"] },
  },
  // In lending protocols, utilization is the pool's load, not a borrower's.
  debtLoad: {
    code: "LendingHealth: debt ÷ liquidation_debt",
    avoid: { ru: ["утилизаци*"], en: ["utilization"] },
  },
  // Exchanges often mean the inverse by margin ratio (requirement ÷ capital).
  marginLevel: {
    code: "TradingHealth: equity ÷ maintenance",
    avoid: { ru: ["маржин-рейт*", "коэффициент маржи"], en: ["margin ratio"] },
  },
  margin: {},
  maintenanceMargin: { code: "maintenance" },
  collateral: {},
  // The Russian norm is «заём» (and «займа», «займом»); where it fits, «долг» is better.
  debt: {
    code: "debt",
    avoid: { ru: ["займ", "заем"] },
  },
  // The autopilot is deterministic rules in the program: neither AI nor a server of ours.
  autopilot: {
    code: "decide(), protect_*, return_excess, deleverage",
    avoid: { ru: ["робот*", "ИИ"], en: ["robot*", "AI"] },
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
  // The mechanism is a time lock; what the owner needs is that the change comes later and can
  // be cancelled until then.
  pendingChange: {
    code: "pending_settings",
    avoid: { ru: ["таймлок*"], en: ["timelock*", "time lock*"] },
  },
  // «Всё» with «ё»: «закрыть все» reads as "close all positions", and the whole account closes.
  closeEverything: {
    code: "close_*",
    avoid: { ru: ["закрыть все"], en: ["close all"] },
  },
  // In the SDK a strategy is a template: the instructions that open it and the autopilot's
  // default settings. The program has no strategies, only the account.
  strategy: {},
  hedge: {},
  // Russian text writes «фандинг» in Cyrillic.
  funding: {
    avoid: { ru: ["funding"] },
  },
  // A rate a year, always net of costs, without abbreviations that are computed differently.
  netYield: {
    avoid: { ru: ["APY", "APR"], en: ["APY", "APR"] },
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
