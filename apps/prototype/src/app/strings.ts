/**
 * Words that exist only in the prototype: the facilitator's bar and the stand-ins for
 * what the prototype doesn't do. Everything a Ballast user reads comes from
 * `@ballast/copy`; nothing here may end up in the product.
 */
import type { Locale } from "@ballast/copy";

export const PROTOTYPE_STRINGS = {
  "bar.label": { ru: "Панель прототипа", en: "Prototype controls" },
  "bar.title": { ru: "Прототип Crossfeed", en: "Crossfeed prototype" },
  "bar.note": {
    ru: "Цифры посчитаны настоящим правилом автопилота на модели стратегии. Транзакции никуда не отправляются.",
    en: "The numbers come from the autopilot’s real rule on a model of the strategy. No transaction is sent anywhere.",
  },
  "bar.scenario.label": { ru: "Сценарий", en: "Scenario" },
  "bar.overlays.label": { ru: "Помехи", en: "Disruptions" },
  "bar.walletRejects.label": { ru: "Кошелёк отклоняет подписи", en: "Wallet rejects signatures" },
  "bar.degraded.label": { ru: "Площадка с ошибками", en: "Venue with problems" },
  "bar.degraded.none": { ru: "Нет", en: "None" },
  "bar.lang.auto": { ru: "Как в браузере", en: "As in the browser" },
  /** Each language by its own name, whatever the page's language. */
  "bar.lang.ru": { ru: "Русский", en: "Русский" },
  "bar.lang.en": { ru: "English", en: "English" },
  "bar.clock": { ru: "Время прототипа: {time}", en: "Prototype time: {time}" },
  "bar.skip.button": { ru: "Перемотать на час", en: "Skip an hour ahead" },
  "bar.reset.button": { ru: "Начать сценарий заново", en: "Restart the scenario" },
  "bar.hide.button": { ru: "Скрыть панель", en: "Hide this bar" },
  "bar.hide.note": {
    ru: "Чтобы вернуть панель, уберите «bar=0» из адреса.",
    en: "To bring the bar back, remove “bar=0” from the address.",
  },
  "scenario.calm": { ru: "Спокойный рынок", en: "Calm market" },
  "scenario.rally": { ru: "Крипта выросла", en: "Crypto rallied" },
  "scenario.crash": { ru: "Крипта упала", en: "Crypto crashed" },
  "scenario.acting": { ru: "Автопилот сокращает хедж", en: "The autopilot cuts the hedge" },
  "scenario.warnOnly": { ru: "Только предупреждает", en: "Warn only" },
  "scenario.off": { ru: "Автопилот выключен", en: "Autopilot off" },
  "scenario.empty": { ru: "Пустой счёт", en: "Empty account" },
  "placeholder.body": {
    ru: "В прототипе этого раздела нет: юзабилити-тест проверяет обзор счёта, автопилот и «Закрыть всё».",
    en: "This section isn’t in the prototype: the usability test covers the account overview, the autopilot and “Close everything”.",
  },
  "placeholder.back.button": { ru: "Вернуться к обзору", en: "Back to the overview" },
  "explorer.note": {
    ru: "Прототип не отправляет транзакции, поэтому в explorer её нет.",
    en: "The prototype sends no transactions, so there’s nothing to see in an explorer.",
  },
  "title.suffix": { ru: "Crossfeed, прототип", en: "Crossfeed prototype" },
  "account.name": { ru: "Счёт", en: "Account" },
} as const satisfies Record<string, Readonly<Record<Locale, string>>>;

export type PrototypeKey = keyof typeof PROTOTYPE_STRINGS;
