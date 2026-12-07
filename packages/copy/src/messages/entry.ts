import type { Messages } from "./message.js";

/** The way in: the home page, the wallet check, connecting a wallet, creating an account. */
export const entry = {
  "home.problem": {
    ru: "Позицию с хеджем всё равно ликвидируют.",
    en: "Hedged positions still get liquidated.",
  },
  "home.answer": {
    ru: "Crossfeed вовремя переносит деньги.",
    en: "Crossfeed moves the money in time.",
  },
  "home.lead": {
    ru: "Залог лежит на Kamino, хедж на Phoenix: движение цены даёт одной стороне то, что отнимает у другой, но каждый протокол видит только свою половину. Автопилот Crossfeed, записанный в программе Solana, переносит USDC между ними одной транзакцией, чтобы ни одна площадка не ликвидировала вас, пока здоров весь портфель.",
    en: "Collateral on Kamino, hedge on Phoenix: a price move gives one side what it takes from the other, but each protocol sees only its half. Crossfeed’s on-chain autopilot moves USDC between them in one transaction, so neither liquidates you while the whole portfolio is healthy.",
  },
  "home.facts.caption": {
    ru: "Портфель из примера без Crossfeed и с ним",
    en: "The example portfolio without Crossfeed and with it",
  },
  "home.facts.rise.label": { ru: "Выдерживает рост на", en: "Withstands a rise of" },
  "home.facts.fall.label": { ru: "Выдерживает падение на", en: "Withstands a fall of" },
  "home.facts.left.label": {
    ru: "{capital} после скачка на 25\u00a0% и возврата",
    en: "{capital} after a 25% spike and back",
  },
  "home.facts.note": {
    ru: "Пример: стратегия «{strategy}» с плечом 2× на {capital}.",
    en: "An example: the “{strategy}” strategy at 2× on {capital}.",
  },
  "home.claim.noPool.title": { ru: "Свой счёт у каждого", en: "Your own account" },
  "home.claim.noPool.body": {
    ru: "У каждого свой счёт. Вывести деньги можно только на кошелёк владельца.",
    en: "Everyone has their own account. Money can only be withdrawn to the owner’s wallet.",
  },
  "home.trust.title": { ru: "Хранение, комиссии и код", en: "Custody, fees and code" },
  "home.trust.fee.title": { ru: "Без своей комиссии", en: "No fee of its own" },
  "home.trust.fee.body": {
    ru: "Программа Crossfeed ничего не берёт. Вы платите комиссию сети Solana и то, что берут Kamino и Phoenix.",
    en: "The Crossfeed program charges nothing. You pay Solana’s network fee and what Kamino and Phoenix charge.",
  },
  "home.trust.code.title": { ru: "Открытый код", en: "Open code" },
  "home.trust.code.body": {
    ru: "Программа, её тесты и этот сайт лежат в одном открытом репозитории. Внешнего аудита ещё не было.",
    en: "The program, its tests and this site are in one public repository. There has been no outside audit yet.",
  },
  "home.trust.live.title": {
    ru: "В основной сети Solana",
    en: "Live on Solana mainnet",
  },
  "home.trust.live.body": {
    ru: "Программа работает в основной сети Solana. Перед подписью сверяйте её адрес с тем, что показывает кошелёк.",
    en: "The program runs on Solana’s mainnet. Compare its address with what your wallet shows before you sign.",
  },
  "home.step.deposit.title": { ru: "Внесите JLP", en: "Bring your JLP" },
  "home.step.deposit.body": {
    ru: "Один счёт кладёт его в залог на Kamino и открывает на Phoenix шорты на SOL, ETH и BTC, которые в нём лежат. Маржу для шортов он занимает под этот залог.",
    en: "One account puts it on Kamino as collateral and shorts the SOL, ETH and BTC inside it on Phoenix. The margin for the shorts is borrowed against that collateral.",
  },
  "home.step.autopilot.title": {
    ru: "Автопилот следит за обеими площадками",
    en: "The autopilot watches both sides",
  },
  "home.step.autopilot.body": {
    ru: "Когда Kamino или Phoenix не хватает денег, а у другой площадки есть запас, он переносит USDC между ними одной транзакцией. Правило записано в программе: запустить его может любой бот, а вывести деньги не может ни один.",
    en: "When Kamino or Phoenix runs short and the other has room, it moves USDC between them in one transaction. The rule is in the program: any bot can trigger it, and none can take money out.",
  },
  "home.step.exit.title": { ru: "Выход одной кнопкой", en: "Leave with one button" },
  "home.step.exit.body": {
    ru: "«Закрыть всё» возвращает деньги на ваш кошелёк и работает даже без нашего сайта.",
    en: "“Close everything” returns the money to your wallet, and works even without our website.",
  },
  "home.check.title": {
    ru: "Уже есть позиции на Kamino или Phoenix?",
    en: "Already on Kamino or Phoenix?",
  },
  "home.crashTest.button": { ru: "Посмотреть crash test", en: "Watch the crash test" },
  "home.eyebrow": {
    ru: "Защита хеджа от ликвидации · Kamino + Phoenix",
    en: "Liquidation protection for hedged positions · Kamino + Phoenix",
  },
  "home.example.caption": {
    ru: "Пример: стратегия «{strategy}» на {capital}. Тот же портфель с Crossfeed и без него.",
    en: "An example: the “{strategy}” strategy on {capital}. The same portfolio with Crossfeed and without it.",
  },
  "home.how.title": { ru: "Как этим пользоваться", en: "How you use it" },
  "home.example.title": {
    ru: "Насколько может сдвинуться цена",
    en: "How far crypto can move",
  },
  "home.flow.title": { ru: "Как Crossfeed переносит деньги", en: "How Crossfeed moves money" },
  "home.flow.lead": {
    ru: "Залог и заём лежат на Kamino, хедж на Phoenix. Цена сдвигает их в разные стороны: одной стороне не хватает денег как раз тогда, когда у другой появляется запас.",
    en: "The collateral and the loan sit on Kamino, the hedge on Phoenix. A price move pushes them opposite ways: one side runs short just as the other gains room.",
  },
  "home.flow.move.label": { ru: "Цена крипты", en: "Crypto’s price" },
  "home.flow.pause.button": { ru: "Пауза", en: "Pause" },
  "home.flow.play.button": { ru: "Пуск", en: "Play" },
  "home.flow.move.fall": { ru: "Падает", en: "Falls" },
  "home.flow.move.rise": { ru: "Растёт", en: "Rises" },
  "home.flow.short.label": { ru: "Не хватает", en: "Runs short" },
  "home.flow.spare.label": { ru: "Есть запас", en: "Has room" },
  "home.flow.kamino.role": { ru: "Залог и заём", en: "Collateral and loan" },
  "home.flow.phoenix.role": { ru: "Хедж", en: "Hedge" },
  "home.flow.fall.kamino": {
    ru: "Залог дешевеет, заём становится тяжелее.",
    en: "The collateral loses value, so the loan weighs more.",
  },
  "home.flow.fall.phoenix": {
    ru: "Хедж зарабатывает: маржи больше, чем нужно.",
    en: "The hedge gains: more margin than it needs.",
  },
  "home.flow.fall.action": {
    ru: "Crossfeed забирает лишнюю маржу с Phoenix и гасит ей часть займа на Kamino.",
    en: "Crossfeed takes the spare margin from Phoenix and repays part of the loan on Kamino.",
  },
  "home.flow.rise.kamino": {
    ru: "Залог дорожает: под него можно занять ещё.",
    en: "The collateral gains value: there is room to borrow.",
  },
  "home.flow.rise.phoenix": {
    ru: "Хедж теряет: маржи не хватает.",
    en: "The hedge loses: its margin runs short.",
  },
  "home.flow.rise.action": {
    ru: "Crossfeed занимает под залог на Kamino и добавляет маржу на Phoenix.",
    en: "Crossfeed borrows against the collateral on Kamino and adds margin on Phoenix.",
  },
  "home.flow.flat.action": {
    ru: "У обеих площадок есть запас. Переносить нечего.",
    en: "Both venues have room. Nothing needs to move.",
  },
  "home.flow.note": {
    ru: "Это схема, а не расчёт. Настоящие числа счёта показывает его обзор.",
    en: "A sketch, not a calculation. An account’s overview shows its real numbers.",
  },
  "home.crashTest.body": {
    ru: "Два одинаковых счёта на одной истории цен, с автопилотом и без него. Каждую минуту решает правило самой программы — тот же код на Rust, собранный в WebAssembly.",
    en: "Two identical accounts on one price path, with the autopilot and without it. Each minute the program’s own decision rule, the same Rust code compiled to WebAssembly, decides what to move.",
  },
  "home.proof.liquidated": {
    ru: "Хедж ликвидирован через {period}",
    en: "Hedge liquidated after {period}",
  },
  "home.proof.kept": { ru: "Ликвидаций нет", en: "No liquidations" },
  "home.proof.left": { ru: "Осталось {left} из {start}", en: "{left} left of {start}" },
  "home.proof.moves": {
    ru: "{count, plural, one {# перенос} few {# переноса} many {# переносов} other {# переноса}} автопилота",
    en: "{count, plural, one {# autopilot move} other {# autopilot moves}}",
  },
  "footer.about.body": {
    ru: "Один счёт на Kamino и Phoenix и автопилот в программе Solana: он переносит USDC туда, где их не хватает.",
    en: "One account across Kamino and Phoenix, with an on-chain autopilot that moves USDC to the side that runs short.",
  },
  "footer.product.label": { ru: "Продукт", en: "Product" },
  "footer.resources.label": { ru: "Материалы", en: "Resources" },
  "footer.network.label": { ru: "Сеть", en: "Network" },
  "footer.network.mainnet": { ru: "Основная сеть Solana", en: "Solana mainnet" },
  "footer.program.label": { ru: "Программа", en: "Program" },
  "footer.code": { ru: "Код на GitHub", en: "Code on GitHub" },
  "footer.report": { ru: "Сообщить о проблеме", en: "Report a problem" },

  "crashTest.title": { ru: "Crash test", en: "Crash test" },
  "crashTest.lead": {
    ru: "Одинаковые позиции, одна история цен: разница только в автопилоте. Это расчёт по модели, а не запись сделок.",
    en: "Same positions, same prices: the only difference is the autopilot. A model’s calculation, not a record of trades.",
  },
  "crashTest.assumptions.note": {
    ru: "Оба счёта — это пример счёта: 20\u00a0000\u00a0$ своих денег с плечом 2×, с хеджем на Phoenix и настройками примера. Сегодня стратегия открывается только с плечом 1×.",
    en: "Both accounts are the example account: $20,000 of the owner’s money at 2×, hedged on Phoenix, with the example’s settings. Today the strategy opens only at 1×.",
  },
  "crashTest.loading": { ru: "Считаем сценарий…", en: "Running the scenario…" },
  "crashTest.scenario.rally": {
    ru: "Смоделированный рост на 25\u00a0% и возврат обратно",
    en: "A simulated 25% rise, and all the way back",
  },
  "crashTest.choice.rally": {
    ru: "Смоделировано: рост на 25\u00a0% и возврат",
    en: "Simulated: a 25% rise and back",
  },
  "crashTest.time.label": { ru: "Момент сценария", en: "Moment of the scenario" },
  "crashTest.moment.title": { ru: "Момент: {moment}", en: "At {moment}" },
  "crashTest.start.title": { ru: "В начале", en: "At the start" },
  "crashTest.play.button": { ru: "Проиграть", en: "Play" },
  "crashTest.pause.button": { ru: "Пауза", en: "Pause" },
  "crashTest.elapsed": { ru: "{period} от начала", en: "{period} in" },
  "crashTest.prices": {
    ru: "С начала сценария: SOL {sol}, ETH {eth}, BTC {btc}.",
    en: "Since the start: SOL {sol}, ETH {eth}, BTC {btc}.",
  },
  "crashTest.axis.sol": { ru: "SOL {price}", en: "SOL {price}" },
  "crashTest.chart.label": { ru: "Цена SOL за сценарий", en: "SOL’s price over the scenario" },
  "crashTest.legend.price": { ru: "Цена SOL", en: "SOL’s price" },
  "crashTest.legend.acted": { ru: "Автопилот действовал", en: "The autopilot acted" },
  "crashTest.legend.liquidation": { ru: "Ликвидация", en: "Liquidation" },
  "crashTest.legend.alert": {
    ru: "Автопилот позвал владельца",
    en: "The autopilot alerted the owner",
  },
  "crashTest.legend.rows": {
    ru: "Отметки сверху: счёт без автопилота. Снизу: счёт с Crossfeed.",
    en: "Marks along the top: the account with no autopilot. Along the bottom: the account with Crossfeed.",
  },
  "crashTest.axis.start": { ru: "Начало", en: "Start" },
  "crashTest.account.plain": { ru: "С хеджем, без Crossfeed", en: "Hedged, without Crossfeed" },
  "crashTest.account.guarded": { ru: "С хеджем и Crossfeed", en: "Hedged, with Crossfeed" },
  "crashTest.table.caption": { ru: "Оба счёта в этот момент", en: "Both accounts at this moment" },
  "crashTest.pair.plain": { ru: "Без Crossfeed", en: "Without Crossfeed" },
  "crashTest.pair.guarded": { ru: "С Crossfeed", en: "With Crossfeed" },
  "crashTest.plain.title": { ru: "С хеджем, без Crossfeed", en: "Hedged, without Crossfeed" },
  "crashTest.guarded.title": { ru: "С хеджем и Crossfeed", en: "Hedged, with Crossfeed" },
  "crashTest.row.hedge": { ru: "Хедж", en: "Hedge" },
  "crashTest.hedge.share": { ru: "{share} крипты в JLP", en: "{share} of JLP’s crypto" },
  "crashTest.hedge.none": { ru: "хеджа нет", en: "no hedge" },
  "crashTest.unhedged.body": {
    ru: "После ликвидации он остался без хеджа: вернись цены к началу, у него было бы {back}. Сейчас у него {now} лишь потому, что цены выше начальных.",
    en: "Liquidation left it without a hedge: at the starting prices it would have {back}. It has {now} only because prices are above the start.",
  },
  "crashTest.unhedged.lost.body": {
    ru: "После ликвидации он остался без хеджа и упал вместе с криптой: от {start} осталось {now}.",
    en: "Liquidation left it without a hedge, so it fell with crypto: {now} is left of {start}.",
  },
  "crashTest.row.back": { ru: "Если цены вернутся к началу", en: "If prices return to the start" },
  "crashTest.row.liquidations": { ru: "Ликвидации", en: "Liquidations" },
  "crashTest.row.closest": { ru: "Ближе всего к ликвидации", en: "Closest to liquidation" },
  "crashTest.closest.kamino": {
    ru: "Нагрузка долга Kamino {level}",
    en: "Kamino debt load {level}",
  },
  "crashTest.closest.phoenix": {
    ru: "Уровень маржи Phoenix {level}",
    en: "Phoenix margin level {level}",
  },
  "crashTest.netValue.unhedged": { ru: "{value}, без хеджа", en: "{value}, unhedged" },
  "crashTest.verdict.title": { ru: "Итог к этому моменту", en: "Where things stand" },
  "crashTest.verdict.liquidated.body": {
    ru: "{venue} ликвидировал хедж {moment}: штраф {cost}, а дальше счёт двигался вместе с криптой.",
    en: "{venue} liquidated its hedge {moment}: a {cost} penalty, and from then on it moved with crypto.",
  },
  "crashTest.closest.liquidated": {
    ru: "ликвидирован {moment}",
    en: "liquidated {moment}",
  },
  "crashTest.verdict.same.note": {
    ru: "В этот день хватило одного хеджа, и оба счёта уцелели. Разница с автопилотом видна на движении сильнее: посмотрите смоделированный рост.",
    en: "On this day the hedge alone was enough, and both accounts came through. The autopilot’s difference shows on a bigger move: see the simulated rise.",
  },
  "crashTest.verdict.safe.body": {
    ru: "Без ликвидаций. Ближе всего: {closest}; ликвидация на обеих площадках — при 100 %.",
    en: "No liquidation. At their closest: {closest}; each venue liquidates at 100%.",
  },
  "crashTest.verdict.guarded.body": {
    ru: "Без ликвидаций. Автопилот {count, plural, =0 {пока не действовал} one {действовал # раз} few {действовал # раза} many {действовал # раз} other {действовал # раза}}.",
    en: "No liquidation. The autopilot {count, plural, =0 {hasn’t had to act} one {acted once} other {acted # times}}.",
  },
  "crashTest.next.title": {
    ru: "А как поведёт себя ваша позиция?",
    en: "How would your position do?",
  },
  "crashTest.next.body": {
    ru: "Проверка кошелька показывает, когда вашу позицию на Kamino и Phoenix ликвидируют сегодня и что изменится с Crossfeed. Подключать кошелёк не нужно: хватит адреса.",
    en: "The wallet check shows when your Kamino and Phoenix position would be liquidated today, and what Crossfeed would change. No wallet connection: the address is enough.",
  },
  "crashTest.next.check.button": {
    ru: "Проверить кошелёк",
    en: "Check your wallet",
  },
  "crashTest.next.example.button": {
    ru: "Посмотреть пример счёта",
    en: "See an example account",
  },
  "crashTest.at": { ru: "в {moment}", en: "at {moment}" },
  "crashTest.liquidations.none": { ru: "не было", en: "none" },
  "crashTest.liquidations.count": {
    ru: "{count, plural, one {# ликвидация} few {# ликвидации} many {# ликвидаций} other {# ликвидации}}",
    en: "{count, plural, one {# liquidation} other {# liquidations}}",
  },
  "crashTest.events.title": {
    ru: "Что произошло к этому моменту",
    en: "What has happened by this moment",
  },
  "crashTest.events.empty": { ru: "Пока ничего.", en: "Nothing yet." },
  "crashTest.event.phoenixLiquidation": {
    ru: "Phoenix ликвидировал хедж: закрыл позиции на {notional}, это стоило {cost}.",
    en: "Phoenix liquidated the hedge: it closed {notional} of positions, which cost {cost}.",
  },
  "crashTest.event.kaminoLiquidation": {
    ru: "Kamino ликвидировал заём: забрал залог на {seized} за {repaid} долга.",
    en: "Kamino liquidated the loan: it took {seized} of collateral for {repaid} of debt.",
  },
  "crashTest.event.alert": {
    ru: "Автопилот не смог помочь сам и позвал владельца.",
    en: "The autopilot couldn’t help on its own and alerted the owner.",
  },

  "wallet.connect.button": { ru: "Подключить кошелёк", en: "Connect wallet" },
  "wallet.disconnect.button": { ru: "Отключить кошелёк", en: "Disconnect wallet" },
  "wallet.connect.title": { ru: "Подключите кошелёк", en: "Connect a wallet" },
  "wallet.connect.body": {
    ru: "Crossfeed не хранит ваши ключи. Кошелёк только подписывает транзакции, которые вы видите.",
    en: "Crossfeed never holds your keys. Your wallet only signs transactions you can see.",
  },
  "wallet.install.button": { ru: "Установить {wallet}", en: "Install {wallet}" },
  "wallet.notInstalled.body": {
    ru: "{wallet} не установлен в этом браузере. Установите его или выберите другой кошелёк.",
    en: "{wallet} isn’t installed in this browser. Install it or choose another wallet.",
  },
  "wallet.rejected.body": {
    ru: "Подключение отменено. Ничего не изменилось.",
    en: "Connection cancelled. Nothing changed.",
  },
  "wallet.none.body": {
    ru: "В этом браузере не нашли кошелёк Solana. Установите кошелёк и обновите страницу.",
    en: "No Solana wallet was found in this browser. Install one and reload the page.",
  },
  "wallet.connected.label": { ru: "Подключённый кошелёк", en: "Connected wallet" },
  "wallet.menu.label": { ru: "Кошелёк {address}", en: "Wallet {address}" },
  "wallet.copy.button": { ru: "Скопировать адрес", en: "Copy address" },
  "wallet.disconnect.short.button": { ru: "Отключить", en: "Disconnect" },
  "wallet.disconnected": { ru: "Кошелёк отключён.", en: "Wallet disconnected." },
  "wallet.switch.button": { ru: "Сменить кошелёк", en: "Switch wallet" },
  "wallet.finding": { ru: "Ищем ваш счёт…", en: "Looking for your account…" },
  "wallet.phone.body": {
    ru: "На телефоне откройте Crossfeed во встроенном браузере приложения кошелька.",
    en: "On a phone, open Crossfeed in your wallet app’s own browser.",
  },
  "wallet.openIn.button": { ru: "Открыть в {wallet}", en: "Open in {wallet}" },
  "wallet.view.title": {
    ru: "Посмотреть без подключения",
    en: "Look without connecting",
  },
  "wallet.view.body": {
    ru: "Вставьте адрес счёта Crossfeed, чтобы посмотреть его, или адрес любого кошелька — для проверки кошелька.",
    en: "Paste a Crossfeed account address to see it read-only, or any wallet address to run the wallet check.",
  },
  "wallet.view.check.link": {
    ru: "Проверка кошелька",
    en: "Wallet check",
  },
  "wallet.view.label": { ru: "Адрес счёта или кошелька", en: "Account or wallet address" },
  "wallet.view.button": { ru: "Открыть", en: "Open" },
  "wallet.view.invalid": {
    ru: "Это не похоже на адрес Solana. Проверьте, что скопировали его целиком.",
    en: "This doesn’t look like a Solana address. Check that you copied all of it.",
  },
  "wallet.view.empty": {
    ru: "Сначала вставьте адрес.",
    en: "Paste an address first.",
  },
  "notFound.title": { ru: "Страница не найдена", en: "Page not found" },
  "notFound.body": {
    ru: "По этой ссылке ничего нет. Проверьте её или начните с одной из страниц ниже.",
    en: "There’s nothing at this link. Check it, or start from one of the pages below.",
  },
  "notFound.address.title": { ru: "Это не адрес Solana", en: "This isn’t a Solana address" },
  "notFound.address.body": {
    ru: "В ссылке «{name}» там, где должен быть адрес. Проверьте ссылку.",
    en: "The link has “{name}” where an address should be. Check the link.",
  },
  "wallet.security.note": {
    ru: "Crossfeed никогда не попросит seed-фразу или приватный ключ.",
    en: "Crossfeed will never ask for your seed phrase or private key.",
  },

  "region.blocked.title": {
    ru: "Phoenix недоступен в вашем регионе",
    en: "Phoenix isn’t available in your region",
  },
  "region.blocked.body": {
    ru: "По правилам Phoenix торговля в вашем регионе закрыта, поэтому создать счёт нельзя. Проверка кошелька и crash test работают.",
    en: "Phoenix’s rules close trading in your region, so you can’t create an account. The wallet check and the crash test still work.",
  },
  "region.rules.button": { ru: "Правила Phoenix", en: "Phoenix’s rules" },

  "check.title": { ru: "Проверьте свой кошелёк", en: "Check your wallet" },
  "check.body": {
    ru: "Узнайте, при каком движении цены Kamino и Phoenix ликвидируют ваши позиции и что изменит Crossfeed. Подключать кошелёк не нужно.",
    en: "See at what price move Kamino and Phoenix would liquidate your positions, and what Crossfeed would change. No need to connect a wallet.",
  },
  "check.address.label": { ru: "Адрес кошелька", en: "Wallet address" },
  "check.address.hint": {
    ru: "Адрес Solana: от 32 до 44 символов.",
    en: "A Solana address: 32 to 44 characters.",
  },
  "check.address.invalid": {
    ru: "Это не похоже на адрес Solana. Проверьте, что скопировали его целиком.",
    en: "This doesn’t look like a Solana address. Check that you copied all of it.",
  },
  "check.submit.button": { ru: "Проверить", en: "Check" },
  "walletCheck.lead": {
    ru: "Узнайте, при каком движении цены Kamino и Phoenix ликвидируют позиции кошелька и что изменит Crossfeed. Подключать кошелёк не нужно: достаточно адреса.",
    en: "See at what price move Kamino and Phoenix would liquidate a wallet’s positions, and what Crossfeed would change. No need to connect a wallet: its address is enough.",
  },
  "walletCheck.address.label": { ru: "Адрес кошелька", en: "Wallet address" },
  "walletCheck.address.invalid": {
    ru: "Это не похоже на адрес Solana. Проверьте, что скопировали его целиком.",
    en: "This doesn’t look like a Solana address. Check that you copied all of it.",
  },
  "walletCheck.address.empty": {
    ru: "Сначала вставьте адрес кошелька.",
    en: "Paste a wallet address first.",
  },
  "walletCheck.submit.button": { ru: "Проверить", en: "Check" },
  "walletCheck.example.link": { ru: "Проверить пример кошелька", en: "Check an example wallet" },
  "check.demo.button": { ru: "Проверить пример кошелька", en: "Check an example wallet" },
  "check.demo.note": {
    ru: "Это пример, а не чей-то кошелёк: JLP на {jlp} в Kamino, а крипта в нём закрыта шортами на Phoenix вручную. Цены условные.",
    en: "This is an example, not anyone’s wallet: {jlp} of JLP on Kamino, the crypto inside it shorted on Phoenix by hand. The prices are illustrative.",
  },
  "check.loading": {
    ru: "Читаем позиции в Kamino и Phoenix…",
    en: "Reading positions on Kamino and Phoenix…",
  },
  "check.empty.title": { ru: "Позиций не нашли", en: "No positions found" },
  "check.empty.body": {
    ru: "У этого кошелька нет залога JLP или займа в Kamino и нет позиций на Phoenix. Crossfeed открывает Hedged JLP из JLP на вашем кошельке.",
    en: "This wallet has no JLP collateral or loan on Kamino and no Phoenix positions. Crossfeed opens Hedged JLP from JLP in your wallet.",
  },
  "check.error.title": { ru: "Не удалось связаться с Solana", en: "Couldn’t reach Solana" },
  "check.error.body": {
    ru: "Сеть не ответила. Ваши средства это не затрагивает. Попробуйте ещё раз.",
    en: "The network didn’t answer. This doesn’t affect your funds. Try again.",
  },
  "check.kamino.ltv.label": { ru: "Заём к залогу (LTV)", en: "Loan-to-value" },
  "check.kamino.load.note": {
    ru: "Загрузка займа: насколько заём близок к ликвидации, которая начинается на 100\u00a0%. Автопилот Crossfeed действует выше {trigger}.",
    en: "Debt load: how close the loan is to liquidation, which starts at 100%. Crossfeed’s autopilot acts above {trigger}.",
  },
  "check.verdict.label": { ru: "Коротко", en: "In short" },
  "check.verdict.fall": {
    ru: "Ликвидация, если крипта упадёт на {move}",
    en: "Liquidation if crypto falls {move}",
  },
  "check.verdict.rise": {
    ru: "Ликвидация, если крипта вырастет на {move}",
    en: "Liquidation if crypto rises {move}",
  },
  "check.verdict.none": {
    ru: "Ликвидации нет в пределах {limit} в обе стороны",
    en: "No liquidation within {limit} either way",
  },
  "check.yours.button": { ru: "Проверить свой кошелёк", en: "Check your wallet" },
  "check.another.button": { ru: "Проверить другой кошелёк", en: "Check another wallet" },
  "check.result.title": { ru: "Проверка кошелька", en: "Wallet check" },
  "check.result.estimate.note": {
    ru: "Оценка при настройках Hedged JLP по умолчанию и сегодняшних ценах; считаем, что SOL, ETH и BTC движутся вместе. Это модель, а не обещание.",
    en: "An estimate at Hedged JLP’s default settings and today’s prices, assuming SOL, ETH and BTC move together. It’s a model, not a promise.",
  },
  "check.result.replay.liquidated": {
    ru: "На ценах 5–6 февраля 2026 вашу позицию как она есть ликвидировали бы. Счёт 1×, который Crossfeed открывает сегодня, — нет: заём у него маленький, и одного хеджа не хватило бы, выручили переносы автопилота.",
    en: "On the prices of February 5–6, 2026, your position as it is would have been liquidated. The 1× account Crossfeed opens today wouldn’t: its loan is small, and where its hedge alone wouldn’t have been enough, the autopilot’s transfers were.",
  },
  "check.result.replay.hedge": {
    ru: "На ценах 5–6 февраля 2026 вашу позицию как она есть ликвидировали бы. Счёт 1×, который Crossfeed открывает сегодня, — нет: заём у него маленький, а хедж держал стоимость ровной.",
    en: "On the prices of February 5–6, 2026, your position as it is would have been liquidated. The 1× account Crossfeed opens today wouldn’t: its loan is small, and its hedge kept its value steady.",
  },
  "check.result.replay.liquidatedAnyway": {
    ru: "На ценах 5–6 февраля 2026 ликвидировали бы и вашу позицию, и счёт 1×, который Crossfeed открывает сегодня.",
    en: "On the prices of February 5–6, 2026, both your position and the 1× account Crossfeed opens today would have been liquidated.",
  },
  "check.result.replay.survived": {
    ru: "Ваша позиция пережила бы 5–6 февраля 2026 и без Crossfeed.",
    en: "Your position would have survived February 5–6, 2026 even without Crossfeed.",
  },
  "check.kamino.title": { ru: "Kamino, рынок JLP", en: "Kamino, JLP market" },
  "check.phoenix.entry": { ru: "Вход {price}", en: "Entry {price}" },
  "check.phoenix.liquidationPrice.none": {
    ru: "цену ликвидации Phoenix не сообщил",
    en: "Phoenix gives no liquidation price",
  },
  "check.phoenix.liquidationPrice": {
    ru: "Ликвидация по цене {price}",
    en: "Liquidation at {price}",
  },
  "check.phoenix.unsupported": {
    ru: "Модель Crossfeed считает только SOL, ETH и BTC в общей марже. Для остального показана цена ликвидации от Phoenix.",
    en: "Crossfeed’s model covers only SOL, ETH and BTC in cross margin. For the rest, Phoenix’s liquidation price is shown.",
  },
  "check.table.today": { ru: "Сейчас", en: "Today" },
  "check.table.with": { ru: "С Crossfeed", en: "With Crossfeed" },
  "check.table.jlp.label": { ru: "JLP в залоге", en: "JLP as collateral" },
  "check.owns.title": {
    ru: "У этого кошелька есть счёт Crossfeed",
    en: "This wallet owns a Crossfeed account",
  },
  "check.owns.body": {
    ru: "JLP, заём и шорты этого счёта принадлежат счёту, а не кошельку, поэтому проверка их не видит. Их здоровье — на обзоре счёта.",
    en: "That account holds its JLP, loan and shorts, not the wallet, so this check doesn’t count them. The account’s overview shows how they stand.",
  },
  "check.owns.button": { ru: "Открыть счёт Crossfeed", en: "Open its Crossfeed account" },
  "check.table.title": { ru: "Сейчас и с Crossfeed", en: "Today and with Crossfeed" },
  "check.table.loan.label": { ru: "Долг в Kamino", en: "Kamino debt" },
  "check.table.margin.label": {
    ru: "Маржа на Phoenix",
    en: "Phoenix margin",
  },
  "check.table.own.label": {
    ru: "Ваши деньги",
    en: "Your own money",
  },
  "check.table.fall.label": { ru: "Ликвидация при падении", en: "Liquidation on a fall" },
  "check.table.rise.label": { ru: "Ликвидация при росте", en: "Liquidation on a rise" },
  "check.table.cut.label": {
    ru: "Хедж начинает закрываться при росте",
    en: "Hedge starts closing on a rise",
  },
  "check.table.value.label": {
    ru: "Капитал после падения на {fall}",
    en: "Net value after a {fall} fall",
  },
  "check.table.value.value": {
    ru: "≈\u00a0{amount}",
    en: "≈\u00a0{amount}",
  },
  "check.table.value.liquidated": {
    ru: "ликвидирован",
    en: "liquidated",
  },
  "check.table.income.label": {
    ru: "Доход по примерным ставкам",
    en: "Income at example rates",
  },
  "check.table.income.value": {
    ru: "≈\u00a0{amount} в год (−{less})",
    en: "≈\u00a0{amount} a year (−{less})",
  },
  "check.table.income.more": {
    ru: "≈\u00a0{amount} в год (+{more})",
    en: "≈\u00a0{amount} a year (+{more})",
  },
  "check.table.income.same": {
    ru: "≈ {amount} в год",
    en: "≈ {amount} a year",
  },
  "check.table.income.today": {
    ru: "{amount} в год",
    en: "{amount} a year",
  },
  "check.table.income.note": {
    ru: "Примерные ставки: JLP приносит {jlpRate} годовых, заём стоит {borrowRate}, шорты хеджа получают фандинг {fundingRate} — те же, что на примере счёта.",
    en: "Example rates: JLP earns {jlpRate} a year, the loan costs {borrowRate}, and the hedge’s shorts receive {fundingRate} in funding — the same as on the example account.",
  },
  "check.today.none": {
    ru: "ликвидации нет в пределах {limit}",
    en: "no liquidation within {limit}",
  },
  "check.kamino.today.label": { ru: "Ваша позиция сейчас", en: "Your position today" },
  "check.kamino.today.fall": {
    ru: "ликвидация при падении на {move}",
    en: "liquidation on a fall of {move}",
  },
  "check.phoenix.today.label": { ru: "Ваши позиции сейчас", en: "Your positions today" },
  "check.phoenix.today.rise": {
    ru: "ликвидация при росте на {move}",
    en: "liquidation on a rise of {move}",
  },
  "check.result.same": {
    ru: "Тот же капитал, {capital}, и столько же JLP, {jlp}. Хедж на Phoenix, автопилот включён.",
    en: "The same capital, {capital}, and the same {jlp} of JLP. Hedged on Phoenix, autopilot on.",
  },
  "check.result.hedged": {
    ru: "Те же JLP на {jlp} и тот же хедж на Phoenix, на одном счёте. Меняется одно: автопилот переносит USDC между площадками.",
    en: "The same {jlp} of JLP and the same hedge on Phoenix, in one account. What changes is the autopilot, which moves USDC between the two.",
  },
  "check.result.hedge.kept": {
    ru: "Ваш хедж уже держит стоимость при падении. Но сам по себе он ликвидируется на Phoenix, если крипта вырастет на {rise}, и дальше JLP движется вместе с криптой. Автопилот вместо этого доливает маржу с Kamino.",
    en: "Your hedge already holds the value on a fall. Alone, Phoenix liquidates it if crypto rises {rise}, and from then on your JLP moves with crypto. The autopilot tops its margin up from Kamino instead.",
  },
  "check.result.reduced": {
    ru: "Что Crossfeed откроет сегодня на те же {capital} ваших денег: Hedged JLP с плечом 1× и его настройками по умолчанию. Kamino даёт в долг только маржу хеджа, поэтому JLP на счёте меньше, чем у вас сейчас: 2× пока недоступно.",
    en: "What Crossfeed opens today with the same {capital} of your own money: Hedged JLP at 1×, at its default settings. Kamino lends only the hedge’s margin, so the account holds less JLP than your wallet does now: 2× isn’t available yet.",
  },
  "check.result.hedge.reduced": {
    ru: "Большая часть этой безопасности — от меньшего займа: те же {capital} в JLP без займа тоже не ликвидировали бы, но они падали бы вместе с криптой, до ≈\u00a0{unhedged} при падении на {fall}. Crossfeed добавляет хедж: при том же падении на счёте остаётся ≈\u00a0{hedged}, а автопилот держит хедж живым.",
    en: "Most of this safety comes from the smaller loan: the same {capital} of JLP with no loan wouldn’t be liquidated either, but it would fall with crypto, to ≈\u00a0{unhedged} on a {fall} fall. What Crossfeed adds is the hedge: on the same fall the account keeps ≈\u00a0{hedged}, and the autopilot keeps the hedge alive.",
  },
  "check.result.hedge.same": {
    ru: "Без хеджа те же {capital} в JLP падали бы вместе с криптой, до ≈\u00a0{unhedged} при падении на {fall}. С хеджем на счёте остаётся ≈\u00a0{hedged}, а автопилот держит хедж живым.",
    en: "Unhedged, the same {capital} of JLP would fall with crypto, to ≈\u00a0{unhedged} on a {fall} fall. Hedged, the account keeps ≈\u00a0{hedged}, and the autopilot keeps the hedge alive.",
  },
  "check.result.withBallast.title": {
    ru: "Портфель с Crossfeed, плечо 1×",
    en: "Portfolio with Crossfeed, at 1×",
  },
  "check.result.noLending": {
    ru: "Займа под JLP в Kamino нет, поэтому оценки с Crossfeed нет: стратегия защищает заём под JLP вместе с хеджем.",
    en: "There’s no loan against JLP on Kamino, so there’s no estimate with Crossfeed: the strategy protects a loan against JLP together with its hedge.",
  },
  "check.create.button": { ru: "Создать счёт", en: "Create an account" },
  "check.create.untouched.note": {
    ru: "Создание счёта не трогает вашу нынешнюю позицию в Kamino: новый счёт пополняется JLP с кошелька.",
    en: "Creating an account doesn’t touch your current Kamino position: the new account is funded with JLP from your wallet.",
  },

  "create.phoenixDown.title": {
    ru: "Phoenix не отвечает",
    en: "Phoenix isn’t answering",
  },
  "create.phoenixDown.body": {
    ru: "Второй шаг создания идёт через API Phoenix, а он сейчас не отвечает. Пока ничего не создано и не оплачено. Попробуйте через минуту.",
    en: "The second step of creating an account goes through Phoenix’s API, and it isn’t answering now. Nothing has been created or paid for. Try again in a minute.",
  },
  "create.title": { ru: "Создание счёта", en: "Create your account" },
  "create.what.title": { ru: "Что появится", en: "What will be created" },
  "create.owner.note": {
    ru: "Владелец — подключённый кошелёк {wallet}: только он подписывает и получает выводы. Другой кошелёк — другой счёт.",
    en: "The owner is the connected wallet, {wallet}: only it signs and receives withdrawals. Another wallet means another account.",
  },
  "create.item.account": {
    ru: "Счёт Crossfeed. Им управляет программа, а выводить деньги можно только на ваш кошелёк.",
    en: "A Crossfeed account. The program runs it, and money can only be withdrawn to your wallet.",
  },
  "create.item.kamino": {
    ru: "Позиция в Kamino для залога и займа.",
    en: "A Kamino position for collateral and loans.",
  },
  "create.item.phoenix": {
    ru: "Торговый аккаунт на Phoenix для маржи и шортов, с рынками SOL, ETH и BTC. Рынки закрепляются за счётом навсегда.",
    en: "A Phoenix trading account for margin and shorts, with the SOL, ETH and BTC markets. The markets are fixed for this account.",
  },
  "create.cost.title": { ru: "Сколько стоит этот шаг", en: "What this step costs" },
  "create.cost.rent": {
    ru: "Рента Solana: {amount}. Она лежит на счёте, пока он существует; закрыть сам счёт пока нельзя.",
    en: "Solana rent: {amount}. It stays locked while the account exists; closing the account itself isn’t possible yet.",
  },
  "create.cost.fees": {
    ru: "Комиссия сети за этот шаг: {amount}, меньше {bound}.",
    en: "Network fee for this step: {amount}, under {bound}.",
  },
  "create.step.account": {
    ru: "Создать счёт и позицию Kamino",
    en: "Create the account and its Kamino position",
  },
  "create.step.register": { ru: "Зарегистрировать на Phoenix", en: "Register on Phoenix" },
  "create.step.pin": {
    ru: "Закрепить рынки SOL, ETH и BTC",
    en: "Pin the SOL, ETH and BTC markets",
  },
  "create.signatures.note": {
    ru: "{count, plural, one {Кошелёк попросит подпись # раз, на этом шаге.} few {Кошелёк попросит подпись # раза, по разу на каждый шаг. Цена следующих шагов видна, когда до них дойдёт очередь.} many {Кошелёк попросит подпись # раз, по разу на каждый шаг. Цена следующих шагов видна, когда до них дойдёт очередь.} other {Кошелёк попросит подпись # раза, по разу на каждый шаг. Цена следующих шагов видна, когда до них дойдёт очередь.}}",
    en: "{count, plural, one {Your wallet asks to sign # time, for this step.} other {Your wallet asks to sign # times, once for each step. What the next steps cost shows when you get to them.}}",
  },
  "create.submit.button": { ru: "Создать счёт", en: "Create account" },
  "create.insufficientSol.body": {
    ru: "На ренту и комиссии не хватает {amount}. Пополните кошелёк SOL.",
    en: "You need {amount} more for rent and fees. Top up your wallet with SOL.",
  },
  "create.register.title": { ru: "Регистрация на Phoenix", en: "Register on Phoenix" },
  "create.register.body": {
    ru: "Счёт создан, и Kamino уже доступен. Теперь Phoenix регистрирует для счёта торговый аккаунт и активирует его. Транзакцию собирает Phoenix: вы подписываете её и платите ренту аккаунта, а Phoenix добавляет свою подпись и отправляет её сам.",
    en: "Your account exists, and Kamino already works. Next, Phoenix registers a trading account for it and activates it. Phoenix builds the transaction: you sign it and pay the account’s rent, and Phoenix adds its own signature and sends it.",
  },
  "create.register.button": { ru: "Зарегистрировать", en: "Register" },
  "create.pin.title": {
    ru: "Рынки Phoenix",
    en: "Phoenix markets",
  },
  "create.pin.body": {
    ru: "Торговый аккаунт на Phoenix готов. Последний шаг закрепляет за счётом его и рынки SOL, BTC и ETH. Изменить их потом нельзя.",
    en: "Your Phoenix trading account is ready. The last step pins it and the SOL, BTC and ETH markets to your account. They can’t be changed later.",
  },
  "create.pin.button": {
    ru: "Закрепить рынки",
    en: "Pin the markets",
  },
  "create.resume.button": { ru: "Завершить создание счёта", en: "Finish creating the account" },
  "create.activating.title": {
    ru: "Phoenix активирует торговый аккаунт",
    en: "Phoenix is activating your trading account",
  },
  "create.activating.body": {
    ru: "Это делает Phoenix, а не Crossfeed. Страницу можно закрыть: продолжим, когда вернётесь.",
    en: "Phoenix does this, not Crossfeed. You can close this page; we’ll pick up when you’re back.",
  },
  "create.activationFailed.title": {
    ru: "Phoenix не активировал аккаунт",
    en: "Phoenix didn’t activate the account",
  },
  "create.activationFailed.body": {
    ru: "Счёт создан, и Kamino уже доступен. Попробуйте активировать ещё раз. Если снова не выйдет, пришлите нам код ниже.",
    en: "Your account exists, and Kamino already works. Try activating again. If it fails again, send us the code below.",
  },
  "create.activate.button": { ru: "Активировать ещё раз", en: "Activate again" },
  "create.done.title": { ru: "Счёт готов", en: "Your account is ready" },
  "create.done.body": {
    ru: "Следующий шаг — открыть «JLP без цены SOL»: она сама положит ваш JLP, возьмёт заём и откроет шорты.",
    en: "Next, open Hedged JLP: it adds your JLP, takes the loan and places the shorts itself.",
  },
  "create.loading": { ru: "Готовим транзакцию…", en: "Preparing the transaction…" },
} satisfies Messages;
