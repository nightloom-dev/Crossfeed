import type { Messages } from "./message.js";

/** The way in: the home page, the wallet check, connecting a wallet, creating an account. */
export const entry = {
  "home.title": {
    ru: "Ни одна площадка не должна ликвидировать здоровый портфель",
    en: "No venue should liquidate a healthy portfolio",
  },
  "home.claim.protect.title": { ru: "Защищает каждую площадку", en: "Protects each venue" },
  "home.claim.protect.body": {
    ru: "Когда одной площадке не хватает денег, а портфель в целом здоров, Ballast переносит их туда, где они нужны.",
    en: "When one venue runs short while the portfolio as a whole is healthy, Ballast moves money to where it’s needed.",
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

  "wallet.connect.button": { ru: "Подключить кошелёк", en: "Connect wallet" },
  "wallet.disconnect.button": { ru: "Отключить кошелёк", en: "Disconnect wallet" },
  "wallet.connect.title": { ru: "Подключите кошелёк", en: "Connect a wallet" },
  "wallet.connect.body": {
    ru: "Ballast не хранит ваши ключи. Кошелёк только подписывает транзакции, которые вы видите.",
    en: "Ballast never holds your keys. Your wallet only signs transactions you can see.",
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
  "wallet.security.note": {
    ru: "Ballast никогда не попросит seed-фразу или приватный ключ.",
    en: "Ballast will never ask for your seed phrase or private key.",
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
    ru: "Узнайте, при каком движении цены Kamino и Phoenix ликвидируют ваши позиции и что изменит Ballast. Подключать кошелёк не нужно.",
    en: "See at what price move Kamino and Phoenix would liquidate your positions, and what Ballast would change. No need to connect a wallet.",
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
  "check.loading": {
    ru: "Читаем позиции в Kamino и Phoenix…",
    en: "Reading positions on Kamino and Phoenix…",
  },
  "check.empty.title": { ru: "Позиций не нашли", en: "No positions found" },
  "check.empty.body": {
    ru: "Ballast полезен, если у вас есть залог или заём в Kamino или позиции на Phoenix. Стратегию можно открыть и с нуля, например с USDC.",
    en: "Ballast helps when you have collateral or a loan on Kamino, or positions on Phoenix. You can also start a strategy from scratch, for example with USDC.",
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
    ru: "На ценах 5–6 февраля 2026 вашу позицию ликвидировали бы. С хеджем и Ballast — нет.",
    en: "On the prices of 5–6 February 2026, your position would have been liquidated. With a hedge and Ballast, it wouldn’t.",
  },
  "check.result.replay.liquidatedAnyway": {
    ru: "На ценах 5–6 февраля 2026 вашу позицию ликвидировали бы даже с хеджем и Ballast: для такого падения заём слишком велик.",
    en: "On the prices of 5–6 February 2026, your position would have been liquidated even with a hedge and Ballast: the loan is too large for a fall like that.",
  },
  "check.result.replay.survived": {
    ru: "Ваша позиция пережила бы 5–6 февраля 2026 и без Ballast.",
    en: "Your position would have survived 5–6 February 2026 even without Ballast.",
  },
  "check.create.button": { ru: "Создать счёт", en: "Create an account" },

  "create.title": { ru: "Создание счёта", en: "Create your account" },
  "create.what.title": { ru: "Что появится", en: "What will be created" },
  "create.item.account": {
    ru: "Счёт Ballast. Им управляет программа, а выводить деньги можно только на ваш кошелёк.",
    en: "A Ballast account. The program runs it, and money can only be withdrawn to your wallet.",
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
  "create.activating.title": {
    ru: "Phoenix активирует торговый аккаунт",
    en: "Phoenix is activating your trading account",
  },
  "create.activating.body": {
    ru: "Это делает Phoenix, а не Ballast. Страницу можно закрыть: продолжим, когда вернётесь.",
    en: "Phoenix does this, not Ballast. You can close this page; we’ll pick up when you’re back.",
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
} satisfies Messages;
