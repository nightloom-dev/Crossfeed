import type { Messages } from "./message.js";

/** What the owner does with the account: strategies, trading, funds, closing everything. */
export const operations = {
  "strategy.catalog.title": { ru: "Стратегии", en: "Strategies" },
  "strategy.open.button": { ru: "Открыть", en: "Open" },
  "strategy.comingSoon": { ru: "Скоро", en: "Coming soon" },
  "strategy.for.label": { ru: "Для кого", en: "Who it’s for" },
  "strategy.inside.label": { ru: "Что внутри", en: "What’s inside" },
  "strategy.risk.label": { ru: "Главный риск", en: "Main risk" },
  "strategy.yield.label": { ru: "Доход по текущим ставкам", en: "Yield at current rates" },

  "strategy.hedgedJlp.name": { ru: "JLP без цены SOL", en: "Hedged JLP" },
  "strategy.hedgedJlp.summary": {
    ru: "Доход JLP без ставки на цену SOL, ETH и BTC: шорты на Phoenix гасят движение крипты в JLP.",
    en: "JLP yield without a bet on SOL, ETH and BTC prices: shorts on Phoenix offset the crypto inside JLP.",
  },
  "strategy.hedgedJlp.for": {
    ru: "Держатели JLP и JLP Multiply",
    en: "JLP and JLP Multiply holders",
  },
  "strategy.hedgedJlp.inside": {
    ru: "JLP в Kamino, заём USDC, шорты SOL, ETH и BTC на Phoenix по составу JLP",
    en: "JLP on Kamino, a USDC loan, and SOL, ETH and BTC shorts on Phoenix matching JLP’s mix",
  },
  "strategy.hedgedJlp.risk": {
    ru: "Доход JLP может упасть ниже процента по займу и фандинга.",
    en: "JLP yield can fall below borrow interest and funding.",
  },
  "strategy.lstBasis.name": { ru: "Доход LST без цены SOL", en: "Hedged LST yield" },
  "strategy.lstBasis.summary": {
    ru: "Стейкинг плюс фандинг минус процент по займу, без ставки на цену SOL.",
    en: "Staking plus funding minus borrow interest, without a bet on the SOL price.",
  },
  "strategy.stocks.name": { ru: "Акции без продажи", en: "Borrow against stocks" },
  "strategy.stocks.summary": {
    ru: "Заём под xStocks и хедж на Phoenix на случай гэпа цены в понедельник.",
    en: "A loan against xStocks, with a Phoenix hedge against a Monday price gap.",
  },
  "strategy.trading.name": { ru: "Торговый счёт", en: "Trading account" },
  "strategy.trading.summary": {
    ru: "Любые позиции на Phoenix и маржа из займа под залог в Kamino. Пока маржа не нужна, она приносит доход.",
    en: "Any Phoenix positions, with margin borrowed against Kamino collateral. While margin isn’t needed, it earns.",
  },

  "strategy.wizard.params": { ru: "Параметры", en: "Parameters" },
  "strategy.wizard.preview": { ru: "Превью", en: "Preview" },
  "strategy.wizard.sign": { ru: "Подпись", en: "Signature" },
  "strategy.wizard.result": { ru: "Итог", en: "Result" },
  "strategy.amount.label": { ru: "Сколько вложить", en: "How much to put in" },
  "strategy.swap.hint": {
    ru: "USDC обменяется на JLP через Jupiter.",
    en: "USDC is swapped to JLP via Jupiter.",
  },
  "strategy.preview.loan": { ru: "Заём в Kamino: {amount}", en: "Kamino loan: {amount}" },
  "strategy.preview.shorts.title": { ru: "Шорты на Phoenix", en: "Shorts on Phoenix" },
  "strategy.preview.scenarios.title": {
    ru: "Если цена крипты изменится",
    en: "If crypto prices move",
  },
  "strategy.preview.risks.title": { ru: "Риски", en: "Risks" },
  "strategy.preview.negativeYield.body": {
    ru: "Сейчас стратегия убыточна: {rate} годовых. Открыть можно, но доход не покроет расходы.",
    en: "Right now this strategy loses money: {rate} a year. You can still open it, but the income won’t cover the costs.",
  },
  "strategy.preview.multiTx.body": {
    ru: "Всё не помещается в одну транзакцию: {count, plural, one {понадобится # подпись} few {понадобятся # подписи} many {понадобится # подписей} other {понадобится # подписи}}. После каждой счёт в безопасном состоянии.",
    en: "This doesn’t fit in one transaction: {count, plural, one {it needs # signature} other {it needs # signatures}}. After each one your account is in a safe state.",
  },
  "strategy.result.title": { ru: "Стратегия открыта", en: "Strategy opened" },
  "strategy.result.body": {
    ru: "Обзор показывает счёт таким, какой он сейчас в сети.",
    en: "The overview shows the account as the chain has it now.",
  },
  "strategy.hedgedJlp.once.note": {
    ru: "Шаблон открывается на 1×: ваш JLP становится залогом, а заём идёт только на маржу хеджа. 2× не предлагаем: ему нужен обмен, которого программа пока не делает.",
    en: "The template opens at 1×: your JLP becomes the collateral, and the loan is only the hedge’s margin. 2× is not offered: it needs a swap the program does not do yet.",
  },
  "strategy.hedgedJlp.hedgeCut.body": {
    ru: "Долгий рост цен может заставить автопилот закрыть часть хеджа. Тогда счёт растёт и падает вместе с криптой, пока вы не восстановите хедж.",
    en: "A long rally can make the autopilot close part of the hedge. The account then rises and falls with crypto prices until you restore the hedge.",
  },
  "strategy.hedgedJlp.borrowCap.body": {
    ru: "На маржу хеджа автопилот занимает не больше {cap} от стоимости залога. Дальше он сокращает хедж.",
    en: "For the hedge’s margin the autopilot borrows up to {cap} of the collateral’s value. Beyond that it reduces the hedge.",
  },
  "strategy.hedgedJlp.backtest.body": {
    ru: "На истории цен эта стратегия на 1× дала по медиане 6,6 % годовых в окнах, начавшихся в 2026 году, 16,8 % в 2025 и 42,3 % в 2024. Два окна из 30 закончились в минусе, худшее — на 41,7 % годовых. Прошлое ничего не обещает.",
    en: "On past prices this strategy at 1× made a median of 6.6% a year in the windows that started in 2026, 16.8% in 2025 and 42.3% in 2024. Two windows of 30 lost money, the worst 41.7% a year. The past promises nothing.",
  },
  "strategy.open.notEmpty.body": {
    ru: "На счёте уже есть средства. Шаблон открывается на пустом счёте, а этот пополняется в разделах «Средства» и «Заём».",
    en: "The account already holds funds. The template opens on an empty account; add to this one from Funds and Loan.",
  },
  "strategy.open.resume.note": {
    ru: "Если уйти посередине, сделанное останется на счёте. Довести можно в разделах «Средства» и «Заём», а выйти — через «Закрыть всё».",
    en: "If you leave midway, what is done stays in the account. Finish from Funds and Loan, or leave with Close everything.",
  },
  "strategy.step.settings.label": {
    ru: "Поставить пороги автопилота для этой стратегии",
    en: "Set the autopilot’s thresholds for this strategy",
  },
  "strategy.step.collateral.label": {
    ru: "Внести {amount} в Kamino как залог",
    en: "Add {amount} to Kamino as collateral",
  },
  "strategy.step.loan.label": { ru: "Занять {amount} в Kamino", en: "Borrow {amount} on Kamino" },
  "strategy.step.margin.label": {
    ru: "Внести {amount} на Phoenix как маржу",
    en: "Add {amount} to Phoenix as margin",
  },
  "strategy.step.short.label": {
    ru: "Открыть шорт {amount} на Phoenix",
    en: "Short {amount} on Phoenix",
  },
  "strategy.step.partial.body": {
    ru: "Phoenix исполнил ордер не целиком: цена ушла дальше проскальзывания. Подпишите ещё раз, чтобы выставить остаток.",
    en: "Phoenix did not fill the whole order within the slippage. Sign again to place the rest.",
  },
  "strategy.short.notPinned.body": {
    ru: "Счёт не закрепил рынок {asset} на Phoenix, поэтому шаблон не может открыть этот шорт.",
    en: "The account does not pin Phoenix’s {asset} market, so the template cannot open this short.",
  },
  "strategy.short.noMarket.body": {
    ru: "Phoenix не ответил про рынок {asset}. Попробуйте ещё раз чуть позже.",
    en: "Phoenix did not answer about the {asset} market. Try again in a moment.",
  },
  "strategy.short.notFresh.body": {
    ru: "Цена {asset} на Phoenix устарела, и у ордера не было бы безопасного предела. Попробуйте ещё раз чуть позже.",
    en: "Phoenix’s price for {asset} is out of date, so the order would have no safe limit. Try again in a moment.",
  },
  "strategy.short.unreadable.body": {
    ru: "Не удалось прочитать рынок {asset} на Phoenix. Попробуйте ещё раз чуть позже.",
    en: "Couldn’t read Phoenix’s {asset} market. Try again in a moment.",
  },
  "strategy.short.crossed.body": {
    ru: "После резкого движения цены в книге заявок Phoenix остались заявки по старым ценам, и ордер не помещается в одну транзакцию. Уберите эти заявки отдельной транзакцией, затем подпишите шорт ещё раз.",
    en: "After a fast price move, Phoenix’s order book holds orders at old prices, and the order doesn’t fit in one transaction. Clear these orders in a transaction of their own, then sign the short again.",
  },
  "strategy.short.uncross.button": { ru: "Убрать старые заявки", en: "Clear old orders" },
  "strategy.hedgeDrift.body": {
    ru: "Хедж разошёлся с составом JLP на {drift}. Пересоберите его одной транзакцией.",
    en: "The hedge is {drift} off JLP’s mix. Rebalance it in one transaction.",
  },
  "strategy.rebalance.button": { ru: "Пересобрать хедж", en: "Rebalance hedge" },

  "trade.title": { ru: "Торговля", en: "Trade" },
  "trade.market.label": { ru: "Рынок", en: "Market" },
  "trade.side.label": { ru: "Сторона", en: "Side" },
  "trade.side.long": { ru: "Лонг", en: "Long" },
  "trade.side.short": { ru: "Шорт", en: "Short" },
  "trade.size.label": { ru: "Размер", en: "Size" },
  "trade.type.label": { ru: "Тип ордера", en: "Order type" },
  "trade.type.market": { ru: "Рыночный", en: "Market" },
  "trade.type.limit": { ru: "Лимитный", en: "Limit" },
  "trade.price.label": { ru: "Цена", en: "Price" },
  "trade.reduceOnly.label": { ru: "Только сокращение", en: "Reduce only" },
  "trade.reduceOnly.hint": {
    ru: "Ордер может только уменьшить позицию.",
    en: "The order can only shrink a position.",
  },
  "trade.impact.title": { ru: "Как изменится риск", en: "How your risk changes" },
  "trade.impact.headroomDrop": {
    ru: "Запас хода сократится с {before} до {after}.",
    en: "Headroom drops from {before} to {after}.",
  },
  "trade.submit.button": { ru: "Отправить ордер", en: "Place order" },
  "trade.marginShort.body": {
    ru: "Маржи не хватает на {amount}. Занять под залог в Kamino в той же транзакции?",
    en: "You’re {amount} short on margin. Borrow it against your Kamino collateral in the same transaction?",
  },
  "trade.borrow.button": { ru: "Занять {amount}", en: "Borrow {amount}" },
  "trade.positions.title": { ru: "Позиции", en: "Positions" },
  "trade.positions.empty": { ru: "Открытых позиций нет.", en: "No open positions." },
  "trade.orders.title": { ru: "Открытые ордера", en: "Open orders" },
  "trade.orders.empty": { ru: "Открытых ордеров нет.", en: "No open orders." },
  "trade.position.entry": { ru: "Цена входа", en: "Entry price" },
  "trade.position.mark": { ru: "Цена маркировки", en: "Mark price" },
  "trade.position.pnl": { ru: "PnL", en: "PnL" },
  "trade.position.close.button": { ru: "Закрыть позицию", en: "Close position" },
  "trade.delegate.note": {
    ru: "Позиции, открытые через делегата Phoenix в другом интерфейсе, видны здесь, и автопилот их защищает.",
    en: "Positions opened through a Phoenix delegate in another interface show up here, and the autopilot protects them.",
  },

  "funds.tabs.label": { ru: "Пополнить или вывести", en: "Add or withdraw" },
  "funds.deposit.title": { ru: "Пополнить", en: "Add funds" },
  "funds.withdraw.title": { ru: "Вывести", en: "Withdraw" },
  "funds.asset.label": { ru: "Актив", en: "Asset" },
  "funds.amount.label": { ru: "Сумма", en: "Amount" },
  "funds.max.button": { ru: "Максимум", en: "Max" },
  "funds.available": { ru: "Доступно: {amount}", en: "Available: {amount}" },
  "funds.amount.invalid.tooMuch": {
    ru: "Больше, чем доступно. Максимум — {max}.",
    en: "More than is available. The maximum is {max}.",
  },
  "funds.amount.invalid.notNumber": {
    ru: "Введите число, например {example}.",
    en: "Enter a number, for example {example}.",
  },
  "funds.amount.invalid.tooPrecise": {
    ru: "У {asset} не больше {decimals, plural, one {# знака} few {# знаков} many {# знаков} other {# знака}} после запятой.",
    en: "{asset} has at most {decimals, plural, one {# decimal place} other {# decimal places}}.",
  },
  "funds.amount.invalid.positive": {
    ru: "Сумма должна быть больше нуля.",
    en: "The amount must be more than zero.",
  },
  "funds.to.label": { ru: "Куда", en: "Where to" },
  "funds.to.kamino": { ru: "Залог в Kamino", en: "Kamino collateral" },
  "funds.to.phoenix": { ru: "Маржа на Phoenix", en: "Phoenix margin" },
  "funds.withdraw.destination": {
    ru: "На ваш кошелёк {address}. Другого получателя у счёта нет.",
    en: "To your wallet {address}. The account can’t send anywhere else.",
  },
  "funds.withdraw.limited": {
    ru: "Вывести можно не больше {max}: иначе {venue} окажется слишком близко к ликвидации.",
    en: "You can withdraw at most {max}; more would leave {venue} too close to liquidation.",
  },
  "funds.withdraw.queued": {
    ru: "Вывод с Phoenix встанет в очередь: общий бюджет выводов Phoenix сейчас исчерпан. Заявка стоит {fee}, выплата придёт, когда очередь дойдёт до неё.",
    en: "The Phoenix withdrawal will be queued: Phoenix’s shared withdrawal budget is used up right now. The request costs {fee}, and the payout comes when the queue reaches it.",
  },
  "funds.loading": { ru: "Читаем счёт и кошелёк…", en: "Reading the account and the wallet…" },
  "funds.deposit.lead": {
    ru: "С вашего кошелька на счёт и сразу на площадку, одной транзакцией.",
    en: "From your wallet into the account and straight on to the venue, in one transaction.",
  },
  "funds.connect.body": {
    ru: "Это действие подписывает владелец счёта. Подключите его кошелёк.",
    en: "The account’s owner signs this. Connect the owner’s wallet.",
  },
  "funds.noVenue.body": {
    ru: "У счёта пока не открыта ни одна площадка, вносить некуда.",
    en: "The account has no venue open yet, so there is nowhere to add funds.",
  },
  "funds.deposit.done.title": { ru: "Средства внесены", en: "Funds added" },
  "funds.deposit.done.body": {
    ru: "{amount} теперь здесь: {where}.",
    en: "{amount} is now here: {where}.",
  },
  "loan.title": { ru: "Заём в Kamino", en: "Kamino loan" },
  "loan.button": { ru: "Заём", en: "Loan" },
  "loan.move.label": { ru: "Что сделать", en: "What to do" },
  "loan.move.borrow": { ru: "Занять USDC под залог", en: "Borrow USDC against collateral" },
  "loan.move.repayFromWallet": { ru: "Погасить с кошелька", en: "Repay from wallet" },
  "loan.move.repayFromFree": {
    ru: "Погасить свободными USDC счёта",
    en: "Repay with the account’s free USDC",
  },
  "loan.none.body": {
    ru: "Занять пока не под что, и долга нет. Сначала внесите залог в Kamino.",
    en: "There’s nothing to borrow against yet, and no debt. Add Kamino collateral first.",
  },
  "loan.debt.note": { ru: "Долг сейчас: {debt}.", en: "Debt now: {debt}." },
  "loan.borrow.limited": {
    ru: "Занять можно не больше {max}: иначе Kamino окажется слишком близко к ликвидации.",
    en: "You can borrow at most {max}; more would leave Kamino too close to liquidation.",
  },
  "loan.borrow.button": { ru: "Занять", en: "Borrow" },
  "loan.repay.button": { ru: "Погасить", en: "Repay" },
  "loan.borrow.done.title": { ru: "Заём получен", en: "Loan taken" },
  "loan.borrow.done.body": {
    ru: "{amount} теперь на счёте как свободные USDC. Внесите их в маржу Phoenix или выведите на кошелёк.",
    en: "{amount} is now in the account as free USDC. Add it to Phoenix margin or withdraw it to your wallet.",
  },
  "loan.repay.done.title": { ru: "Долг погашен", en: "Debt repaid" },
  "loan.repay.done.body": {
    ru: "В погашение долга Kamino ушло {amount}.",
    en: "{amount} went to repay the Kamino debt.",
  },
  "funds.from.wallet": { ru: "С кошелька", en: "From wallet" },
  "funds.from.label": { ru: "Откуда", en: "From" },
  "funds.from.free": { ru: "Свободные USDC на счёте", en: "Free USDC in the account" },
  "funds.withdraw.lead": {
    ru: "С площадки на счёт и сразу на ваш кошелёк, одной транзакцией.",
    en: "From the venue into the account and straight on to your wallet, in one transaction.",
  },
  "funds.withdraw.none.body": {
    ru: "Выводить пока нечего: на счёте и площадках пусто.",
    en: "There is nothing to withdraw yet: the account and its venues are empty.",
  },
  "funds.withdraw.unclaimed.note": {
    ru: "Из них {amount} выплатил Phoenix по заявке из очереди.",
    en: "Of that, {amount} is a payout Phoenix made for a queued request.",
  },
  "funds.withdraw.queue.body": {
    ru: "Phoenix сейчас не выплачивает сразу: его общий бюджет выводов исчерпан. Заявку можно поставить в очередь. Phoenix берёт за неё комиссию, выплата придёт на счёт, когда очередь дойдёт до заявки, и её можно будет вывести отсюда как свободные USDC.",
    en: "Phoenix isn’t paying out at once right now: its shared withdrawal budget is used up. You can queue the request. Phoenix charges a fee for it, the payout reaches the account when the queue gets to the request, and you can then withdraw it from here as free USDC.",
  },
  "funds.withdraw.queue.button": { ru: "Поставить в очередь", en: "Queue the request" },
  "funds.withdraw.done.title": { ru: "Средства выведены", en: "Funds withdrawn" },
  "funds.withdraw.done.body": {
    ru: "{amount} отправлены на ваш кошелёк.",
    en: "{amount} was sent to your wallet.",
  },
  "funds.withdraw.queued.done.title": { ru: "Заявка в очереди", en: "Request queued" },
  "funds.withdraw.queued.done.body": {
    ru: "Заявка на {amount} стоит в очереди Phoenix. Когда Phoenix её выплатит, выведите деньги отсюда как свободные USDC.",
    en: "The request for {amount} is in Phoenix’s queue. When Phoenix pays it, withdraw the money from here as free USDC.",
  },
  "funds.deposit.button": { ru: "Пополнить", en: "Add funds" },
  "funds.withdraw.button": { ru: "Вывести", en: "Withdraw" },

  "history.title": { ru: "История операций", en: "History" },
  "history.loading": { ru: "Читаем транзакции счёта…", en: "Reading the account’s transactions…" },
  "history.empty": {
    ru: "У счёта пока нет операций.",
    en: "This account has no activity yet.",
  },
  "history.fromChain.note": {
    ru: "История читается прямо из сети Solana: сначала последние транзакции счёта.",
    en: "Activity is read straight from Solana: the account’s latest transactions first.",
  },
  "history.older.button": { ru: "Показать более ранние", en: "Show earlier" },
  "history.by.owner": { ru: "Владелец", en: "Owner" },
  "history.by.autopilot": { ru: "Автопилот", en: "Autopilot" },
  "history.caller": { ru: "Запустил {address}.", en: "Triggered by {address}." },
  "history.event.created": { ru: "Счёт создан", en: "Account created" },
  "history.event.settings.applied": {
    ru: "Настройки автопилота изменены",
    en: "Autopilot settings changed",
  },
  "history.event.settings.scheduled": {
    ru: "Новые настройки автопилота вступят в силу {time}",
    en: "New autopilot settings take effect {time}",
  },
  "history.event.settings.appliedAfterDelay": {
    ru: "Отложенные настройки автопилота вступили в силу",
    en: "Scheduled autopilot settings took effect",
  },
  "history.event.venue.kamino": {
    ru: "Открыта позиция в Kamino",
    en: "Kamino position opened",
  },
  "history.event.venue.phoenix": {
    ru: "Подключён торговый аккаунт Phoenix",
    en: "Phoenix trading account connected",
  },
  "history.event.depositCollateral": {
    ru: "Внесён залог в Kamino: {amount}",
    en: "Collateral added on Kamino: {amount}",
  },
  "history.event.withdrawCollateral": {
    ru: "Залог выведен из Kamino: {amount}",
    en: "Collateral withdrawn from Kamino: {amount}",
  },
  "history.event.borrow": { ru: "Заём в Kamino: {amount}", en: "Borrowed on Kamino: {amount}" },
  "history.event.repay": {
    ru: "Погашен долг в Kamino: {amount}",
    en: "Kamino debt repaid: {amount}",
  },
  "history.event.depositMargin": {
    ru: "Внесена маржа на Phoenix: {amount}",
    en: "Margin added on Phoenix: {amount}",
  },
  "history.event.withdrawMargin": {
    ru: "Маржа выведена с Phoenix: {amount}",
    en: "Margin withdrawn from Phoenix: {amount}",
  },
  "history.event.withdrawMargin.queued": {
    ru: "Вывод {amount} с Phoenix встал в очередь",
    en: "Withdrawal of {amount} from Phoenix was queued",
  },
  "history.event.claimMargin": {
    ru: "Получена выплата из очереди Phoenix: {amount}",
    en: "Queued Phoenix withdrawal received: {amount}",
  },
  "history.event.withdrawTokens": {
    ru: "Выведено на кошелёк владельца: {amount}",
    en: "Withdrawn to the owner’s wallet: {amount}",
  },
  "history.event.withdrawTokens.other": {
    ru: "Токены выведены на кошелёк владельца",
    en: "Tokens withdrawn to the owner’s wallet",
  },
  "history.event.closeTokenAccount": {
    ru: "Закрыт пустой токен-аккаунт, владельцу вернулось {amount}",
    en: "An empty token account was closed; {amount} went back to the owner",
  },
  "history.event.order.placed": {
    ru: "Ордер на Phoenix: {side} {size}",
    en: "Phoenix order: {side} {size}",
  },
  "history.event.order.reduced": {
    ru: "Сокращение позиции на Phoenix: {side} {size}",
    en: "Phoenix position reduced: {side} {size}",
  },
  "history.event.order.cancelled": {
    ru: "Отменены ордера на рынке {market}",
    en: "Orders cancelled on the {market} market",
  },
  "history.side.buy": { ru: "покупка", en: "buy" },
  "history.side.sell": { ru: "продажа", en: "sell" },
  "history.event.protected.queued": {
    ru: "Phoenix поставил вывод в очередь. Долг погасится, когда придёт выплата.",
    en: "Phoenix queued the withdrawal. The debt is repaid once it pays out.",
  },
  "history.event.withdrawalFinished": {
    ru: "Пришла выплата из очереди Phoenix: {amount}. Погашено долга: {repaid}",
    en: "The queued Phoenix withdrawal arrived: {amount}. Debt repaid: {repaid}",
  },
  "history.event.withdrawalFinished.missed": {
    ru: "Выплата {amount} из очереди Phoenix не пришла вовремя. Автопилот продолжает работу без неё",
    en: "The queued Phoenix withdrawal of {amount} didn’t arrive in time. The autopilot goes on without it",
  },
  "history.event.withdrawalUnpaid": {
    ru: "Выплата {amount} из очереди Phoenix задерживается",
    en: "The queued Phoenix withdrawal of {amount} is late",
  },
  "history.event.other": { ru: "Операция со счётом", en: "Account operation" },

  "closeAll.title": { ru: "Закрыть всё", en: "Close everything" },
  "closeAll.intro": {
    ru: "Позиции на Phoenix закроются, долг в Kamino погасится, а залог и остатки вернутся на ваш кошелёк.",
    en: "Phoenix positions close, Kamino debt is repaid, and your collateral and balances return to your wallet.",
  },
  "closeAll.estimate": { ru: "Вернётся на кошелёк: {amount}", en: "Back to your wallet: {amount}" },
  "closeAll.costs": {
    ru: "Комиссии и проскальзывание: {amount}",
    en: "Fees and slippage: {amount}",
  },
  "closeAll.withoutUs.note": {
    ru: "Закрыть всё можно и без нашего сайта, через CLI. Как — в справке.",
    en: "You can close everything without our website too, via the CLI. Help explains how.",
  },
  "closeAll.start.button": { ru: "Начать закрытие", en: "Start closing" },
  "closeAll.resume.button": { ru: "Продолжить закрытие", en: "Continue closing" },
  "closeAll.start.connect": {
    ru: "Подключите кошелёк владельца, чтобы начать.",
    en: "Connect the owner’s wallet to start.",
  },
  "closeAll.run.title": { ru: "Ход закрытия", en: "Closing progress" },
  "closeAll.run.note": {
    ru: "Страница запускает тот же инструмент закрытия, что и командная строка, и показывает его сообщения, на английском. Перед каждой транзакцией он спрашивает вас, а затем спрашивает кошелёк.",
    en: "This page runs the same close-all tool as the command line and shows its messages. It asks you before every transaction, and then your wallet asks.",
  },
  "closeAll.run.working": { ru: "Идёт закрытие", en: "Closing in progress" },
  "closeAll.run.yes.button": { ru: "Да", en: "Yes" },
  "closeAll.run.no.button": { ru: "Нет, остановить", en: "No, stop" },
  "closeAll.run.stopped.title": { ru: "Закрытие остановлено", en: "Closing stopped" },
  "closeAll.run.failed.title": { ru: "Закрытие не удалось", en: "Closing failed" },
  "closeAll.run.resume.body": {
    ru: "Что уже сделано, остаётся сделанным. Закрытие продолжится с того, что сейчас в сети.",
    en: "What is done stays done. Closing resumes from what the chain shows now.",
  },
  "closeAll.start.example": {
    ru: "Это пример: закрывать нечего.",
    en: "This is an example: there is nothing to close.",
  },
  "closeAll.start.readOnly": {
    ru: "Закрыть счёт может только его владелец.",
    en: "Only the account’s owner can close it.",
  },
  "closeAll.empty": {
    ru: "На счёте ничего нет: закрывать нечего.",
    en: "The account holds nothing: there is nothing to close.",
  },
  "closeAll.steps.title": { ru: "Шаги по порядку", en: "The steps, in order" },
  "closeAll.step.closePositions": {
    ru: "Отменить ордера и закрыть позиции на Phoenix",
    en: "Cancel orders and close Phoenix positions",
  },
  "closeAll.step.withdrawMargin": {
    ru: "Вывести маржу с Phoenix",
    en: "Withdraw margin from Phoenix",
  },
  "closeAll.step.repayDebt": { ru: "Погасить долг в Kamino", en: "Repay Kamino debt" },
  "closeAll.step.withdrawCollateral": {
    ru: "Вывести залог из Kamino на кошелёк",
    en: "Withdraw Kamino collateral to your wallet",
  },
  "closeAll.step.sweep": {
    ru: "Перевести остатки на кошелёк",
    en: "Send remaining balances to your wallet",
  },
  "closeAll.queued.body": {
    ru: "Заявка в очереди Phoenix. Выплату сделает Phoenix, когда очередь дойдёт до неё. Страницу можно закрыть.",
    en: "The request is in Phoenix’s queue. Phoenix pays out when the queue reaches it. You can close this page.",
  },
  "closeAll.sellCollateral.body": {
    ru: "На погашение не хватает USDC, поэтому продадим часть залога. Проскальзывание — не больше {slippage}.",
    en: "There isn’t enough USDC to repay, so part of the collateral will be sold, with slippage of at most {slippage}.",
  },
  "closeAll.topUp.body": {
    ru: "USDC на счёте не хватает на весь долг. Залог при закрытии не продаётся: инструмент спросит, отправить ли недостающие USDC с вашего кошелька, и тогда весь залог вернётся вам. Оценка выше посчитана так, будто эта часть залога продана.",
    en: "The account’s USDC does not cover its debt. Closing sells no collateral: the tool asks whether to send the missing USDC from your wallet, and then all the collateral returns to you. The estimate above counts as if that part of the collateral were sold.",
  },
  "closeAll.done.title": { ru: "Всё закрыто", en: "Everything is closed" },
  "closeAll.done.body": {
    ru: "На ваш кошелёк вернулось {amount}.",
    en: "{amount} has returned to your wallet.",
  },
} satisfies Messages;
