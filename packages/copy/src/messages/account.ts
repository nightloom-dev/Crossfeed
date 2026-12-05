import type { Messages } from "./message.js";

/** The account screen: header, health, headroom, where the money is, yield, banners. */
export const account = {
  "header.headroom": { ru: "Запас хода: {up} / {down}", en: "Headroom: {up} / {down}" },
  "header.switch.label": { ru: "Выбрать счёт", en: "Switch account" },
  "header.address.label": { ru: "Адрес счёта", en: "Account address" },
  "header.account": { ru: "Счёт", en: "Account" },
  "header.example": { ru: "Пример счёта", en: "Example account" },
  "header.closeAll.button": { ru: "Закрыть всё", en: "Close everything" },

  "health.title": { ru: "Здоровье", en: "Health" },
  "health.ok": { ru: "В норме", en: "Healthy" },
  "health.watch": { ru: "Внимание", en: "Watch" },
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
  "headroom.liquidationAt": { ru: "Ликвидация при {move}", en: "Liquidation at {move}" },
  "headroom.atRiskAt": { ru: "Под угрозой при {move}", en: "At risk from {move}" },
  "headroom.afterAction.note": {
    ru: "Запас хода посчитан с учётом действия, которое автопилот выполняет сейчас.",
    en: "Headroom counts the action the autopilot is taking now.",
  },
  "headroom.table.fall.label": { ru: "Падение крипты", en: "Crypto falls" },
  "headroom.table.rise.label": { ru: "Рост крипты", en: "Crypto rises" },
  "headroom.table.noLiquidation": { ru: "не ликвидирует", en: "doesn’t liquidate" },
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
    ru: "SOL, ETH и BTC здесь движутся вместе. В подробностях — каждая монета отдельно.",
    en: "Here SOL, ETH and BTC move together. Details show each coin separately.",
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
    ru: "Введите движение от {min} до {max}.",
    en: "Enter a move from {min} to {max}.",
  },
  "headroom.whatIf.netValue": { ru: "Капитал станет {value}", en: "Net value becomes {value}" },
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
    ru: "{count, plural, =1 {Выведет {amount} с Phoenix и погасит долг в Kamino} one {# раз выведет с Phoenix и погасит долг в Kamino, всего {amount}} few {# раза выведет с Phoenix и погасит долг в Kamino, всего {amount}} many {# раз выведет с Phoenix и погасит долг в Kamino, всего {amount}} other {# раза выведет с Phoenix и погасит долг в Kamino, всего {amount}}}",
    en: "{count, plural, =1 {Withdraws {amount} from Phoenix and repays Kamino debt} one {Withdraws from Phoenix and repays Kamino debt # time, {amount} in all} other {Withdraws from Phoenix and repays Kamino debt # times, {amount} in all}}",
  },
  "headroom.whatIf.action.returnExcess": {
    ru: "{count, plural, =1 {Вернёт излишек {amount} с Phoenix и погасит долг} one {# раз вернёт излишек с Phoenix и погасит долг, всего {amount}} few {# раза вернёт излишек с Phoenix и погасит долг, всего {amount}} many {# раз вернёт излишек с Phoenix и погасит долг, всего {amount}} other {# раза вернёт излишек с Phoenix и погасит долг, всего {amount}}}",
    en: "{count, plural, =1 {Returns {amount} of excess from Phoenix and repays debt} one {Returns excess from Phoenix and repays debt # time, {amount} in all} other {Returns excess from Phoenix and repays debt # times, {amount} in all}}",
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
    ru: "Это за пределами запаса хода: портфель под угрозой даже с Crossfeed.",
    en: "This is past your headroom: the portfolio is at risk even with Crossfeed.",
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
  "account.yield.title": { ru: "Доход", en: "Net yield" },
  "account.yield.perYear": { ru: "{rate} годовых", en: "{rate} a year" },
  "account.yield.last30": { ru: "За 30 дней: {amount}", en: "Last 30 days: {amount}" },
  "account.yield.negative": {
    ru: "Стратегия сейчас приносит убыток: {rate} годовых.",
    en: "The strategy is losing money right now: {rate} a year.",
  },
  "account.empty.title": { ru: "Счёт пока пуст", en: "Your account is empty" },
  "account.empty.body": {
    ru: "Откройте стратегию или пополните счёт.",
    en: "Open a strategy or add funds.",
  },
  "account.openStrategy.button": { ru: "Открыть стратегию", en: "Open a strategy" },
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
    ru: "Это пример, а не чей-то счёт: стратегия «{strategy}» на {capital} своих денег. Цены условные.",
    en: "This is an example, not anyone’s account: the {strategy} strategy on {capital} of the owner’s money. The prices are illustrative.",
  },
  "account.demo.button": { ru: "Посмотреть пример счёта", en: "See an example account" },

  "yield.breakdown.title": { ru: "Из чего складывается доход", en: "Where the yield comes from" },
  "yield.jlp": { ru: "Доход JLP", en: "JLP yield" },
  "yield.staking": { ru: "Стейкинг", en: "Staking" },
  "yield.borrowInterest": { ru: "Процент по займу", en: "Borrow interest" },
  "yield.funding": { ru: "Фандинг", en: "Funding" },
  "yield.fees": { ru: "Комиссии", en: "Fees" },
  "yield.total": { ru: "Итого", en: "Total" },
  "yield.estimate.note": {
    ru: "Оценка по условным ставкам: доход JLP 15\u00a0%, процент по займу 8,5\u00a0%, фандинг 4\u00a0% годовых. Живые ставки сайт пока не читает.",
    en: "An estimate at fixed example rates: JLP yield 15%, loan interest 8.5%, funding 4% a year. The site does not read live rates yet.",
  },

  "money.title": { ru: "Где деньги", en: "Where your money is" },
  "money.collateral": { ru: "Залог в Kamino", en: "Collateral on Kamino" },
  "money.debt": { ru: "Долг в Kamino", en: "Debt on Kamino" },
  "money.margin": { ru: "Маржа на Phoenix", en: "Margin on Phoenix" },
  "money.positions": { ru: "Позиции на Phoenix", en: "Positions on Phoenix" },
  "money.free": { ru: "Свободный остаток", en: "Free balance" },
  "money.earning": { ru: "Приносит доход", en: "Earning" },
  "money.idle": { ru: "Не приносит дохода", en: "Not earning" },
  "money.earningShare": {
    ru: "Приносит доход: {share} капитала",
    en: "Earning: {share} of net value",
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
  "venue.ltv": {
    ru: "LTV {ltv}, ликвидация при LTV {liquidationLtv}",
    en: "LTV {ltv}, liquidation at {liquidationLtv} LTV",
  },
  "venue.band": { ru: "Автопилот держит {low}–{high}", en: "The autopilot keeps {low}–{high}" },
  "venue.trigger": {
    ru: "Автопилот гасит долг выше {trigger}",
    en: "The autopilot repays above {trigger}",
  },
  "venue.minimum": {
    ru: "Автопилот доливает маржу ниже {min}",
    en: "The autopilot tops up below {min}",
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
