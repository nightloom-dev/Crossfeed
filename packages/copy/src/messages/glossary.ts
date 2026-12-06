import type { Messages } from "./message.js";

/**
 * The user's glossary: one name and one short definition per concept, the same in the
 * interface, notifications, help and docs. The interface shows a definition next to
 * the term ("What is this?"). What each term must never be called, and its name in
 * code, is in `../glossary.ts`; `docs/ux/glossary.md` is generated from both.
 */
export const glossary = {
  "glossary.account.term": { ru: "Счёт", en: "Account" },
  "glossary.account.definition": {
    ru: "Ваш счёт в Crossfeed. Им управляет программа Crossfeed, а выводить деньги можно только на кошелёк владельца. Внутри — позиция в Kamino и торговый аккаунт на Phoenix.",
    en: "Your Crossfeed account. The Crossfeed program runs it, and money can only be withdrawn to the owner’s wallet. It holds a Kamino position and a Phoenix trading account.",
  },
  "glossary.wallet.term": { ru: "Кошелёк", en: "Wallet" },
  "glossary.wallet.definition": {
    ru: "Ваш кошелёк Solana, например Solflare или Phantom. Он владеет счётом и подписывает ваши действия.",
    en: "Your Solana wallet, such as Solflare or Phantom. It owns the account and signs your actions.",
  },
  "glossary.venue.term": { ru: "Площадка", en: "Venue" },
  "glossary.venue.definition": {
    ru: "Протокол, где счёт держит деньги: Kamino — для залога и займа, Phoenix — для маржи и позиций.",
    en: "A protocol where the account keeps money: Kamino for collateral and loans, Phoenix for margin and positions.",
  },
  "glossary.netValue.term": { ru: "Капитал", en: "Net value" },
  "glossary.netValue.definition": {
    ru: "Стоимость всего на счёте за вычетом долга.",
    en: "Everything in the account minus debt.",
  },
  "glossary.headroom.term": { ru: "Запас хода", en: "Headroom" },
  "glossary.headroom.definition": {
    ru: "Насколько могут сдвинуться цены крипты, прежде чем переносов USDC между Kamino и Phoenix перестанет хватать, чтобы обе площадки были в безопасности. Дальше автопилот сокращает позиции, но это не ликвидация. Для каждой площадки отдельно запас хода кончается там, где она ликвидирует позицию.",
    en: "How far crypto prices can move before moving USDC between Kamino and Phoenix is no longer enough to keep both venues safe. Past it the autopilot reduces positions, which isn’t liquidation. For each venue alone, headroom ends where that venue liquidates the position.",
  },
  "glossary.health.term": { ru: "Здоровье", en: "Health" },
  "glossary.health.definition": {
    ru: "Насколько площадка или портфель далеко от опасности: «В норме», «Внимание», «Опасно» или «Ликвидация». Пока автопилот сам возвращает площадку в коридор, вместо «Внимание» стоит «Автопилот действует».",
    en: "How far a venue or the portfolio is from danger: Healthy, Needs attention, At risk or Liquidating. While the autopilot is bringing a venue back into its band itself, Autopilot acting stands in for Needs attention.",
  },
  "glossary.debtLoad.term": { ru: "Загрузка займа", en: "Debt load" },
  "glossary.debtLoad.definition": {
    ru: "Долг в Kamino как доля долга, при котором Kamino начинает ликвидацию. При 100\u00a0% позицию могут ликвидировать.",
    en: "Your Kamino debt as a share of the debt at which Kamino starts liquidating. At 100% the position can be liquidated.",
  },
  "glossary.marginLevel.term": { ru: "Уровень маржи", en: "Margin level" },
  "glossary.marginLevel.definition": {
    ru: "Маржа на Phoenix как доля поддерживающей маржи. При 100\u00a0% Phoenix начинает ликвидацию.",
    en: "Your Phoenix margin as a share of the maintenance margin. At 100% Phoenix starts liquidating.",
  },
  "glossary.margin.term": { ru: "Маржа", en: "Margin" },
  "glossary.margin.definition": {
    ru: "Деньги на Phoenix под позиции, вместе с прибылью и убытком открытых позиций.",
    en: "Money on Phoenix backing your positions, including open profit and loss.",
  },
  "glossary.maintenanceMargin.term": { ru: "Поддерживающая маржа", en: "Maintenance margin" },
  "glossary.maintenanceMargin.definition": {
    ru: "Минимум маржи, который Phoenix требует под открытые позиции. Ниже него Phoenix ликвидирует.",
    en: "The minimum margin Phoenix requires for open positions. Below it, Phoenix liquidates.",
  },
  "glossary.collateral.term": { ru: "Залог", en: "Collateral" },
  "glossary.collateral.definition": {
    ru: "Активы в Kamino, под которые счёт занимает, например JLP.",
    en: "Assets on Kamino that the account borrows against, such as JLP.",
  },
  "glossary.debt.term": { ru: "Долг", en: "Debt" },
  "glossary.debt.definition": {
    ru: "Сколько счёт занял в Kamino, вместе с начисленными процентами.",
    en: "What the account has borrowed on Kamino, including accrued interest.",
  },
  "glossary.autopilot.term": { ru: "Автопилот", en: "Autopilot" },
  "glossary.autopilot.definition": {
    ru: "Правила в программе Crossfeed, по которым деньги переносятся между площадками, а при необходимости сокращаются позиции. Вывести деньги со счёта автопилот не может.",
    en: "Rules in the Crossfeed program that move money between venues and reduce positions when needed. The autopilot can’t move money out of the account.",
  },
  "glossary.bot.term": { ru: "Бот", en: "Bot" },
  "glossary.bot.definition": {
    ru: "Программа, которая следит за счетами и запускает защиту. Запустить её может любой бот, а что делать, решает программа Crossfeed.",
    en: "A program that watches accounts and triggers protection. Any bot can trigger it; the Crossfeed program decides what to do.",
  },
  "glossary.marginBand.term": { ru: "Коридор маржи", en: "Margin band" },
  "glossary.marginBand.definition": {
    ru: "Минимум, цель и максимум уровня маржи на Phoenix, которые держит автопилот.",
    en: "The minimum, target and maximum margin level the autopilot keeps on Phoenix.",
  },
  "glossary.debtBand.term": { ru: "Коридор займа", en: "Debt band" },
  "glossary.debtBand.definition": {
    ru: "Цель и триггер загрузки займа в Kamino. Выше триггера автопилот гасит долг до цели.",
    en: "The target and trigger for Kamino debt load. Above the trigger, the autopilot repays debt down to the target.",
  },
  "glossary.borrowCap.term": { ru: "Потолок займа", en: "Borrow cap" },
  "glossary.borrowCap.definition": {
    ru: "Доля залога, выше которой автопилот не займёт даже ради защиты.",
    en: "The share of collateral above which the autopilot won’t borrow, even to protect you.",
  },
  "glossary.returnThreshold.term": { ru: "Порог возврата", en: "Return threshold" },
  "glossary.returnThreshold.definition": {
    ru: "Самый маленький излишек маржи, который автопилот возвращает с Phoenix. Меньшие суммы остаются там.",
    en: "The smallest excess margin the autopilot moves back from Phoenix. Smaller amounts stay there.",
  },
  "glossary.slippage.term": { ru: "Проскальзывание", en: "Slippage" },
  "glossary.slippage.definition": {
    ru: "Разница между ожидаемой и фактической ценой сделки.",
    en: "The difference between the expected and the actual price of a trade.",
  },
  "glossary.reductionOrder.term": { ru: "Порядок сокращения", en: "Reduction order" },
  "glossary.reductionOrder.definition": {
    ru: "Что автопилот сокращает первым, когда переноса не хватает: хедж на Phoenix или залог в Kamino.",
    en: "What the autopilot reduces first when a transfer isn’t enough: the hedge on Phoenix or the collateral on Kamino.",
  },
  "glossary.pendingChange.term": { ru: "Отложенное изменение", en: "Pending change" },
  "glossary.pendingChange.definition": {
    ru: "Изменение настроек, которое ослабляет защиту. Вступает в силу с задержкой, а до этого его можно отменить.",
    en: "A settings change that weakens protection. It takes effect after a delay and can be cancelled until then.",
  },
  "glossary.closeEverything.term": { ru: "Закрыть всё", en: "Close everything" },
  "glossary.closeEverything.definition": {
    ru: "Закрыть позиции на Phoenix, погасить долг в Kamino и вернуть залог и остатки на кошелёк. Работает и без сайта Crossfeed.",
    en: "Close Phoenix positions, repay Kamino debt, and return collateral and balances to your wallet. Works without Crossfeed’s website too.",
  },
  "glossary.strategy.term": { ru: "Стратегия", en: "Strategy" },
  "glossary.strategy.definition": {
    ru: "Готовый набор позиций и настроек автопилота, который открывается за несколько подписей, шаг за шагом.",
    en: "A ready-made set of positions and autopilot settings, opened step by step in a few signatures.",
  },
  "glossary.hedge.term": { ru: "Хедж", en: "Hedge" },
  "glossary.hedge.definition": {
    ru: "Позиции, которые гасят движение цены, например шорты на Phoenix против крипты в JLP.",
    en: "Positions that offset price moves, such as Phoenix shorts against the crypto in JLP.",
  },
  "glossary.funding.term": { ru: "Фандинг", en: "Funding" },
  "glossary.funding.definition": {
    ru: "Регулярные платежи между лонгами и шортами на перпах. Бывает доходом, бывает расходом.",
    en: "Regular payments between longs and shorts on perps. It can be income or a cost.",
  },
  "glossary.netYield.term": { ru: "Доход", en: "Net yield" },
  "glossary.netYield.definition": {
    ru: "Доход за вычетом процента по займу, фандинга и комиссий. Бывает отрицательным.",
    en: "Income minus borrow interest, funding and fees. It can be negative.",
  },
  "glossary.liquidation.term": { ru: "Ликвидация", en: "Liquidation" },
  "glossary.liquidation.definition": {
    ru: "Принудительное закрытие позиции площадкой, когда денег под неё не хватает. Обычно со штрафом.",
    en: "A venue force-closing a position that lacks funds, usually with a penalty.",
  },
  "glossary.withdrawalQueue.term": {
    ru: "Очередь выводов Phoenix",
    en: "Phoenix withdrawal queue",
  },
  "glossary.withdrawalQueue.definition": {
    ru: "Когда общий бюджет выводов Phoenix исчерпан, заявки ждут в очереди. Заявка из очереди стоит комиссию Phoenix.",
    en: "When Phoenix’s shared withdrawal budget runs out, requests wait in a queue. A queued request costs a Phoenix fee.",
  },
  "glossary.rent.term": { ru: "Рента Solana", en: "Solana rent" },
  "glossary.rent.definition": {
    ru: "SOL, который сеть держит за хранение данных аккаунта. Возвращается при закрытии аккаунта, если его можно закрыть.",
    en: "SOL the network holds for storing an account’s data. It comes back when the account is closed, if it can be closed.",
  },
  "glossary.pnl.term": { ru: "PnL", en: "PnL" },
  "glossary.pnl.definition": {
    ru: "Прибыль или убыток позиции.",
    en: "A position’s profit or loss.",
  },
  "glossary.freshness.term": { ru: "Свежесть данных", en: "Data freshness" },
  "glossary.freshness.definition": {
    ru: "Сколько времени прошло с последнего обновления цен и состояния площадок.",
    en: "How long it has been since prices and venue state were last updated.",
  },
} satisfies Messages;
