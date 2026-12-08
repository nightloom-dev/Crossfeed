import type { Messages } from "./message.js";

/** What the owner does with the account: strategies, trading, funds, closing everything. */
export const operations = {
  "strategy.catalog.title": { ru: "Стратегии", en: "Strategies" },
  "strategy.open.button": { ru: "Открыть", en: "Open" },
  "strategy.hedgedJlp.open.button": { ru: "Открыть «JLP без цены SOL»", en: "Open Hedged JLP" },
  "strategy.comingSoon": { ru: "Скоро", en: "Coming soon" },
  "strategy.for.label": { ru: "Для кого", en: "Who it’s for" },
  "strategy.inside.label": { ru: "Что внутри", en: "What’s inside" },
  "strategy.risk.label": { ru: "Главный риск", en: "Main risk" },
  "strategy.yield.label": { ru: "Доход по условным ставкам", en: "Yield at example rates" },

  "strategy.hedgedJlp.name": { ru: "JLP без цены SOL", en: "Hedged JLP" },
  "strategy.hedgedJlp.summary": {
    ru: "Доход JLP без ставки на цену SOL, ETH и BTC: шорты на Phoenix гасят движение крипты в JLP.",
    en: "JLP yield without a bet on SOL, ETH and BTC prices: shorts on Phoenix offset the crypto inside JLP.",
  },
  "strategy.hedgedJlp.partial.summary": {
    ru: "Доход JLP с шортами на Phoenix против {hedged} внутри JLP. {unhedged} на этом счёте остаётся без хеджа: у счёта нет этого рынка на Phoenix.",
    en: "JLP yield with shorts on Phoenix against the {hedged} inside JLP. On this account {unhedged} stays unhedged: it has no such market on Phoenix.",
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
  "strategy.preview.scenarios.title": {
    ru: "Если цена крипты изменится",
    en: "If crypto prices move",
  },
  "strategy.preview.risks.title": { ru: "Риски", en: "Risks" },
  "strategy.summary.title": { ru: "Коротко", en: "At a glance" },
  "strategy.summary.signatures.label": { ru: "Подписей", en: "Signatures" },
  "strategy.glance.hedge.label": { ru: "Хедж на Phoenix", en: "Hedged on Phoenix" },
  "strategy.glance.hedge.partial": {
    ru: "{hedged}; {unhedged} без хеджа",
    en: "{hedged}; {unhedged} unhedged",
  },
  "strategy.glance.loan.label": { ru: "Заём в Kamino", en: "Kamino loan" },
  "account.yield.past.atOne.label": {
    ru: "На ценах 2026 года, стратегия с плечом 1×, окна по 30 дней",
    en: "On 2026’s prices, the strategy at 1×, 30-day windows",
  },
  "strategy.glance.past.label": {
    ru: "На ценах 2026 года, по 30 дней",
    en: "On 2026’s prices, 30-day windows",
  },
  "strategy.glance.past.value": {
    ru: "медиана +6,6\u00a0% годовых · худшие 30 дней −3,4\u00a0%",
    en: "median +6.6% a year · worst 30 days −3.4%",
  },
  "strategy.glance.example.note": {
    ru: "По условным ставкам вышло бы ≈\u00a0{rate} годовых. Это не прогноз: строка выше — то, что дали прошлые цены.",
    en: "At example rates it would be ≈\u00a0{rate} a year. That’s no forecast: the line above is what past prices gave.",
  },
  "strategy.summary.details.note": {
    ru: "Подробно — ниже: запас хода, что внутри и риски.",
    en: "The details are below: the headroom, what’s inside and the risks.",
  },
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
    ru: "Стратегия открывается на 1×: ваш JLP становится залогом, а заём идёт только на маржу хеджа. 2× пока недоступно.",
    en: "The strategy opens at 1×: your JLP becomes the collateral, and the loan only funds the hedge’s margin. 2× isn’t available yet.",
  },
  "strategy.hedgedJlp.hedgeCut.body": {
    ru: "Долгий рост цен может заставить автопилот закрыть часть хеджа. Тогда счёт растёт и падает вместе с криптой, пока вы не восстановите хедж.",
    en: "A long rally can make the autopilot close part of the hedge. The account then rises and falls with crypto prices until you rebalance the hedge from the overview.",
  },
  "strategy.hedgedJlp.borrowCap.body": {
    ru: "На маржу хеджа автопилот занимает не дальше загрузки займа {load}. Дальше он сокращает хедж.",
    en: "For the hedge’s margin the autopilot borrows up to debt load {load}. Beyond that it reduces the hedge.",
  },
  "strategy.hedgedJlp.backtest.body": {
    ru: "На истории цен эта стратегия на 1× дала по медиане 6,6 % годовых в 30-дневных окнах, начавшихся в 2026 году (16,8 % в 2025-м и 42,3 % в 2024-м). Два окна из 30 закончились в минусе; худшее потеряло 3,4 % за свои 30 дней. Прошлое ничего не обещает.",
    en: "On past prices this strategy at 1× earned a median of 6.6% a year over the 30-day windows that started in 2026 (16.8% in 2025, 42.3% in 2024). 2 of those 30 windows lost money; the worst lost 3.4% in its 30 days. The past promises nothing.",
  },
  "strategy.open.notEmpty.body": {
    ru: "Стратегия открывается один раз, на пустом счёте. Чтобы вернуть хедж к составу JLP, пересоберите его; деньги добавляются в разделах «Средства» и «Заём».",
    en: "The strategy opens once, on an empty account. To bring the hedge back to JLP’s mix, rebalance it; to add money, use Funds and Loan.",
  },
  "strategy.open.notEmpty.title": {
    ru: "Стратегия уже работает на этом счёте",
    en: "Hedged JLP is already running on this account",
  },
  "strategy.open.resume.title": {
    ru: "Закончить открытие стратегии",
    en: "Finish opening the strategy",
  },
  "strategy.open.resume.body": {
    ru: "На залоге в Kamino {amount}, а шортов ещё нет. Открытие продолжится отсюда: сделанные шаги пропускаются, ничего не повторяется.",
    en: "{amount} is on Kamino as collateral and there are no shorts yet. Opening goes on from there: the steps already done are skipped, nothing is done twice.",
  },
  "strategy.open.resume.button": { ru: "Продолжить открытие", en: "Continue opening" },
  "strategy.open.resume.note": {
    ru: "Если уйти посередине, сделанное останется на счёте. Недостающие шорты поставит «Пересобрать хедж»; остальное двигают «Средства» и «Заём в Kamino»; «Закрыть всё» отменит всё целиком.",
    en: "If you leave midway, what is done stays in the account. Rebalance hedge places the missing shorts; Funds and Kamino loan move the rest; Close everything undoes it all.",
  },
  "strategy.step.settings.label": {
    ru: "Поставить пороги автопилота для этой стратегии",
    en: "Set the autopilot’s thresholds for this strategy",
  },
  "strategy.step.collateral.label": {
    ru: "Внести {amount} в Kamino как залог",
    en: "Add {amount} to Kamino as collateral",
  },
  "strategy.step.sign.button": { ru: "Подписать шаг {number}", en: "Sign step {number}" },
  "strategy.step.confirmed.body": {
    ru: "Шаг {number} подтверждён в сети.",
    en: "Step {number} is confirmed on chain.",
  },
  "strategy.step.loan.label": { ru: "Занять {amount} в Kamino", en: "Borrow {amount} on Kamino" },
  "strategy.step.settings.body": {
    ru: "Кошелёк попросит подписать пороги автопилота для Hedged JLP. Деньги на этом шаге не двигаются.",
    en: "Your wallet asks you to sign the autopilot’s thresholds for Hedged JLP. No money moves in this step.",
  },
  "strategy.step.collateral.body": {
    ru: "Кошелёк попросит перевести {amount} с него в залог счёта в Kamino.",
    en: "Your wallet asks to move {amount} from it to the account’s collateral on Kamino.",
  },
  "strategy.step.loan.body": {
    ru: "Kamino даст в долг {amount} под этот залог. До следующего шага они лежат на счёте как свободные USDC.",
    en: "Kamino lends {amount} against that collateral. Until the next step it stays in the account as free USDC.",
  },
  "strategy.step.margin.body": {
    ru: "Занятые {amount} уходят на Phoenix маржой для шортов.",
    en: "The {amount} borrowed goes to Phoenix as margin for the shorts.",
  },
  "strategy.rebalance.fees": {
    ru: "комиссия сети в SOL — меньше {amount}; продажа на Phoenix — проскальзывание до {slippage} (до ≈\u00a0{trade}) и торговая комиссия Phoenix",
    en: "network fee in SOL, under {amount}; the sale on Phoenix — slippage of at most {slippage} (up to ≈\u00a0{trade}) and Phoenix’s trading fee",
  },
  "strategy.step.short.body": {
    ru: "Рыночная продажа на Phoenix с проскальзыванием не больше {slippage}. Если заявка исполнится частично, подпишите шаг ещё раз — на остаток.",
    en: "A market sell on Phoenix, with slippage of at most {slippage}. If it fills only in part, sign the step again for the rest.",
  },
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
    ru: "Счёт не подключён к рынку {asset} на Phoenix, поэтому этот шорт открыть нельзя.",
    en: "The account isn’t set up for Phoenix’s {asset} market, so this short can’t be opened.",
  },
  "strategy.preview.unhedged.body": {
    ru: "Шорт {asset} не откроется: рынки Phoenix задаются при создании счёта, и у этого счёта нет рынка {asset}. {asset} внутри вашего JLP, около {value}, останется без хеджа; запас хода это уже учитывает. Стратегию можно открыть и так.",
    en: "No {asset} short: Phoenix markets are fixed when an account is created, and this one has no {asset} market. The {asset} inside your JLP, about {value}, stays unhedged; the headroom already counts it. You can still open the strategy as it is.",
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
  "strategy.rebalance.title": {
    ru: "Пересобрать хедж",
    en: "Rebalance hedge",
  },
  "strategy.rebalance.share": {
    ru: "Сейчас хедж покрывает {share} крипты в JLP.",
    en: "The hedge now covers {share} of JLP’s crypto.",
  },
  "strategy.rebalance.after": {
    ru: "С новыми шортами он покроет {share}.",
    en: "With the new shorts it covers {share}.",
  },
  "strategy.rebalance.unpinned": {
    ru: "{assets}: на этом счёте нет рынка Phoenix, эта часть JLP остаётся без хеджа.",
    en: "{assets}: this account has no Phoenix market for it, so that part of JLP stays unhedged.",
  },
  "strategy.rebalance.none": {
    ru: "Все шорты, которые этот счёт может открыть, уже открыты в нужном размере.",
    en: "Every short this account can place is already the right size.",
  },
  "strategy.rebalance.empty.title": {
    ru: "Хеджировать пока нечего",
    en: "Nothing to hedge yet",
  },
  "strategy.rebalance.empty.body": {
    ru: "На счёте ещё нет JLP. Откройте Hedged JLP: шорты встанут вместе с ним.",
    en: "The account holds no JLP yet. Open Hedged JLP: the shorts come with it.",
  },
  "strategy.rebalance.short.value": {
    ru: "{amount} · {value}",
    en: "{amount} · {value}",
  },
  "strategy.rebalance.again.note": {
    ru: "Повторная подпись не удваивает шорт: страница выставляет только то, чего ещё не хватает.",
    en: "Signing again never doubles a short: the page places only what is still missing.",
  },
  "strategy.rebalance.topUp.note": {
    ru: "После новых шортов уровень маржи Phoenix — {level}, ниже вашего минимума {min}: автопилот займёт около {amount} в Kamino и внесёт их маржой.",
    en: "After the new shorts the Phoenix margin level is {level}, below your {min} minimum: the autopilot will borrow about {amount} on Kamino and add it as margin.",
  },
  "strategy.rebalance.cut.note": {
    ru: "После новых шортов уровень маржи Phoenix — {level}, ниже минимума {min}, а Kamino не может дать столько в долг: автопилот сразу закроет часть хеджа. Сначала внесите маржу в разделе «Средства».",
    en: "After the new shorts the Phoenix margin level is {level}, below your {min} minimum, and Kamino can’t lend enough: the autopilot would close part of the hedge right away. Add margin from Funds first.",
  },
  "strategy.rebalance.belowMin.note": {
    ru: "После новых шортов уровень маржи Phoenix — {level}, ниже вашего минимума {min}, а в этом режиме автопилот её не доложит. Сначала внесите маржу в разделе «Средства».",
    en: "After the new shorts the Phoenix margin level is {level}, below your {min} minimum, and in this mode the autopilot won’t top it up. Add margin from Funds first.",
  },
  "strategy.rebalance.over": {
    ru: "Шорт {assets} больше, чем {assets} внутри вашего JLP: на росте этот излишек теряет деньги. Уменьшать шорт приложение пока не умеет.",
    en: "The {assets} short is larger than the {assets} inside your JLP: on a rise that extra loses money. The app can’t reduce a short yet.",
  },
  "strategy.rebalance.over.fix": {
    ru: "Сначала добавьте около {jlp} (≈\u00a0{value}) в залог Kamino: тогда один ребаланс выровняет все шорты. Или закройте всё.",
    en: "Add about {jlp} (≈\u00a0{value}) to Kamino collateral first: then one rebalance evens out every short. Or close everything.",
  },
  "strategy.rebalance.over.link": {
    ru: "Добавить {jlp}",
    en: "Add {jlp}",
  },
  "strategy.rebalance.resume.note": {
    ru: "Каждый шорт — отдельная подпись. Если уйти посередине, открытые шорты останутся, а остальное можно добавить, вернувшись на эту страницу.",
    en: "Each short is its own signature. If you leave midway, the shorts placed stay, and this page adds the rest when you come back.",
  },
  "strategy.rebalance.result.title": { ru: "Хедж пересобран", en: "The hedge is rebalanced" },
  "strategy.rebalance.result.body": {
    ru: "Новые шорты открыты на Phoenix. Обзор показывает счёт таким, какой он сейчас в сети.",
    en: "The new shorts are open on Phoenix. The overview shows the account as the chain has it now.",
  },
  "money.hedge.title": { ru: "Хедж", en: "Hedge" },
  "money.hedge.label": { ru: "Крипта JLP под хеджем", en: "JLP’s crypto hedged" },
  "money.hedge.hint": {
    ru: "Шорты на Phoenix против SOL, ETH и BTC внутри вашего JLP, по стоимости.",
    en: "The shorts on Phoenix against the SOL, ETH and BTC inside your JLP, by value.",
  },
  "money.hedge.off.note": {
    ru: "Состав JLP сдвинулся, и часть его крипты без хеджа: она двигает ваш капитал вместе с ценами.",
    en: "JLP’s mix has moved, so part of its crypto is unhedged and moves your net value with prices.",
  },
  "money.hedge.over.note": {
    ru: "Шорт {asset} на {extra} больше, чем {asset} внутри вашего JLP: этот излишек — ставка против {asset}.",
    en: "The {asset} short is {extra} larger than the {asset} inside your JLP: that extra is a bet against {asset}.",
  },
  "money.hedge.asset.short": {
    ru: "шорт {short} при {held} в JLP · {share}",
    en: "short {short} of {held} in JLP · {share}",
  },
  "money.hedge.asset.none": {
    ru: "без шорта, {held} в JLP · 0 %",
    en: "no short, {held} in JLP · 0%",
  },
  "money.hedge.asset.noMarket": {
    ru: "{held} в JLP, рынка на этом счёте нет",
    en: "{held} in JLP, no market on this account",
  },
  "header.hedge.tag": {
    ru: "Хедж {share}",
    en: "Hedge {share}",
  },
  "header.hedge.label": {
    ru: "Хедж покрывает {share} крипты в JLP: пересобрать",
    en: "The hedge covers {share} of JLP’s crypto: rebalance it",
  },
  "header.hedge.view.label": {
    ru: "Хедж покрывает {share} крипты в JLP",
    en: "The hedge covers {share} of JLP’s crypto",
  },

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
  "funds.title": { ru: "Средства", en: "Funds" },
  "funds.deposit.title": { ru: "Пополнить", en: "Add funds" },
  "funds.withdraw.title": { ru: "Вывести", en: "Withdraw" },
  "funds.asset.label": { ru: "Актив", en: "Asset" },
  "funds.amount.label": { ru: "Сумма", en: "Amount" },
  "funds.max.button": { ru: "Максимум", en: "Max" },
  "funds.available": {
    ru: "Доступно: {amount}.",
    en: "Available: {amount}.",
  },
  "funds.withdraw.kamino.shorts.note": {
    ru: "Шорты на Phoenix остаются прежними, так что выведенный JLP делает их больше крипты, которую они хеджируют. Уменьшать шорт приложение пока не умеет: вернуть баланс можно, только внеся JLP обратно или закрыв всё.",
    en: "Your Phoenix shorts stay the same size, so withdrawn JLP leaves them larger than the crypto they hedge. The app can’t reduce a short yet: the only ways back are adding the JLP again or closing everything.",
  },
  "funds.noJlp.note": {
    ru: "В кошельке нет JLP. Jupiter продаёт его за USDC или SOL; вернитесь, когда он будет в кошельке.",
    en: "Your wallet holds no JLP. Jupiter sells it for USDC or SOL; come back once it’s in the wallet.",
  },
  "funds.noJlp.link": { ru: "Купить JLP на Jupiter", en: "Get JLP on Jupiter" },
  "funds.available.wallet": {
    ru: "В кошельке: {amount}.",
    en: "In your wallet: {amount}.",
  },
  "funds.available.account": {
    ru: "На счёте: {amount}.",
    en: "In the account: {amount}.",
  },
  "funds.available.withdraw": {
    ru: "Можно вывести: {amount}.",
    en: "Available to withdraw: {amount}.",
  },
  "funds.amount.worth": { ru: "≈\u00a0{amount}", en: "≈\u00a0{amount}" },
  "funds.amount.empty.note": { ru: "Сначала введите сумму.", en: "Enter an amount first." },
  "funds.amount.fix.note": { ru: "Сначала исправьте сумму.", en: "Fix the amount first." },
  "funds.from.holds.description": { ru: "Здесь {held}.", en: "Holds {held}." },
  "funds.from.limited.description": {
    ru: "Здесь {held}, вывести можно до {max}.",
    en: "Holds {held}; up to {max} can leave.",
  },
  "funds.withdraw.limit.note": {
    ru: "Столько выпускает программа: на максимуме у автопилота не остаётся места на {venue}, поэтому перед подписью посмотрите «Что изменится».",
    en: "That is what the program lets leave: at the maximum the autopilot has no room left on {venue}, so check What changes before you sign.",
  },
  "funds.withdraw.limit.phoenix.note": {
    ru: "На максимуме уровень маржи Phoenix опустится до {min}, минимума автопилота: при следующем росте он займёт в Kamino, чтобы пополнить маржу.",
    en: "At the maximum, Phoenix margin level drops to {min}, the autopilot’s minimum: on the next rise it borrows on Kamino to top the margin up.",
  },
  "funds.withdraw.limit.kamino.note": {
    ru: "На максимуме долговая нагрузка Kamino дойдёт до {load}; выше {trigger} автопилот гасит заём из маржи Phoenix.",
    en: "At the maximum, Kamino debt load reaches {load}; above {trigger} the autopilot repays the loan from Phoenix margin.",
  },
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
  "funds.to.kamino.description": {
    ru: "JLP. Приносит доход JLP и снижает загрузку займа.",
    en: "JLP. Earns JLP’s yield and lowers the debt load.",
  },
  "funds.to.phoenix.description": {
    ru: "USDC. Поднимает уровень маржи хеджа; дохода не приносит.",
    en: "USDC. Raises the hedge’s margin level; earns nothing.",
  },
  "funds.withdraw.destination": {
    ru: "На ваш кошелёк {address}. Другого получателя у счёта нет.",
    en: "To your wallet {address}. The account can’t send anywhere else.",
  },
  "funds.withdraw.limited": {
    ru: "Вывести можно не больше {max}: иначе {venue} выйдет за настройки автопилота.",
    en: "You can withdraw at most {max}: more would take {venue} past the autopilot’s settings.",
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
  "loan.debt.label": { ru: "Долг в Kamino сейчас", en: "Kamino debt now" },
  "loan.borrow.available": {
    ru: "Занять можно до {amount}. У этого предела у автопилота почти не остаётся места: перед подписью посмотрите «Что изменится».",
    en: "You can borrow up to {amount}. Near that limit the autopilot has little room left: check What changes before you sign.",
  },
  "loan.borrow.amount.button": { ru: "Занять {amount}", en: "Borrow {amount}" },
  "loan.repay.amount.button": { ru: "Погасить {amount}", en: "Repay {amount}" },
  "loan.borrow.next.button": {
    ru: "Внести {amount} в маржу Phoenix",
    en: "Add {amount} to Phoenix margin",
  },
  "loan.borrow.where.note": {
    ru: "Занятые USDC ждут на счёте как свободные и ничего не приносят. Оттуда их можно внести в маржу Phoenix или вывести на кошелёк.",
    en: "Borrowed USDC waits in the account as free USDC and earns nothing. From there, add it to Phoenix margin or withdraw it.",
  },
  "loan.borrow.why.note": {
    ru: "Больший заём поднимает загрузку займа в Kamino и оставляет автопилоту меньше места, чтобы занять на маржу Phoenix при росте цен: поэтому запас хода сужается.",
    en: "A bigger loan raises Kamino debt load and leaves the autopilot less room to borrow for Phoenix margin when prices rise: that is why the headroom narrows.",
  },
  "loan.repay.why.note": {
    ru: "Меньший заём снижает загрузку займа в Kamino и оставляет автопилоту больше места, чтобы занять на маржу Phoenix при росте цен: поэтому запас хода шире.",
    en: "A smaller loan lowers Kamino debt load and leaves the autopilot more room to borrow for Phoenix margin when prices rise: that is why the headroom widens.",
  },
  "loan.borrow.cost.note": {
    ru: "Процент: около {yearly} в год за эту сумму по условной ставке {rate} годовых. Сайт пока не читает живые ставки: проверьте нынешнюю ставку на Kamino.",
    en: "Interest: about {yearly} a year on this amount at an example rate of {rate} a year. The site doesn’t read live rates yet: check Kamino’s current rate before you borrow.",
  },
  "loan.borrow.cost.live.note": {
    ru: "Процент: около {yearly} в год за эту сумму по нынешней ставке Kamino, {rate} годовых. Ставка меняется вместе с тем, сколько из резерва занято.",
    en: "Interest: about {yearly} a year on this amount at Kamino’s rate now, {rate} a year. The rate moves with how much of the reserve is borrowed.",
  },
  "loan.borrow.cap.note": {
    ru: "Предел — меньшее из двух: ваш потолок займа (загрузка {capLoad}) и триггер автопилота (загрузка {trigger}).",
    en: "The limit is the lower of two: your borrow cap (debt load {capLoad}) and the autopilot’s trigger (debt load {trigger}).",
  },
  "loan.borrow.limited": {
    ru: "Занять можно не больше {max}: это меньшее из потолка займа и триггера автопилота.",
    en: "You can borrow at most {max}: that is the lower of your borrow cap and the autopilot’s trigger.",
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
  "funds.deposit.amount.button": { ru: "Внести {amount}", en: "Add {amount}" },
  "funds.withdraw.amount.button": { ru: "Вывести {amount}", en: "Withdraw {amount}" },
  "funds.deposit.more.button": { ru: "Внести ещё", en: "Add more" },
  "funds.withdraw.more.button": { ru: "Вывести ещё", en: "Withdraw more" },
  "loan.more.button": { ru: "Ещё действие с займом", en: "Another loan action" },

  "history.title": { ru: "История операций", en: "History" },
  "history.loading": { ru: "Читаем транзакции счёта…", en: "Reading the account’s transactions…" },
  "history.empty": {
    ru: "У счёта пока нет операций.",
    en: "This account has no activity yet.",
  },
  "history.empty.body": {
    ru: "Здесь появятся пополнения, выводы и каждое действие автопилота — с причиной и ссылкой на транзакцию, сначала новые.",
    en: "Deposits, withdrawals and every move of the autopilot will show here, newest first, each with why and its transaction.",
  },
  "history.fromChain.note": {
    ru: "История читается прямо из сети Solana: сначала последние транзакции счёта.",
    en: "Activity is read straight from Solana: the account’s latest transactions first.",
  },
  "history.older.button": { ru: "Показать более ранние", en: "Show earlier" },
  "history.by.owner": { ru: "Владелец", en: "Owner" },
  "history.by.autopilot": { ru: "Автопилот", en: "Autopilot" },
  "history.caller": { ru: "Запустил {address}.", en: "Triggered by {address}." },
  "history.bot.note": {
    ru: "Действия автопилота запускал бот Crossfeed, если у записи не сказано иное.",
    en: "Crossfeed’s bot started the autopilot’s actions unless an entry says otherwise.",
  },
  "history.timeZone.note": {
    ru: "Время — ваше, {zone}.",
    en: "Times are in your time zone, {zone}.",
  },
  "history.example.swap.note": {
    ru: "Остальные {amount} займа ушли на покупку JLP вне счёта (этот обмен здесь не показан). Купленный JLP внесён залогом следующей транзакцией, она выше.",
    en: "The other {amount} of the loan bought JLP outside the account (that swap isn’t shown here). The JLP it bought went in as collateral in the next transaction, above.",
  },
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
    ru: "Зарегистрирован на Phoenix",
    en: "Registered on Phoenix",
  },
  "history.event.depositCollateral": {
    ru: "Внесено в залог Kamino {amount}",
    en: "Added {amount} of collateral on Kamino",
  },
  "history.event.withdrawCollateral": {
    ru: "Выведено из залога Kamino {amount}",
    en: "Withdrew {amount} of collateral from Kamino",
  },
  "history.event.borrow": { ru: "Занято в Kamino {amount}", en: "Borrowed {amount} on Kamino" },
  "history.event.repay": {
    ru: "Погашено долга в Kamino {amount}",
    en: "Repaid {amount} of Kamino debt",
  },
  "history.event.depositMargin": {
    ru: "Внесено маржи на Phoenix {amount}",
    en: "Added {amount} of margin on Phoenix",
  },
  "history.event.withdrawMargin": {
    ru: "Выведено маржи с Phoenix {amount}",
    en: "Withdrew {amount} of margin from Phoenix",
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
    ru: "Выведено на кошелёк владельца {amount}",
    en: "Sent {amount} to the owner’s wallet",
  },
  "history.event.withdrawTokens.other": {
    ru: "Токены выведены на кошелёк владельца",
    en: "Tokens withdrawn to the owner’s wallet",
  },
  "history.event.closeTokenAccount": {
    ru: "Закрыт пустой токен-аккаунт, владельцу вернулось {amount}",
    en: "An empty token account was closed; {amount} went back to the owner",
  },
  "history.event.order.shorted": {
    ru: "Открыт шорт на Phoenix: {size}",
    en: "Opened a short on Phoenix: {size}",
  },
  "history.event.order.bought": {
    ru: "Выкуплено на Phoenix: {size}",
    en: "Bought back on Phoenix: {size}",
  },
  "history.event.order.reduced": {
    ru: "Сокращена позиция на Phoenix: {side} {size}",
    en: "Reduced a Phoenix position: {side} {size}",
  },
  "history.event.order.cancelled": {
    ru: "Отменены ордера на рынке {market}",
    en: "Orders cancelled on the {market} market",
  },
  "history.side.buy": { ru: "покупка", en: "buy" },
  "history.side.sell": { ru: "продажа", en: "sell" },
  "history.event.protected.why.topUpTrading": {
    ru: "Почему: уровень маржи на Phoenix упал до {level}, ниже минимума автопилота.",
    en: "Why: Phoenix margin level had fallen to {level}, below the autopilot’s minimum.",
  },
  "history.event.protected.why.repayLending": {
    ru: "Почему: загрузка займа в Kamino выросла до {load}, выше триггера автопилота.",
    en: "Why: Kamino debt load had risen to {load}, above the autopilot’s trigger.",
  },
  "history.event.protected.why.returnExcess": {
    ru: "Почему: уровень маржи на Phoenix был {level}, выше максимума автопилота. Лишняя маржа не приносит дохода.",
    en: "Why: Phoenix margin level was {level}, above the autopilot’s maximum. Excess margin earns nothing.",
  },
  "history.event.protected.why.reduceTrading": {
    ru: "Почему: уровень маржи {level}, загрузка займа {load}, и переноса денег между площадками в пределах настроек автопилота не хватало.",
    en: "Why: margin level was {level} and debt load {load}, and moving money between the venues within the autopilot’s settings wasn’t enough.",
  },
  "history.event.protected.why.reduceLending": {
    ru: "Почему: загрузка займа выросла до {load}, а маржи на Phoenix не хватало, чтобы погасить долг.",
    en: "Why: debt load had risen to {load}, and Phoenix margin wasn’t enough to repay the debt.",
  },
  "history.filter.label": { ru: "Показать", en: "Show" },
  "history.filter.all": { ru: "Все", en: "All" },
  "history.filter.autopilot": { ru: "Автопилот", en: "Autopilot" },
  "history.filter.owner": { ru: "Владелец", en: "Owner" },
  "history.filter.empty": {
    ru: "На загруженных днях таких операций нет.",
    en: "None of the loaded days has such activity.",
  },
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
  "closeAll.result.label": {
    ru: "Останется у вас, после комиссий и проскальзывания на ≈\u00a0{costs}",
    en: "You end up with, after ≈\u00a0{costs} of fees and slippage",
  },
  "closeAll.result.value": { ru: "≈ {amount}", en: "≈ {amount}" },
  "closeAll.back.label": { ru: "Вернётся на кошелёк", en: "Comes back to your wallet" },
  "closeAll.back.jlp": { ru: "{jlp} · {value}", en: "{jlp} · {value}" },
  "closeAll.back.both": { ru: "{jlp} и {usdc} · {value}", en: "{jlp} and {usdc} · {value}" },
  "closeAll.send.label": { ru: "Отправите с кошелька", en: "You send from your wallet" },
  "closeAll.send.value": { ru: "−{amount}", en: "−{amount}" },
  "closeAll.start.short": {
    ru: "Добавьте на кошелёк {missing}, чтобы начать. Без них закрытие остановится после закрытия хеджа, а заём останется открытым.",
    en: "Add {missing} to your wallet to start. Without it, closing would stop after the hedge is closed, with the loan still open.",
  },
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
    ru: "Если остановиться, закрытие продолжится позже с того шага, где вы остановились. Технические подробности — на английском.",
    en: "If you stop, closing continues later from the step you reached.",
  },
  "closeAll.gap.note": {
    ru: "Между закрытием позиций на Phoenix и погашением займа у счёта нет хеджа, а заём открыт. Подписывайте шаги один за другим: сейчас Kamino в одиночку выдерживает падение крипты до {move}, а дальше может ликвидировать заём.",
    en: "Between closing the Phoenix positions and repaying the loan the account has no hedge, and its loan is open. Sign the steps one after another: Kamino alone holds until crypto falls {move}; past that it can liquidate the loan.",
  },
  "closeAll.gap.far.note": {
    ru: "Между закрытием позиций на Phoenix и погашением займа у счёта нет хеджа, а заём открыт. Заём небольшой: Kamino в одиночку выдерживает любое падение до {move}. И всё же подписывайте шаги один за другим.",
    en: "Between closing the Phoenix positions and repaying the loan the account has no hedge, and its loan is open. The loan is small: Kamino alone holds through any fall up to {move}. Still, sign the steps one after another.",
  },
  "closeAll.run.waiting": {
    ru: "Ждём вас: подпишите шаг {number}.",
    en: "Waiting for you: sign step {number}.",
  },
  "closeAll.run.signing": {
    ru: "Подтвердите шаг {number} в кошельке.",
    en: "Confirm step {number} in your wallet.",
  },
  "closeAll.run.wrongWallet": {
    ru: "Кошелёк сейчас не тот: шаг {number} подписывает владелец счёта, {owner}. Переключитесь в кошельке на него и подпишите снова.",
    en: "The wallet connected now isn’t the owner: step {number} is signed by {owner}. Switch back to it in your wallet and sign again.",
  },
  "closeAll.run.refused": {
    ru: "Подпись отменена. Ничего не изменилось: шаг {number} всё ещё ждёт.",
    en: "Signature cancelled. Nothing changed: step {number} is still waiting.",
  },
  "closeAll.run.ask.unlisted": {
    ru: "Следующая транзакция готова. Подписать её?",
    en: "The next transaction is ready. Sign it?",
  },
  "closeAll.run.signing.unlisted": {
    ru: "Подтвердите следующую транзакцию в кошельке.",
    en: "Confirm the next transaction in your wallet.",
  },
  "closeAll.run.working": { ru: "Идёт закрытие", en: "Closing in progress" },
  "closeAll.run.yes.button": { ru: "Да, продолжить", en: "Yes, continue" },
  "closeAll.run.no.button": { ru: "Остановиться здесь", en: "Stop here" },
  "closeAll.run.no.unhedged.button": {
    ru: "Остановиться без хеджа",
    en: "Stop here, unhedged",
  },
  "closeAll.progress.done": { ru: "Готово", en: "Done" },
  "closeAll.progress.now": { ru: "Сейчас", en: "Now" },
  "closeAll.progress.next": { ru: "Дальше", en: "Up next" },
  "closeAll.run.details.label": { ru: "Технические подробности", en: "Technical details" },
  "closeAll.run.autopilot.body": {
    ru: "Сначала доводится до конца вывод, который автопилот уже начал на Phoenix.",
    en: "First, the withdrawal the autopilot already started on Phoenix is finished.",
  },
  "closeAll.run.stoppedAt.body": {
    ru: "Закрытие остановлено перед шагом {number}: «{step}». Сделанное остаётся сделанным; продолжайте, когда будете готовы.",
    en: "Closing stopped before step {number}, “{step}”. What’s done stays done; continue when you’re ready.",
  },
  "closeAll.run.unhedged.body": {
    ru: "Позиции на Phoenix уже закрыты, поэтому счёт больше не захеджирован, а заём и залог всё ещё в Kamino.",
    en: "Your Phoenix positions are closed, so the account is no longer hedged; the loan and the collateral are still on Kamino.",
  },
  "closeAll.jlp.note": {
    ru: "Вернётся JLP, а не доллары: на кошельке он без хеджа и движется вместе с ценами крипты.",
    en: "You get JLP back, not dollars: in your wallet it has no hedge and moves with crypto prices.",
  },
  "closeAll.run.failedAt.body": {
    ru: "Остановилось на шаге {number}: «{step}». Ниже — ответ инструмента закрытия.",
    en: "It stopped at step {number}, “{step}”. The closing tool’s answer is below.",
  },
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
  "closeAll.steps.title": {
    ru: "{count, plural, one {# шаг, одна подпись} few {# шага, по подписи на каждый} many {# шагов, по подписи на каждый} other {# шага, по подписи на каждый}}",
    en: "{count, plural, one {# step, one signature} other {# steps, one signature each}}",
  },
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
  "closeAll.step.sweep.tool.detail": {
    ru: "Всё, что осталось на счёте: токены, рента его токен-аккаунтов и SOL сверх ренты",
    en: "Whatever the account still holds: tokens, its token accounts’ rent and SOL above rent",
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
  "closeAll.send.body": {
    ru: "На шаге «Погасить долг в Kamino» вы отправите {amount} со своего кошелька: заём купил часть JLP, и того, что вернётся с Phoenix, на него не хватит. Зато весь JLP вернётся вам.",
    en: "At the step “Repay Kamino debt” you send {amount} from your wallet: the loan bought part of the JLP, and what comes back from Phoenix doesn’t cover it. All the JLP then returns to you.",
  },
  "closeAll.wallet.enough.body": {
    ru: "На вашем кошельке {amount}: хватает.",
    en: "Your wallet holds {amount}: enough.",
  },
  "closeAll.rounds.title": {
    ru: "Закрыть без USDC в кошельке",
    en: "Close without USDC in your wallet",
  },
  "closeAll.rounds.withdraw": {
    ru: "Выведите часть залога JLP: экран вывода показывает, сколько Kamino сейчас отпускает.",
    en: "Withdraw part of your JLP collateral: the withdraw screen shows how much Kamino lets go now.",
  },
  "closeAll.rounds.swap": {
    ru: "Обменяйте этот JLP на USDC в кошельке: на Jupiter или любой бирже.",
    en: "Swap that JLP to USDC in your wallet, on Jupiter or any exchange.",
  },
  "closeAll.rounds.repay": {
    ru: "Погасите столько же займа из кошелька.",
    en: "Repay that much of the loan from your wallet.",
  },
  "closeAll.rounds.repeat": {
    ru: "Повторяйте: каждое погашение отпускает больше JLP. Когда заём погашен, закрытие не попросит USDC из кошелька.",
    en: "Repeat: each repayment lets more JLP go. Once the loan is repaid, closing asks for no USDC from your wallet.",
  },
  "closeAll.rounds.order.note": {
    ru: "Делайте это до «Начать закрытие»: пока шорты открыты, на падении автопилот переносит их прибыль в Kamino. Каждый круг оставляет шорты чуть больше крипты в вашем JLP. Продать залог при закрытии сам Crossfeed пока не умеет.",
    en: "Do these rounds before Start closing: while the shorts are open, the autopilot moves their gains to Kamino on a fall. Each round leaves the shorts a little larger than your JLP’s crypto. Crossfeed can’t sell the collateral for you when closing yet.",
  },
  "closeAll.wallet.fromAccount.link": { ru: "Вывести залог", en: "Withdraw collateral" },
  "closeAll.wallet.repay.link": {
    ru: "Погасить заём",
    en: "Repay the loan",
  },
  "closeAll.wallet.short.body": {
    ru: "На вашем кошельке {amount}, не хватает {missing}. Пополните кошелёк до начала: без этого закрытие не погасит заём.",
    en: "Your wallet holds {amount}, {missing} short. Add USDC to it before you start: closing can’t repay the loan without it.",
  },
  "closeAll.step.closePositions.detail": {
    ru: "{count, plural, one {# шорт размером {notional}: закрытие вернёт только его прибыль или убыток} few {# шорта общим размером {notional}: закрытие вернёт только их прибыль или убыток} many {# шортов общим размером {notional}: закрытие вернёт только их прибыль или убыток} other {# шорта общим размером {notional}: закрытие вернёт только их прибыль или убыток}}",
    en: "{count, plural, one {# short, {notional} in size: closing it returns only its profit or loss} other {# shorts, {notional} in size: closing them returns only their profit or loss}}",
  },
  "closeAll.step.repayDebt.detail": { ru: "{amount}: {parts}", en: "{amount}: {parts}" },
  "closeAll.part.margin": { ru: "{amount} из маржи Phoenix", en: "{amount} from Phoenix margin" },
  "closeAll.part.free": { ru: "{amount} свободных USDC", en: "{amount} of free USDC" },
  "closeAll.part.wallet": { ru: "{amount} с вашего кошелька", en: "{amount} from your wallet" },
  "closeAll.step.withdrawMargin.detail": {
    ru: "{amount}: маржа после закрытия шортов, с их прибылью или убытком и затратами",
    en: "{amount}: the margin once the shorts close, with their profit or loss and costs",
  },
  "closeAll.done.title": { ru: "Всё закрыто", en: "Everything is closed" },
  "closeAll.done.body": {
    ru: "На ваш кошелёк вернулось {amount}. Пустой счёт остаётся вместе со своей рентой Solana: закрыть сам счёт пока нельзя.",
    en: "{amount} has returned to your wallet. The empty account stays, with its Solana rent: closing the account itself isn’t possible yet.",
  },
} satisfies Messages;
