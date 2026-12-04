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
