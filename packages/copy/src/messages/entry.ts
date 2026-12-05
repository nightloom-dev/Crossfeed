import type { Messages } from "./message.js";

/** The way in: the home page, the wallet check, connecting a wallet, creating an account. */
export const entry = {
  "home.title": {
    ru: "Ни одна площадка не должна ликвидировать здоровый портфель",
    en: "No venue should liquidate a healthy portfolio",
  },
  "home.claim.protect.title": { ru: "Защищает каждую площадку", en: "Protects each venue" },
  "home.claim.protect.body": {
    ru: "Когда одной площадке не хватает денег, а портфель в целом здоров, Crossfeed переносит их туда, где они нужны.",
    en: "When one venue runs short while the portfolio as a whole is healthy, Crossfeed moves money to where it’s needed.",
  },
  "home.claim.noPool.title": { ru: "Без общего пула", en: "No shared pool" },
  "home.claim.noPool.body": {
    ru: "У каждого свой счёт. Вывести деньги можно только на кошелёк владельца.",
    en: "Everyone has their own account. Money can only be withdrawn to the owner’s wallet.",
  },
  "home.claim.exit.title": { ru: "Выход одной кнопкой", en: "One button to exit" },
  "home.claim.exit.body": {
    ru: "«Закрыть всё» работает и без нашего сайта.",
    en: "“Close everything” works even without our website.",
  },
  "home.crashTest.button": { ru: "Посмотреть crash test", en: "Watch the crash test" },
  "home.eyebrow": {
    ru: "Kamino и Phoenix на одном счёте",
    en: "Kamino and Phoenix in one account",
  },
  "home.example.caption": {
    ru: "Пример: стратегия «{strategy}» на {capital}. Тот же портфель с Crossfeed и без него.",
    en: "An example: the “{strategy}” strategy on {capital}. The same portfolio with Crossfeed and without it.",
  },
  "home.how.title": { ru: "Что это даёт", en: "What you get" },
  "home.flow.title": { ru: "Как Crossfeed переносит деньги", en: "How Crossfeed moves money" },
  "home.flow.lead": {
    ru: "Залог и заём лежат на Kamino, хедж на Phoenix. Цена сдвигает их в разные стороны: одной площадке не хватает денег как раз тогда, когда у другой появляется запас.",
    en: "The collateral and the loan sit on Kamino, the hedge on Phoenix. A price move pushes them opposite ways: one venue runs short just as the other gains room.",
  },
  "home.flow.move.label": { ru: "Цена крипты", en: "Crypto’s price" },
  "home.flow.move.fall": { ru: "Падает", en: "Falls" },
  "home.flow.move.rise": { ru: "Растёт", en: "Rises" },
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
  "home.flow.alone": { ru: "Без Crossfeed", en: "Alone" },
  "home.flow.with": { ru: "С Crossfeed", en: "With Crossfeed" },
  "home.flow.limit": { ru: "Ликвидация", en: "Liquidation" },
  "home.flow.note": {
    ru: "Это схема, а не расчёт. Настоящие числа счёта показывает его обзор.",
    en: "A sketch, not a calculation. An account’s overview shows its real numbers.",
  },
  "home.crashTest.body": {
    ru: "Два одинаковых счёта на одной истории цен, с автопилотом и без него. Расчёт по модели, минута за минутой.",
    en: "Two identical accounts on one price history, with the autopilot and without it. A model’s calculation, minute by minute.",
  },
  "home.proof.liquidated": {
    ru: "Хедж ликвидирован через {period}",
    en: "Hedge liquidated after {period}",
  },
  "home.proof.kept": { ru: "Ликвидаций нет", en: "No liquidations" },
  "home.proof.moves": {
    ru: "{count, plural, one {# перенос} few {# переноса} many {# переносов} other {# переноса}} автопилота",
    en: "{count, plural, one {# autopilot move} other {# autopilot moves}}",
  },
  "footer.claim": {
    ru: "Счёт принадлежит только вам. Код открыт.",
    en: "The account is yours alone. The code is open.",
  },
  "footer.code": { ru: "Код на GitHub", en: "Code on GitHub" },

  "crashTest.title": { ru: "Crash test", en: "Crash test" },
  "crashTest.lead": {
    ru: "Два одинаковых счёта на одной истории цен: обычный, без автопилота, и счёт с Crossfeed. Это расчёт по модели, а не запись сделок.",
    en: "Two identical accounts on one price history: a plain one with no autopilot, and one with Crossfeed. This is a model’s calculation, not a record of trades.",
  },
  "crashTest.loading": { ru: "Считаем сценарий…", en: "Running the scenario…" },
  "crashTest.scenario.label": { ru: "Сценарий", en: "Scenario" },
  "crashTest.scenario.feb2026": { ru: "5–6 февраля 2026", en: "5–6 February 2026" },
  "crashTest.scenario.rally": {
    ru: "Выдуманный рост на 25\u00a0% за 12 часов",
    en: "An invented 25% rise in 12 hours",
  },
  "crashTest.time.label": { ru: "Момент сценария", en: "Moment of the scenario" },
  "crashTest.play.button": { ru: "Проиграть", en: "Play" },
  "crashTest.pause.button": { ru: "Пауза", en: "Pause" },
  "crashTest.elapsed": { ru: "{period} от начала", en: "{period} in" },
  "crashTest.prices": {
    ru: "С начала сценария: SOL {sol}, ETH {eth}, BTC {btc}.",
    en: "Since the start: SOL {sol}, ETH {eth}, BTC {btc}.",
  },
  "crashTest.chart.label": { ru: "Цена SOL за сценарий", en: "SOL’s price over the scenario" },
  "crashTest.legend.price": { ru: "Цена SOL", en: "SOL’s price" },
  "crashTest.legend.acted": { ru: "Автопилот действовал", en: "The autopilot acted" },
  "crashTest.legend.liquidation": {
    ru: "Ликвидация или зов владельца",
    en: "A liquidation or an alert",
  },
  "crashTest.legend.rows": {
    ru: "Отметки сверху: обычный счёт. Снизу: счёт с Crossfeed.",
    en: "Marks along the top: the plain account. Along the bottom: the account with Crossfeed.",
  },
  "crashTest.table.caption": { ru: "Оба счёта в этот момент", en: "Both accounts at this moment" },
  "crashTest.plain.title": { ru: "Обычный счёт", en: "Plain account" },
  "crashTest.guarded.title": { ru: "Счёт с Crossfeed", en: "Account with Crossfeed" },
  "crashTest.row.hedge": { ru: "Хедж", en: "Hedge" },
  "crashTest.hedge.share": { ru: "{share} крипты в JLP", en: "{share} of JLP’s crypto" },
  "crashTest.hedge.none": { ru: "Хеджа нет", en: "No hedge" },
  "crashTest.unhedged.note": {
    ru: "Обычный счёт остался без хеджа: его капитал теперь растёт и падает вместе с ценой крипты.",
    en: "The plain account is left without a hedge: its net value now rises and falls with crypto’s price.",
  },
  "crashTest.row.liquidations": { ru: "Ликвидации", en: "Liquidations" },
  "crashTest.liquidations.none": { ru: "Не было", en: "None" },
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
  "wallet.finding": { ru: "Ищем ваш счёт…", en: "Looking for your account…" },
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
  "check.demo.button": { ru: "Проверить пример", en: "Try an example" },
  "check.demo.note": {
    ru: "Это пример, а не чей-то кошелёк: JLP на {jlp} в Kamino под заём {debt}. Цены условные.",
    en: "This is an example, not anyone’s wallet: {jlp} of JLP on Kamino against a loan of {debt}. The prices are illustrative.",
  },
  "check.loading": {
    ru: "Читаем позиции в Kamino и Phoenix…",
    en: "Reading positions on Kamino and Phoenix…",
  },
  "check.empty.title": { ru: "Позиций не нашли", en: "No positions found" },
  "check.empty.body": {
    ru: "Crossfeed полезен, если у вас есть залог или заём в Kamino или позиции на Phoenix. Стратегию можно открыть и с нуля, например с USDC.",
    en: "Crossfeed helps when you have collateral or a loan on Kamino, or positions on Phoenix. You can also start a strategy from scratch, for example with USDC.",
  },
  "check.error.title": { ru: "Не удалось прочитать данные", en: "Couldn’t read the data" },
  "check.error.body": {
    ru: "Сеть Solana или RPC не ответили. Ваши средства это не затрагивает. Попробуйте ещё раз.",
    en: "The Solana network or the RPC didn’t respond. This doesn’t affect your funds. Try again.",
  },
  "check.result.title": { ru: "Что мы нашли", en: "What we found" },
  "check.result.estimate.note": {
    ru: "Оценка при настройках автопилота по умолчанию. Это модель, а не обещание.",
    en: "An estimate with the autopilot’s default settings. It’s a model, not a promise.",
  },
  "check.result.replay.liquidated": {
    ru: "На ценах 5–6 февраля 2026 вашу позицию ликвидировали бы. С хеджем и Crossfeed — нет.",
    en: "On the prices of 5–6 February 2026, your position would have been liquidated. With a hedge and Crossfeed, it wouldn’t.",
  },
  "check.result.replay.liquidatedAnyway": {
    ru: "На ценах 5–6 февраля 2026 вашу позицию ликвидировали бы даже с хеджем и Crossfeed: для такого падения заём слишком велик.",
    en: "On the prices of 5–6 February 2026, your position would have been liquidated even with a hedge and Crossfeed: the loan is too large for a fall like that.",
  },
  "check.result.replay.survived": {
    ru: "Ваша позиция пережила бы 5–6 февраля 2026 и без Crossfeed.",
    en: "Your position would have survived 5–6 February 2026 even without Crossfeed.",
  },
  "check.kamino.title": { ru: "Kamino, рынок JLP", en: "Kamino, JLP market" },
  "check.phoenix.entry": { ru: "Вход {price}", en: "Entry {price}" },
  "check.phoenix.liquidationPrice": {
    ru: "Ликвидация по цене {price}",
    en: "Liquidation at {price}",
  },
  "check.phoenix.unsupported": {
    ru: "Модель Crossfeed считает только SOL, ETH и BTC в общей марже. Для остального показана цена ликвидации от Phoenix.",
    en: "Crossfeed’s model covers only SOL, ETH and BTC in cross margin. For the rest, Phoenix’s liquidation price is shown.",
  },
  "check.result.same": {
    ru: "Тот же капитал, {capital}, и столько же JLP, {jlp}. Хедж на Phoenix, автопилот включён.",
    en: "The same capital, {capital}, and the same {jlp} of JLP. Hedged on Phoenix, autopilot on.",
  },
  "check.result.reduced": {
    ru: "С настройками по умолчанию Crossfeed держит меньший заём. Оценка: тот же капитал, {capital}, и JLP на {jlp} вместо ваших {walletJlp}. Хедж на Phoenix, автопилот включён.",
    en: "With default settings, Crossfeed carries a smaller loan. The estimate: the same capital, {capital}, with {jlp} of JLP instead of your {walletJlp}. Hedged on Phoenix, autopilot on.",
  },
  "check.result.noLending": {
    ru: "Займа под JLP в Kamino нет, поэтому оценки с Crossfeed нет: стратегия защищает заём под JLP вместе с хеджем.",
    en: "There’s no loan against JLP on Kamino, so there’s no estimate with Crossfeed: the strategy protects a loan against JLP together with its hedge.",
  },
  "check.create.button": { ru: "Создать счёт", en: "Create an account" },

  "create.title": { ru: "Создание счёта", en: "Create your account" },
  "create.what.title": { ru: "Что появится", en: "What will be created" },
  "create.item.account": {
    ru: "Счёт Crossfeed. Им управляет программа, а выводить деньги можно только на ваш кошелёк.",
    en: "A Crossfeed account. The program runs it, and money can only be withdrawn to your wallet.",
  },
  "create.item.kamino": {
    ru: "Позиция в Kamino для залога и займа.",
    en: "A Kamino position for collateral and loans.",
  },
  "create.item.phoenix": {
    ru: "Торговый аккаунт на Phoenix для маржи и позиций.",
    en: "A Phoenix trading account for margin and positions.",
  },
  "create.cost.title": { ru: "Сколько это стоит", en: "What it costs" },
  "create.cost.rent": { ru: "Рента Solana: {amount}", en: "Solana rent: {amount}" },
  "create.cost.refund": {
    ru: "Вернётся при закрытии: {amount}",
    en: "Returned when you close: {amount}",
  },
  "create.cost.fees": { ru: "Комиссии сети: {amount}", en: "Network fees: {amount}" },
  "create.signatures": {
    ru: "{count, plural, one {Нужна # подпись} few {Нужны # подписи} many {Нужно # подписей} other {Нужно # подписи}}",
    en: "{count, plural, one {# signature needed} other {# signatures needed}}",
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
  "create.pin.title": { ru: "Открытие Phoenix", en: "Open Phoenix" },
  "create.pin.body": {
    ru: "Торговый аккаунт на Phoenix готов. Последний шаг закрепляет за счётом его и рынки SOL, BTC и ETH. Изменить их потом нельзя.",
    en: "Your Phoenix trading account is ready. The last step pins it and the SOL, BTC and ETH markets to your account. They can’t be changed later.",
  },
  "create.pin.button": { ru: "Открыть Phoenix", en: "Open Phoenix" },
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
    ru: "Счёт создан, и Kamino уже доступен. Попробуйте активировать ещё раз. Если не получится, напишите в поддержку, код {code}.",
    en: "Your account exists, and Kamino already works. Try activating again. If it still fails, contact support with code {code}.",
  },
  "create.activate.button": { ru: "Активировать ещё раз", en: "Activate again" },
  "create.done.title": { ru: "Счёт готов", en: "Your account is ready" },
  "create.done.body": {
    ru: "Следующий шаг — открыть стратегию или пополнить счёт.",
    en: "Next, open a strategy or add funds.",
  },
  "create.done.button": { ru: "Перейти к счёту", en: "Go to the account" },
  "create.loading": { ru: "Готовим транзакцию…", en: "Preparing the transaction…" },
} satisfies Messages;
