import type { Messages } from "./message.js";

/** The account screen: header, health, headroom, where the money is, yield, banners. */
export const account = {
  "header.headroom": {
    ru: "Запас хода: падение {down} · рост {up}",
    en: "Headroom: fall {down} · rise {up}",
  },
  "header.switch.label": { ru: "Выбрать счёт", en: "Switch account" },
  "header.address.label": { ru: "Адрес счёта", en: "Account address" },
  "header.account": { ru: "Счёт", en: "Account" },
  "header.example": { ru: "Пример счёта", en: "Example account" },
  "header.closeAll.button": { ru: "Закрыть всё", en: "Close everything" },
  "header.closeAll.example.button": { ru: "Как закрыть всё", en: "How closing works" },
  "header.headroom.short": {
    ru: "Запас ↓\u00a0{down} ↑\u00a0{up}",
    en: "Headroom ↓\u00a0{down} ↑\u00a0{up}",
  },

  "health.title": { ru: "Здоровье", en: "Health" },
  "health.ok": { ru: "В норме", en: "Healthy" },
  "health.watch": { ru: "Внимание", en: "Needs attention" },
  "health.danger": { ru: "Опасно", en: "At risk" },
  "health.liquidating": { ru: "Ликвидация", en: "Liquidating" },
  "health.ok.description": {
    ru: "Обе площадки в пределах настроек автопилота.",
    en: "Both venues are within the autopilot’s settings.",
  },
  "health.watch.description": {
    ru: "Площадка вышла за пределы настроек. Автопилот исправляет это или предупредил вас.",
    en: "A venue is outside its settings. The autopilot is fixing it or has warned you.",
  },
  "health.watch.protect.description": {
    ru: "Площадка вышла за пределы настроек. Автопилот переносит деньги, чтобы её вернуть: от вас ничего не нужно.",
    en: "A venue is outside the autopilot’s settings. The autopilot is moving money to bring it back: nothing is needed from you.",
  },
  "health.watch.warnOnly.description": {
    ru: "Площадка вышла за пределы настроек. Автопилот предупредил вас, но в этом режиме сам не действует.",
    en: "A venue is outside the autopilot’s settings. The autopilot has warned you; in this mode it doesn’t act.",
  },
  "health.watch.off.description": {
    ru: "Площадка вышла за пределы настроек. Автопилот выключен и не действует.",
    en: "A venue is outside the autopilot’s settings. The autopilot is off and won’t act.",
  },
  "health.watch.protect.tail": {
    ru: "Автопилот переносит деньги, чтобы вернуть её: от вас ничего не нужно.",
    en: "The autopilot is moving money to bring it back: nothing is needed from you.",
  },
  "health.watch.protect.acting.tail": {
    ru: "Автопилот уже это исправляет — что именно, сказано выше.",
    en: "The autopilot is already fixing it: see above for how.",
  },
  "health.watch.warnOnly.tail": {
    ru: "Автопилот предупредил вас, но в этом режиме сам не действует.",
    en: "The autopilot has warned you; in this mode it doesn’t act.",
  },
  "health.watch.off.tail": {
    ru: "Автопилот выключен и не действует.",
    en: "The autopilot is off and won’t act.",
  },
  "venue.outside.kamino": {
    ru: "Загрузка займа на Kamino — {value}, выше вашего порога {limit}.",
    en: "Kamino debt load is {value}, above your {limit} trigger.",
  },
  "venue.outside.phoenix": {
    ru: "Уровень маржи на Phoenix — {value}, ниже вашего минимума {limit}.",
    en: "Phoenix margin level is {value}, below your {limit} minimum.",
  },
  "venue.health.ok.label": {
    ru: "обе в пределах настроек",
    en: "both within settings",
  },
  "health.danger.description": {
    ru: "Переносом не обойтись: автопилот сокращает позиции или ему нужна ваша помощь.",
    en: "A transfer isn’t enough: the autopilot is reducing positions or needs your help.",
  },
  "health.liquidating.description": {
    ru: "Площадка ликвидирует позицию прямо сейчас.",
    en: "A venue is liquidating a position right now.",
  },
  "health.autopilotActing": { ru: "Автопилот действует", en: "Autopilot acting" },

  "headroom.title": { ru: "Запас хода", en: "Headroom" },
  "headroom.fall.label": {
    ru: "При падении",
    en: "On a fall",
  },
  "headroom.rise.label": {
    ru: "При росте",
    en: "On a rise",
  },
  "headroom.past.reduceTrading.note": {
    ru: "После {side, select, fall {падения} rise {роста} other {роста}} на {move} автопилот начинает закрывать часть хеджа: счёт перестаёт быть нейтральным и движется вместе с ценами крипты.",
    en: "Past a {side, select, fall {fall} rise {rise} other {rise}} of {move}, the autopilot starts closing part of the hedge: the account is no longer neutral and moves with crypto prices.",
  },
  "headroom.past.reduceLending.note": {
    ru: "После {side, select, fall {падения} rise {роста} other {роста}} на {move} автопилот начинает продавать часть залога, чтобы погасить заём.",
    en: "Past a {side, select, fall {fall} rise {rise} other {rise}} of {move}, the autopilot starts selling part of the collateral to repay the loan.",
  },
  "headroom.past.noRemedy.note": {
    ru: "После {side, select, fall {падения} rise {роста} other {роста}} на {move} переносов денег не хватает, и автопилот просит вашей помощи.",
    en: "Past a {side, select, fall {fall} rise {rise} other {rise}} of {move}, moving money isn’t enough, and the autopilot asks for your help.",
  },
  "headroom.past.liquidation.note": {
    ru: "После {side, select, fall {падения} rise {роста} other {роста}} на {move} {venue} ликвидирует позицию.",
    en: "Past a {side, select, fall {fall} rise {rise} other {rise}} of {move}, {venue} liquidates the position.",
  },
  "headroom.past.noLiquidation.note": {
    ru: "Ликвидации нет до {side, select, fall {падения} rise {роста} other {роста}} на {move}.",
    en: "Nothing is liquidated up to a {side, select, fall {fall} rise {rise} other {rise}} of {move}.",
  },
  "headroom.past.later.note": {
    ru: "{venue} ликвидирует позицию после {side, select, fall {падения} rise {роста} other {роста}} на {move}.",
    en: "{venue} liquidates the position past a {side, select, fall {fall} rise {rise} other {rise}} of {move}.",
  },
  "headroom.short": { ru: "падение {down} · рост {up}", en: "fall {down} · rise {up}" },
  "headroom.caption.note": {
    ru: "Насколько могут сдвинуться цены крипты, прежде чем переносов USDC между Kamino и Phoenix перестанет хватать, чтобы обе площадки были в безопасности.",
    en: "How far crypto prices can move before moving USDC between Kamino and Phoenix is no longer enough to keep both venues safe.",
  },
  "headroom.legend.cut": {
    ru: "● — ликвидация; ○ в строке Crossfeed — место, где автопилот начинает закрывать часть хеджа: ликвидации там нет. Стрелка до края шкалы — в эту сторону ликвидации нет на всём пути до ±90\u00a0%.",
    en: "● marks liquidation; ○ on the Crossfeed row marks where the autopilot starts closing part of the hedge: nothing is liquidated there. An arrow to the edge of the scale: no liquidation on that side all the way to ±90%.",
  },
  "headroom.legend": {
    ru: "● — ликвидация; стрелка до края шкалы — в эту сторону ликвидации нет на всём пути до ±90\u00a0%.",
    en: "● marks liquidation; an arrow to the edge of the scale: no liquidation on that side all the way to ±90%.",
  },
  "headroom.card.summary": {
    ru: "Запас хода: {fall} при падении, {rise} при росте.",
    en: "Headroom: {fall} on a fall, {rise} on a rise.",
  },
  "headroom.summary": {
    ru: "Крипта может вырасти {upRange, select, beyond {больше чем на {up}} within {на {up}} other {на {up}}} или упасть {downRange, select, beyond {больше чем на {down}} within {на {down}} other {на {down}}}, прежде чем портфель окажется под угрозой.",
    en: "Crypto can rise {upRange, select, beyond {more than {up}} within {{up}} other {{up}}} or fall {downRange, select, beyond {more than {down}} within {{down}} other {{down}}} before your portfolio is at risk.",
  },
  "headroom.compare": {
    ru: "Без Crossfeed Phoenix ликвидировал бы хедж при росте крипты {phoenixRange, select, beyond {больше чем на {phoenix}} within {на {phoenix}} other {на {phoenix}}}, а Kamino — заём при падении {kaminoRange, select, beyond {больше чем на {kamino}} within {на {kamino}} other {на {kamino}}}.",
    en: "Without Crossfeed, Phoenix would liquidate the hedge if crypto rose {phoenixRange, select, beyond {more than {phoenix}} within {{phoenix}} other {{phoenix}}}, and Kamino the loan if it fell {kaminoRange, select, beyond {more than {kamino}} within {{kamino}} other {{kamino}}}.",
  },
  "headroom.withBallast": { ru: "Портфель с Crossfeed", en: "Portfolio with Crossfeed" },
  "headroom.alone": { ru: "{venue} без Crossfeed", en: "{venue} alone" },
  "headroom.noAutopilot": {
    ru: "Его часть на {venue} без автопилота",
    en: "Its {venue} part, no autopilot",
  },
  "headroom.today.label": { ru: "Ваша позиция сегодня", en: "Your position today" },
  "headroom.atRiskAt": { ru: "Под угрозой при {move}", en: "At risk from {move}" },
  "headroom.afterAction.note": {
    ru: "Запас хода посчитан с учётом действия, которое автопилот выполняет сейчас.",
    en: "Headroom counts the action the autopilot is taking now.",
  },
  "headroom.table.fall.label": { ru: "Падение крипты", en: "Crypto falls" },
  "headroom.table.rise.label": { ru: "Рост крипты", en: "Crypto rises" },
  "headroom.table.noLiquidation": {
    ru: "никогда",
    en: "never",
  },
  "headroom.table.cut": {
    ru: "с {move} автопилот закрывает часть хеджа",
    en: "hedge cut starts at {move}",
  },
  "headroom.table.cut.none": {
    ru: "ликвидации нет до {limit}",
    en: "no liquidation up to {limit}",
  },
  "headroom.table.cut.later": {
    ru: "ликвидация при {move}",
    en: "liquidation at {move}",
  },
  "headroom.noRisk": {
    ru: "Позиций нет, ликвидировать нечего",
    en: "No positions, nothing to liquidate",
  },
  "headroom.autopilotOff": {
    ru: "Автопилот выключен, поэтому запас хода такой же, как без Crossfeed.",
    en: "The autopilot is off, so your headroom is the same as without Crossfeed.",
  },
  "headroom.warnOnly": {
    ru: "Автопилот только предупреждает, а переносить деньги будете вы. Пока вы не отреагируете, запас хода такой же, как без Crossfeed.",
    en: "The autopilot only warns, and you move money yourself. Until you act, your headroom is the same as without Crossfeed.",
  },
  "headroom.axis.label": { ru: "Движение цены крипты", en: "Crypto price move" },
  "headroom.axis.now": { ru: "Сейчас", en: "Now" },
  "headroom.assumption.note": {
    ru: "Считаем, что SOL, ETH и BTC движутся вместе.",
    en: "Assumes SOL, ETH and BTC move together.",
  },
  "headroom.estimate.note": {
    ru: "Оценка по текущим ценам и настройкам. Автопилот решает по фактическому состоянию площадок.",
    en: "An estimate from current prices and settings. The autopilot acts on the venues’ actual state.",
  },
  "headroom.whatIf.title": { ru: "Что если", en: "What if" },
  "headroom.whatIf.label": { ru: "Что если крипта изменится на", en: "What if crypto moves by" },
  "headroom.whatIf.valueText": {
    ru: "{direction, select, up {рост на {move}} down {падение на {move}} none {без изменений} other {без изменений}}",
    en: "{direction, select, up {a rise of {move}} down {a fall of {move}} none {no change} other {no change}}",
  },
  "headroom.whatIf.invalid": {
    ru: "Введите целое число процентов от {min} до {max}.",
    en: "Enter a whole percent from {min} to {max}.",
  },
  "headroom.whatIf.netValue": {
    ru: "Капитал станет около {value}",
    en: "Net value becomes about {value}",
  },
  "headroom.whatIf.netValue.same": {
    ru: "Капитал останется около {value}",
    en: "Net value stays about {value}",
  },
  "headroom.whatIf.withBallast.netValue": {
    ru: "С Crossfeed: капитал станет около {value}",
    en: "With Crossfeed: net value becomes about {value}",
  },
  "headroom.whatIf.withBallast.netValue.same": {
    ru: "С Crossfeed: капитал останется около {value}",
    en: "With Crossfeed: net value stays about {value}",
  },
  "headroom.whatIf.noAction": {
    ru: "Автопилоту ничего делать не нужно.",
    en: "The autopilot doesn’t need to do anything.",
  },
  "headroom.whatIf.actions": {
    ru: "{count, plural, one {Автопилот сделает # действие:} few {Автопилот сделает # действия:} many {Автопилот сделает # действий:} other {Автопилот сделает # действия:}}",
    en: "{count, plural, one {The autopilot takes # action:} other {The autopilot takes # actions:}}",
  },
  "headroom.whatIf.action.topUpTrading": {
    ru: "{count, plural, =1 {Займёт {amount} в Kamino и внесёт на Phoenix} one {# раз займёт в Kamino и внесёт на Phoenix, всего {amount}} few {# раза займёт в Kamino и внесёт на Phoenix, всего {amount}} many {# раз займёт в Kamino и внесёт на Phoenix, всего {amount}} other {# раза займёт в Kamino и внесёт на Phoenix, всего {amount}}}",
    en: "{count, plural, =1 {Borrows {amount} on Kamino and adds it to Phoenix} one {Borrows on Kamino and adds to Phoenix # time, {amount} in all} other {Borrows on Kamino and adds to Phoenix # times, {amount} in all}}",
  },
  "headroom.whatIf.action.repayLending": {
    ru: "{count, plural, =1 {Погасит {amount} долга в Kamino из маржи Phoenix} one {# раз погасит долг в Kamino из маржи Phoenix, всего {amount}} few {# раза погасит долг в Kamino из маржи Phoenix, всего {amount}} many {# раз погасит долг в Kamino из маржи Phoenix, всего {amount}} other {# раза погасит долг в Kamino из маржи Phoenix, всего {amount}}}",
    en: "{count, plural, =1 {Repays {amount} of Kamino debt from Phoenix margin} one {Repays Kamino debt from Phoenix margin # time, {amount} in all} other {Repays Kamino debt from Phoenix margin # times, {amount} in all}}",
  },
  "headroom.whatIf.action.returnExcess": {
    ru: "{count, plural, =1 {Вернёт {amount} излишка маржи Phoenix в Kamino} one {# раз вернёт излишек маржи Phoenix в Kamino, всего {amount}} few {# раза вернёт излишек маржи Phoenix в Kamino, всего {amount}} many {# раз вернёт излишек маржи Phoenix в Kamino, всего {amount}} other {# раза вернёт излишек маржи Phoenix в Kamino, всего {amount}}}",
    en: "{count, plural, =1 {Returns {amount} of excess Phoenix margin to Kamino} one {Returns excess Phoenix margin to Kamino # time, {amount} in all} other {Returns excess Phoenix margin to Kamino # times, {amount} in all}}",
  },
  "headroom.whatIf.action.reduceTrading": {
    ru: "{count, plural, =1 {Закроет {fraction} каждой позиции на Phoenix} one {# раз сократит каждую позицию на Phoenix, всего на {fraction}} few {# раза сократит каждую позицию на Phoenix, всего на {fraction}} many {# раз сократит каждую позицию на Phoenix, всего на {fraction}} other {# раза сократит каждую позицию на Phoenix, всего на {fraction}}}",
    en: "{count, plural, =1 {Closes {fraction} of each Phoenix position} one {Reduces each Phoenix position # time, by {fraction} in all} other {Reduces each Phoenix position # times, by {fraction} in all}}",
  },
  "headroom.whatIf.action.reduceLending": {
    ru: "{count, plural, =1 {Продаст залог на {amount} и погасит долг} one {# раз продаст залог и погасит долг, всего на {amount}} few {# раза продаст залог и погасит долг, всего на {amount}} many {# раз продаст залог и погасит долг, всего на {amount}} other {# раза продаст залог и погасит долг, всего на {amount}}}",
    en: "{count, plural, =1 {Sells {amount} of collateral and repays debt} one {Sells collateral and repays debt # time, {amount} in all} other {Sells collateral and repays debt # times, {amount} in all}}",
  },
  "headroom.whatIf.action.noRemedy": {
    ru: "Не справится сам и попросит вашей помощи",
    en: "Can’t fix it alone and asks for your help",
  },
  "headroom.whatIf.held.liquidated": {
    ru: "Ваша позиция сегодня: {venue} уже ликвидировал бы её, со штрафом.",
    en: "Your position today: {venue} would already have liquidated it, with a penalty.",
  },
  "headroom.whatIf.held.kept": {
    ru: "Ваша позиция сегодня: при таком движении её не ликвидируют.",
    en: "Your position today: not liquidated at this move.",
  },
  "headroom.whatIf.notProtecting": {
    ru: "{mode, select, warnOnly {Автопилот только предупредит вас, а переносить деньги придётся вам.} off {Автопилот выключен и ничего не сделает.} other {Автопилот не защищает счёт.}}",
    en: "{mode, select, warnOnly {The autopilot only warns you, and moving money is up to you.} off {The autopilot is off and won’t do anything.} other {The autopilot isn’t protecting the account.}}",
  },
  "headroom.whatIf.aloneLiquidated": {
    ru: "Без Crossfeed {venue} уже ликвидировал бы позицию.",
    en: "Without Crossfeed, {venue} would already have liquidated your position.",
  },
  "headroom.whatIf.liquidated": {
    ru: "Даже с Crossfeed {venue} уже ликвидировал бы позицию.",
    en: "Even with Crossfeed, {venue} would already have liquidated your position.",
  },
  "headroom.whatIf.venueLiquidated": {
    ru: "{venue} уже ликвидировал бы позицию.",
    en: "{venue} would already have liquidated your position.",
  },
  "headroom.whatIf.beyond": {
    ru: "Это за пределами запаса хода: переносов денег не хватает, а сам автопилот не справляется и просит вашей помощи. Его действия — выше.",
    en: "This is past your headroom: moving money isn’t enough, and the autopilot can’t fix it alone, so it asks for your help. Its actions are listed above.",
  },
  "headroom.whatIf.beyond.cut": {
    ru: "За пределом запаса хода автопилот закрывает часть хеджа, а не переносит деньги. Дальше портфель частично движется вместе с криптой; ликвидации нет.",
    en: "Past your headroom the autopilot closes part of the hedge instead of moving money. From here the portfolio moves partly with crypto; nothing is liquidated.",
  },
  "headroom.whatIf.beyond.reduce": {
    ru: "За пределом запаса хода переносов денег не хватает, и автопилот сокращает позиции — его действия выше. Ликвидации нет.",
    en: "Past your headroom moving money isn’t enough, so the autopilot reduces positions, as listed above. Nothing is liquidated.",
  },
  "headroom.whatIf.beyondUnprotected": {
    ru: "Это за пределами запаса хода: портфель под угрозой.",
    en: "This is past your headroom: the portfolio is at risk.",
  },

  "account.netValue.title": { ru: "Капитал", en: "Net value" },
  "account.netValue.hint": {
    ru: "Стоимость всего на счёте за вычетом долга.",
    en: "Everything in the account minus debt.",
  },
  "attention.result.acting.body": {
    ru: "{metric} после этого: {after}.",
    en: "This brings {metric} to {after}.",
  },
  "attention.result.suggest.body": {
    ru: "{metric} после такого действия: {after}.",
    en: "This would bring {metric} to {after}.",
  },
  "account.netValue.close.label": { ru: "Если закрыть сейчас", en: "If you close now" },
  "account.netValue.close.value": {
    ru: "≈\u00a0{net}",
    en: "≈\u00a0{net}",
  },
  "account.netValue.close.costs": {
    ru: "(после ≈\u00a0{costs} комиссий и проскальзывания)",
    en: "(after ≈\u00a0{costs} of fees and slippage)",
  },
  "account.netValue.close.note": {
    ru: "Чтобы закрыть, сначала отправьте с кошелька {amount} на остаток займа; затем весь {jlp} (≈\u00a0{value}) вернётся на кошелёк.",
    en: "To close, you first send {amount} from your wallet to repay the rest of the loan; then all {jlp} (≈\u00a0{value}) comes back to your wallet.",
  },
  "account.netValue.close.link": { ru: "Шаги закрытия", en: "See the steps" },
  "account.yield.title": { ru: "Доход по условным ставкам", en: "Yield at example rates" },
  "account.yield.unmeasured.title": { ru: "Доходность", en: "Yield" },
  "account.yield.unmeasured.body": {
    ru: "Сегодняшние ставки не удалось прочитать у Jupiter, Kamino и Phoenix.",
    en: "Today’s rates couldn’t be read from Jupiter, Kamino and Phoenix.",
  },
  "account.yield.live.title": { ru: "Доход по сегодняшним ставкам", en: "Yield at today’s rates" },
  "account.yield.live.note": {
    ru: "Ставки сейчас: JLP {jlp} годовых (Jupiter), заём USDC {borrow} (Kamino), фандинг по шортам {funding} (Phoenix). Это оценка, а не то, что заработал счёт: ставки меняются каждый час.",
    en: "Rates now: JLP {jlp} a year (Jupiter), the USDC loan {borrow} (Kamino), funding on the shorts {funding} (Phoenix). An estimate, not what the account has earned: the rates change by the hour.",
  },
  "account.yield.example.label": {
    ru: "Пример по фиксированным ставкам",
    en: "An example at fixed rates",
  },
  "account.yield.perYear": { ru: "≈\u00a0{rate} годовых", en: "≈\u00a0{rate} a year" },
  "account.yield.month": {
    ru: "≈\u00a0{amount} в месяц",
    en: "≈\u00a0{amount} a month",
  },
  "account.yield.estimate.note": {
    ru: "Условные ставки, не сегодняшние: доход JLP 15\u00a0%, процент по займу 8,5\u00a0%, фандинг 4\u00a0% годовых. Это не то, что заработал счёт.",
    en: "Example rates, not today’s: JLP yield 15%, loan interest 8.5%, funding 4% a year. This isn’t what the account has earned.",
  },
  "account.yield.negative": {
    ru: "Стратегия сейчас приносит убыток: {rate} годовых.",
    en: "The strategy is losing money right now: {rate} a year.",
  },
  "account.empty.title": { ru: "Счёт пока пуст", en: "Your account is empty" },
  "account.empty.body": {
    ru: "Откройте стратегию «JLP без цены SOL»: она сама положит ваш JLP на Kamino, возьмёт заём и откроет шорты на Phoenix, по подписи на шаг.",
    en: "Open the Hedged JLP strategy: it adds your JLP to Kamino, takes the loan and places the shorts on Phoenix, a signature a step.",
  },
  "account.openStrategy.button": {
    ru: "Открыть «JLP без цены SOL»",
    en: "Open Hedged JLP",
  },
  "account.trade.button": { ru: "Торговать", en: "Trade" },
  "account.deposit.button": { ru: "Пополнить", en: "Add funds" },
  "account.withdraw.button": { ru: "Вывести", en: "Withdraw" },
  "account.loading": { ru: "Читаем счёт и площадки…", en: "Reading the account and the venues…" },
  "account.notFound.title": { ru: "Счёта Crossfeed здесь нет", en: "No Crossfeed account here" },
  "account.notFound.body": {
    ru: "По этому адресу нет счёта Crossfeed. Проверьте адрес или посмотрите, что Crossfeed дал бы кошельку.",
    en: "There is no Crossfeed account at this address. Check the address, or see what Crossfeed would do for a wallet.",
  },
  "account.demo.note": {
    ru: "Пример, а не чей-то счёт: «{strategy}» с плечом 2× на {capital}. Цены условные.",
    en: "An example, not anyone’s account: {strategy} at 2× on {capital}. Prices are illustrative.",
  },
  "account.unfinished.title": {
    ru: "Создание счёта не закончено",
    en: "The account isn’t finished",
  },
  "account.unfinished.body": {
    ru: "Phoenix для него ещё не открыт: пока он не открыт, хеджа нет и автопилоту некуда переносить деньги. Оставшиеся шаги — по подписи на каждый.",
    en: "Phoenix isn’t opened for it yet: until it is, there is no hedge and the autopilot has nowhere to move money. The steps left take a signature each.",
  },
  "account.demo.create.button": { ru: "Создать свой счёт", en: "Create your account" },
  "account.demo.atOne.note": {
    ru: "Сейчас стратегия открывается только с плечом 1×: ≈\u00a0{atOne} годовых при тех же ставках, а не ≈\u00a0{atTwo}.",
    en: "Today the strategy opens only at 1×: ≈\u00a0{atOne} a year at the same rates, not ≈\u00a0{atTwo}.",
  },
  "account.demo.button": { ru: "Посмотреть пример счёта", en: "See an example account" },

  "yield.breakdown.title": { ru: "Из чего складывается доход", en: "Where the yield comes from" },
  "yield.jlp": { ru: "Доход JLP", en: "JLP yield" },
  "yield.staking": { ru: "Стейкинг", en: "Staking" },
  "yield.borrowInterest": { ru: "Процент по займу", en: "Borrow interest" },
  "yield.funding": { ru: "Фандинг", en: "Funding" },
  "yield.fees": { ru: "Комиссии", en: "Fees" },
  "yield.total": {
    ru: "Итого за год",
    en: "Total a year",
  },

  "money.title": { ru: "Где деньги", en: "Where your money is" },
  "money.collateral": { ru: "Залог в Kamino", en: "Kamino collateral" },
  "money.debt": { ru: "Долг в Kamino", en: "Kamino debt" },
  "money.margin": { ru: "Маржа на Phoenix", en: "Phoenix margin" },
  "money.positions": { ru: "Позиции на Phoenix", en: "Phoenix positions" },
  "money.free": {
    ru: "Свободные USDC",
    en: "Free USDC",
  },
  "money.earning": { ru: "Приносит доход", en: "Earning" },
  "money.idle": { ru: "Не приносит дохода", en: "Not earning" },
  "money.earningShare": {
    ru: "Доход приносят {amount} — {share} капитала{loan, select, yes {: заём тоже вложен} no {} other {}}.",
    en: "{amount} is earning yield, {share} of net value{loan, select, yes {: the loan is invested too} no {} other {}}.",
  },
  "money.positions.note": {
    ru: "Объём позиций не входит в капитал: в капитал входит только их прибыль или убыток.",
    en: "Position size isn’t part of net value: only its profit or loss is.",
  },

  "venue.kamino": { ru: "Kamino", en: "Kamino" },
  "venue.phoenix": { ru: "Phoenix", en: "Phoenix" },
  "venue.health.title": { ru: "Здоровье площадок", en: "Venue health" },
  "venue.debtLoad.label": { ru: "Загрузка займа", en: "Debt load" },
  "venue.marginLevel.label": { ru: "Уровень маржи", en: "Margin level" },
  "venue.liquidationAt100": { ru: "Ликвидация при 100\u00a0%", en: "Liquidation at 100%" },
  "venue.scale.safer": { ru: "Безопаснее", en: "Safer" },
  "venue.scale.target": { ru: "цель", en: "target" },
  "venue.scale.liquidation": { ru: "Ликвидация · 100\u00a0%", en: "Liquidation · 100%" },
  "venue.ltv": {
    ru: "LTV {ltv}, ликвидация при LTV {liquidationLtv}",
    en: "LTV {ltv}, liquidation at {liquidationLtv} LTV",
  },
  "venue.band": { ru: "Автопилот держит {low}–{high}", en: "The autopilot keeps {low}–{high}" },
  "venue.trigger": {
    ru: "Выше {trigger} автопилот гасит долг до {target}",
    en: "Above {trigger} the autopilot repays down to {target}",
  },
  "venue.minimum": {
    ru: "Ниже {min} автопилот доливает маржу до {target}, выше {max} возвращает лишнее в Kamino",
    en: "Below {min} the autopilot tops up to {target}; above {max} it returns the excess to Kamino",
  },

  "banner.region.label": { ru: "Сообщения", en: "Messages" },
  "banner.more": {
    ru: "{count, plural, one {Ещё # сообщение} few {Ещё # сообщения} many {Ещё # сообщений} other {Ещё # сообщения}}",
    en: "{count, plural, one {# more message} other {# more messages}}",
  },
  "banner.liquidation.title": {
    ru: "{venue} ликвидирует позицию",
    en: "{venue} is liquidating a position",
  },
  "banner.liquidation.body": {
    ru: "Это процесс площадки, Crossfeed не может его остановить. Посмотрите, что осталось на счёте.",
    en: "This is the venue’s process, and Crossfeed can’t stop it. Check what remains in your account.",
  },
  "banner.noRemedy.title": {
    ru: "Автопилоту нужна ваша помощь",
    en: "The autopilot needs your help",
  },
  "banner.noRemedy.body": {
    ru: "{venue} в опасности, а автопилот не может исправить это сам. Пополните счёт или сократите позиции.",
    en: "{venue} is at risk, and the autopilot can’t fix it alone. Add funds or reduce positions.",
  },
  "banner.venueDegraded.title": {
    ru: "{venue} работает с ошибками",
    en: "{venue} is having problems",
  },
  "banner.venueDegraded.body": {
    ru: "Автопилот не действует на {venue}, пока проверка совместимости не пройдёт. Деньги на месте.",
    en: "The autopilot won’t act on {venue} until the compatibility check passes. Your funds haven’t moved.",
  },
  "banner.stale.title": { ru: "Данные устарели", en: "Data is out of date" },
  "banner.stale.body": {
    ru: "Последнее обновление — {ago}. Пока данные не обновятся, действия, которые увеличивают риск, недоступны.",
    en: "Last updated {ago}. Until the data refreshes, actions that increase risk are unavailable.",
  },
  "banner.network.title": { ru: "Сеть Solana перегружена", en: "The Solana network is congested" },
  "banner.network.body": {
    ru: "Транзакции могут задерживаться, комиссия за приоритет сейчас выше обычной.",
    en: "Transactions may be delayed, and priority fees are higher than usual.",
  },
  "banner.network.switchRpc.button": { ru: "Сменить RPC", en: "Switch RPC" },
  "banner.pending.title": {
    ru: "Настройки автопилота изменятся через {remaining}",
    en: "Autopilot settings change in {remaining}",
  },
  "banner.unfinished.title": {
    ru: "Незавершённая операция: {operation}",
    en: "Unfinished operation: {operation}",
  },
  "banner.readOnly.title": { ru: "Только просмотр", en: "View only" },
  "banner.readOnly.body": {
    ru: "Это не ваш счёт. Действовать может только владелец.",
    en: "This isn’t your account. Only the owner can act.",
  },
  "banner.readOnly.owner.body": {
    ru: "Этот счёт принадлежит другому кошельку. Чтобы действовать с ним, подключите кошелёк владельца.",
    en: "This account belongs to another wallet. Connect the owner’s wallet to act on it.",
  },

  "crash.move": {
    ru: "Крипта {direction, select, down {упала} up {выросла} other {сдвинулась}} на {move} за {period}.",
    en: "Crypto {direction, select, down {fell} up {rose} other {moved}} {move} in {period}.",
  },
  "crash.done.topUpTrading": {
    ru: "Автопилот занял в Kamino и внёс на Phoenix {amount}.",
    en: "The autopilot borrowed {amount} on Kamino and added it to Phoenix.",
  },
  "crash.done.repayLending": {
    ru: "Автопилот погасил {amount} долга в Kamino деньгами с Phoenix.",
    en: "The autopilot repaid {amount} of Kamino debt with money from Phoenix.",
  },
  "crash.done.returnExcess": {
    ru: "Автопилот вернул излишек {amount} с Phoenix и погасил долг.",
    en: "The autopilot returned {amount} of excess from Phoenix and repaid debt.",
  },
  "crash.done.reduceTrading": {
    ru: "Автопилот закрыл {fraction} каждой позиции на Phoenix.",
    en: "The autopilot closed {fraction} of each Phoenix position.",
  },
  "crash.done.reduceLending": {
    ru: "Автопилот продал залог на {amount} и погасил долг.",
    en: "The autopilot sold {amount} of collateral and repaid debt.",
  },
  "crash.noActionNeeded": { ru: "Ваших действий не требуется.", en: "No action needed from you." },
  "crash.actionNeeded": { ru: "Нужно ваше действие: {action}.", en: "Action needed: {action}." },
} satisfies Messages;
