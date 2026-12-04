import type { Messages } from "./message.js";

/** Notifications, system status, help and the risk disclosures. */
export const channels = {
  "notify.title": { ru: "Уведомления", en: "Notifications" },
  "notify.channel.telegram": { ru: "Telegram", en: "Telegram" },
  "notify.channel.email": { ru: "Почта", en: "Email" },
  "notify.channel.push": { ru: "Push-уведомления", en: "Push notifications" },
  "notify.subscribe.button": { ru: "Подключить", en: "Connect" },
  "notify.subscribe.note": {
    ru: "Подпись подтверждает, что вы владелец счёта. Она не тратит деньги и не даёт доступа к счёту.",
    en: "The signature proves you own the account. It spends no money and gives no access to the account.",
  },
  "notify.subscribe.message": {
    ru: "Crossfeed: подписка на уведомления о счёте {account}. Эта подпись не тратит деньги и не даёт доступа к счёту. Код: {nonce}",
    en: "Crossfeed: subscribe to notifications about account {account}. This signature spends no money and gives no access to the account. Code: {nonce}",
  },
  "notify.events.title": { ru: "О чём сообщать", en: "What to notify about" },
  "notify.event.autopilotAction": {
    ru: "Каждое действие автопилота",
    en: "Every autopilot action",
  },
  "notify.event.noRemedy": { ru: "Автопилоту нужна помощь", en: "The autopilot needs help" },
  "notify.event.liquidation": { ru: "Ликвидация", en: "Liquidation" },
  "notify.event.pendingSettings": { ru: "Отложенные настройки", en: "Pending settings" },
  "notify.event.venueIssue": { ru: "Проблемы с площадкой", en: "Venue problems" },
  "notify.event.negativeYield": {
    ru: "Доход стратегии ушёл в минус",
    en: "Strategy yield turned negative",
  },
  "notify.event.headroom": {
    ru: "Запас хода меньше {threshold}",
    en: "Headroom below {threshold}",
  },
  "notify.test.button": { ru: "Отправить тестовое", en: "Send a test" },
  "notify.test.message": {
    ru: "Тестовое уведомление Crossfeed. Канал работает.",
    en: "Crossfeed test notification. This channel works.",
  },

  "notify.telegram.body": {
    ru: "Бот Crossfeed в Telegram пишет после каждого действия автопилота на этом счёте. Подпись не нужна: бот узнаёт только адрес счёта.",
    en: "Crossfeed’s Telegram bot writes to you after each action of the autopilot on this account. It takes no signature: the bot learns only the account’s address.",
  },
  "notify.telegram.example.body": {
    ru: "Бот пришлёт сообщения, которые получил бы владелец счёта 5–6 февраля 2026 года: каждое действие автопилота из crash test.",
    en: "The bot sends the messages an owner would have got on February 5–6, 2026: each action of the autopilot in the crash test.",
  },
  "notify.telegram.button": { ru: "Открыть в Telegram", en: "Open in Telegram" },

  // The Telegram bot. A message is put together from these lines: none has a line break.
  "notify.bot.start.body": {
    ru: "Этот бот сообщает, что автопилот Crossfeed делает на счёте: каждый перенос денег между Kamino и Phoenix, каждое сокращение позиций, каждое изменение настроек.",
    en: "This bot tells you what Crossfeed’s autopilot does on an account: each transfer between Kamino and Phoenix, each reduction of positions, each change of its settings.",
  },
  "notify.bot.start.hint": {
    ru: "Чтобы следить за счётом, напишите /watch и адрес счёта. /example покажет, как выглядят сообщения.",
    en: "To follow an account, write /watch and its address. /example shows what the messages look like.",
  },
  "notify.bot.privacy.note": {
    ru: "Бот хранит номер этого чата и счета, за которыми вы следите, больше ничего. /stop удаляет их.",
    en: "The bot keeps this chat’s number and the accounts you follow, nothing else. /stop deletes them.",
  },
  "notify.bot.notLive.note": {
    ru: "Программа Crossfeed пока не в основной сети, поэтому сообщать пока не о чем.",
    en: "Crossfeed’s program is not on mainnet yet, so there is nothing to report so far.",
  },
  "notify.bot.watch.done.body": {
    ru: "Вы следите за счётом {account}. Сообщение придёт после каждого действия автопилота.",
    en: "You follow account {account}. A message comes after each action of the autopilot.",
  },
  "notify.bot.watch.already.body": {
    ru: "Вы уже следите за счётом {account}.",
    en: "You already follow account {account}.",
  },
  "notify.bot.watch.limit.body": {
    ru: "Один чат следит не больше чем за {max} счетами. Уберите один командой /unwatch, чтобы добавить другой.",
    en: "One chat follows up to {max} accounts. Remove one with /unwatch to add another.",
  },
  "notify.bot.address.hint": {
    ru: "Команде нужен адрес счёта после неё, вот так: {usage}.",
    en: "The command needs the account’s address after it, like this: {usage}.",
  },
  "notify.bot.address.invalid": {
    ru: "Это не адрес Solana. Скопируйте адрес счёта с его страницы в Crossfeed и напишите ещё раз.",
    en: "This is not a Solana address. Copy the account’s address from its page on Crossfeed and write it again.",
  },
  "notify.bot.unwatch.done.body": {
    ru: "Вы больше не следите за счётом {account}.",
    en: "You no longer follow account {account}.",
  },
  "notify.bot.unwatch.unknown.body": {
    ru: "Вы не следите за этим счётом. /list покажет, за какими следите.",
    en: "You do not follow this account. /list shows the ones you follow.",
  },
  "notify.bot.list.title": { ru: "Счета, за которыми вы следите", en: "Accounts you follow" },
  "notify.bot.list.empty": {
    ru: "Вы пока не следите ни за одним счётом. Напишите /watch и адрес счёта.",
    en: "You follow no accounts yet. Write /watch and an account’s address.",
  },
  "notify.bot.stop.done.body": {
    ru: "Удалено: этот чат и счета, за которыми он следил. /start начнёт заново.",
    en: "Deleted: this chat and the accounts it followed. /start begins again.",
  },
  "notify.bot.unknown.body": {
    ru: "Такой команды нет. /help покажет все.",
    en: "There is no such command. /help lists them all.",
  },
  "notify.bot.command.watch.label": { ru: "Следить за счётом", en: "Follow an account" },
  "notify.bot.command.unwatch.label": {
    ru: "Перестать следить за счётом",
    en: "Stop following an account",
  },
  "notify.bot.command.list.label": {
    ru: "Счета, за которыми вы следите",
    en: "The accounts you follow",
  },
  "notify.bot.command.example.label": {
    ru: "Как выглядят сообщения",
    en: "What the messages look like",
  },
  "notify.bot.command.test.label": {
    ru: "Проверить, что сообщения доходят",
    en: "Check that messages arrive",
  },
  "notify.bot.command.stop.label": {
    ru: "Удалить всё об этом чате",
    en: "Delete everything about this chat",
  },
  "notify.bot.command.status.label": {
    ru: "Здоровье и запас хода ваших счетов",
    en: "Health and headroom of your accounts",
  },
  "notify.bot.command.help.label": { ru: "Все команды", en: "All commands" },
  "notify.bot.status.none.body": {
    ru: "По адресу {account} нет счёта Crossfeed.",
    en: "There is no Crossfeed account at {account}.",
  },
  "notify.bot.status.empty.body": {
    ru: "На счёте {account} пока ничего нет.",
    en: "The account {account} holds nothing yet.",
  },
  "notify.bot.status.failed.body": {
    ru: "Счёт {account} прочитать не удалось: сеть не ответила. Попробуйте через минуту.",
    en: "The account {account} was not read: the network did not answer. Try again in a minute.",
  },
  "notify.bot.example.label": { ru: "Пример", en: "Example" },
  "notify.bot.example.intro.body": {
    ru: "Пример на ценах 5–6 февраля 2026 года: счёт с {capital} в JLP с плечом и хеджем на Phoenix. Такие сообщения получил бы его владелец.",
    en: "An example on the prices of February 5–6, 2026: an account with {capital} in leveraged JLP hedged on Phoenix. These are the messages its owner would have got.",
  },
  "notify.bot.example.outro.body": {
    ru: "Пример закончен: автопилот действовал {count, plural, one {# раз} few {# раза} many {# раз} other {# раза}} за {period}, и ни одна площадка не ликвидировала счёт. Это расчёт по модели, а не настоящий счёт.",
    en: "The example is over: the autopilot acted {count, plural, one {# time} other {# times}} in {period}, and neither venue liquidated the account. This is a model’s calculation, not a real account.",
  },
  "notify.bot.example.busy.body": {
    ru: "Пример уже идёт.",
    en: "The example is already on its way.",
  },
  "notify.message.account.label": { ru: "Счёт {account}", en: "Account {account}" },
  "notify.message.history.label": { ru: "История счёта", en: "The account’s history" },
  "notify.message.overview.label": { ru: "Обзор счёта", en: "The account’s overview" },
  "notify.message.health.label": { ru: "Здоровье: {level}", en: "Health: {level}" },
  "notify.message.health.changed.body": {
    ru: "Здоровье счёта изменилось: было «{before}», стало «{after}».",
    en: "The account’s health changed from “{before}” to “{after}”.",
  },

  "status.title": { ru: "Состояние системы", en: "System status" },
  "status.ok": { ru: "Работает", en: "Working" },
  "status.degraded": { ru: "С перебоями", en: "Degraded" },
  "status.down": { ru: "Не работает", en: "Down" },
  "status.venue.compatible": {
    ru: "Совместимость проверена {ago}",
    en: "Compatibility checked {ago}",
  },
  "status.venue.incompatible": {
    ru: "Проверка совместимости не прошла {ago}. Автопилот не действует на {venue}.",
    en: "The compatibility check failed {ago}. The autopilot isn’t acting on {venue}.",
  },
  "status.bot.label": { ru: "Бот Crossfeed", en: "Crossfeed’s bot" },
  "status.bot.down": {
    ru: "Не отвечает с {time}. Запустить защиту может любой бот.",
    en: "Not responding since {time}. Any bot can trigger protection.",
  },
  "status.rpc.label": { ru: "RPC", en: "RPC" },
  "status.rpc.latency": { ru: "Отвечает за {ms} мс", en: "Responds in {ms} ms" },
  "status.network.label": { ru: "Сеть Solana", en: "Solana network" },

  "help.title": { ru: "Справка", en: "Help" },
  "help.howAutopilotWorks.title": { ru: "Как работает автопилот", en: "How the autopilot works" },
  "help.risks.title": { ru: "Риски", en: "Risks" },
  "help.fees.title": { ru: "Комиссии", en: "Fees" },
  "help.glossary.title": { ru: "Словарь", en: "Glossary" },
  "help.whatIsReal.title": { ru: "Что реально", en: "What’s real" },
  "help.closeWithoutUs.title": {
    ru: "Как закрыть всё без нашего сайта",
    en: "How to close everything without our website",
  },
  "help.program.title": {
    ru: "Программа и проверяемая сборка",
    en: "Program and verifiable build",
  },

  "disclosure.notGuaranteed": {
    ru: "Crossfeed снижает риск ликвидации, но не убирает его. Резкое движение цены или сбой площадки или сети могут опередить автопилот.",
    en: "Crossfeed lowers the risk of liquidation but doesn’t remove it. A sharp price move or a venue or network failure can outrun the autopilot.",
  },
  "disclosure.venueRisk": {
    ru: "Риск Kamino, Phoenix и Jupiter остаётся вашим. Crossfeed не добавляет общего хранилища, но и не страхует от взлома площадок.",
    en: "Kamino, Phoenix and Jupiter risk stays with you. Crossfeed adds no shared vault, but it doesn’t insure you against a venue being hacked.",
  },
  "disclosure.estimates": {
    ru: "Запас хода и доход — оценки по текущим данным. Решения автопилота принимает программа по фактическому состоянию площадок.",
    en: "Headroom and yield are estimates from current data. The program makes the autopilot’s decisions from the venues’ actual state.",
  },
  "disclosure.gap": {
    ru: "Резкое движение между двумя проверками может опередить автопилот.",
    en: "A sharp move between two checks can outrun the autopilot.",
  },
  "disclosure.hedgeDrift": {
    ru: "Состав JLP меняется, и хедж со временем расходится с ним. Crossfeed предложит пересобрать хедж, но сам его не увеличит.",
    en: "JLP’s mix changes, so the hedge drifts over time. Crossfeed will offer to rebalance it but never grows it on its own.",
  },
  "disclosure.upgrades": {
    ru: "Обновления программы вступают в силу с задержкой, чтобы вы успели выйти.",
    en: "Program upgrades take effect after a delay, so you have time to exit.",
  },
} satisfies Messages;
