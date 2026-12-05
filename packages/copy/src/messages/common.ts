import type { Messages } from "./message.js";

/** Words shared by every screen: buttons, navigation, generic states, transactions, errors. */
export const common = {
  "app.name": { ru: "Crossfeed", en: "Crossfeed" },
  "app.tagline": {
    ru: "Crossfeed переносит деньги между Kamino и Phoenix, чтобы площадка не ликвидировала вас, пока здоров весь портфель.",
    en: "Crossfeed moves money between Kamino and Phoenix so that neither liquidates you while your portfolio as a whole is healthy.",
  },

  "common.back.button": { ru: "Назад", en: "Back" },
  "common.cancel.button": { ru: "Отмена", en: "Cancel" },
  "common.close.button": { ru: "Закрыть", en: "Close" },
  "common.continue.button": { ru: "Продолжить", en: "Continue" },
  "common.copy.button": { ru: "Копировать", en: "Copy" },
  "common.copied": { ru: "Скопировано", en: "Copied" },
  "common.details.button": { ru: "Подробнее", en: "Details" },
  "common.hideDetails.button": { ru: "Свернуть", en: "Hide details" },
  "common.done.button": { ru: "Готово", en: "Done" },
  "common.refresh.button": { ru: "Обновить", en: "Refresh" },
  "common.retry.button": { ru: "Повторить", en: "Retry" },
  "common.loading": { ru: "Загружаем…", en: "Loading…" },
  "common.approx": { ru: "≈ {value}", en: "≈ {value}" },
  "common.beyond": { ru: "дальше {value}", en: "beyond {value}" },
  "common.view.label": { ru: "Показать", en: "Show as" },
  "common.view.chart.label": { ru: "Графиком", en: "Chart" },
  "common.view.table.label": { ru: "Таблицей", en: "Table" },
  "common.updated": { ru: "Обновлено {ago}", en: "Updated {ago}" },
  "common.technicalDetails.title": { ru: "Технические подробности", en: "Technical details" },
  "common.explorer.button": { ru: "Транзакция в explorer", en: "View in explorer" },
  "common.estimate.label": { ru: "Оценка", en: "Estimate" },
  "common.change": { ru: "{before} → {after}", en: "{before} → {after}" },

  "nav.main.label": { ru: "Разделы счёта", en: "Account sections" },
  "nav.skipToContent": { ru: "Перейти к содержимому", en: "Skip to content" },
  "nav.site.label": { ru: "Разделы сайта", en: "Site sections" },
  "nav.check": { ru: "Проверка кошелька", en: "Wallet check" },
  "nav.crashTest": { ru: "Crash test", en: "Crash test" },
  "nav.example": { ru: "Пример счёта", en: "Example account" },
  "nav.funds": { ru: "Средства", en: "Funds" },
  "nav.loan": { ru: "Заём", en: "Loan" },
  "nav.overview": { ru: "Обзор", en: "Overview" },
  "nav.strategies": { ru: "Стратегии", en: "Strategies" },
  "nav.trade": { ru: "Торговля", en: "Trade" },
  "nav.autopilot": { ru: "Автопилот", en: "Autopilot" },
  "nav.history": { ru: "История", en: "History" },
  "nav.more": { ru: "Ещё", en: "More" },
  "nav.notifications": { ru: "Уведомления", en: "Notifications" },
  "nav.help": { ru: "Справка", en: "Help" },
  "nav.status": { ru: "Состояние системы", en: "System status" },
  "nav.appSettings": { ru: "Настройки приложения", en: "App settings" },

  "settings.language.label": { ru: "Язык", en: "Language" },
  "settings.theme.label": { ru: "Тема", en: "Theme" },
  "settings.theme.system": { ru: "Как в системе", en: "System" },
  "settings.theme.light": { ru: "Светлая", en: "Light" },
  "settings.theme.dark": { ru: "Тёмная", en: "Dark" },
  "settings.rpc.label": { ru: "RPC", en: "RPC" },
  "settings.rpc.hint": {
    ru: "Узел Solana, через который приложение читает чейн и отправляет транзакции. Сменить его можно в любой момент.",
    en: "The Solana node the app reads the chain from and sends transactions through. You can switch it at any time.",
  },
  "settings.refresh.label": { ru: "Обновление данных", en: "Data updates" },
  "settings.refresh.auto": { ru: "Автоматически", en: "Automatic" },
  "settings.refresh.manual": { ru: "Кнопкой «Обновить»", en: "With the Refresh button" },
  "settings.refresh.hint": {
    ru: "Цифры счёта обновляются сами. Если это отвлекает, обновляйте их кнопкой. Когда данные устареют, Crossfeed скажет об этом и не даст увеличить риск, пока вы их не обновите.",
    en: "Account figures update on their own. If that distracts you, update them with the button. When the data goes stale, Crossfeed tells you and won’t let you add risk until you refresh it.",
  },

  "state.loading.account": { ru: "Загружаем счёт…", en: "Loading your account…" },
  "state.loading.generic": { ru: "Загружаем…", en: "Loading…" },
  "state.loading.slow": {
    ru: "Загрузка идёт дольше обычного. Деньги на счёте это не затрагивает.",
    en: "This is taking longer than usual. Your money isn’t affected.",
  },
  "state.error.title": { ru: "Не получилось загрузить", en: "Couldn’t load this" },
  "state.error.body": {
    ru: "Деньги на счёте это не затрагивает. Попробуйте ещё раз.",
    en: "This doesn’t affect your funds. Please try again.",
  },
  "state.partial.title": { ru: "Выполнено частично", en: "Partly done" },
  "state.partial.body": {
    ru: "Выполнено {done} из {total, plural, one {# шага} few {# шагов} many {# шагов} other {# шага}}. Счёт в безопасном состоянии. Продолжите, когда будете готовы.",
    en: "{done} of {total, plural, one {# step} other {# steps}} done. Your account is in a safe state. Continue when you’re ready.",
  },
  "state.success.title": { ru: "Готово", en: "Done" },

  "stepper.progress": {
    ru: "Шаг {current} из {total}",
    en: "Step {current} of {total}",
  },
  "stepper.status.upcoming": { ru: "Впереди", en: "Up next" },
  "stepper.status.active": { ru: "Сейчас", en: "In progress" },
  "stepper.status.waiting": { ru: "Ждём площадку", en: "Waiting for the venue" },
  "stepper.status.done": { ru: "Готово", en: "Done" },
  "stepper.status.failed": { ru: "Не прошёл", en: "Failed" },
  "stepper.retry.button": { ru: "Повторить шаг", en: "Retry step" },
  "stepper.resume.button": { ru: "Продолжить", en: "Resume" },
  "stepper.cancelRest.button": { ru: "Отменить остаток", en: "Cancel remaining steps" },
  "stepper.safe.note": {
    ru: "Каждый шаг можно повторить. После каждого шага счёт в безопасном состоянии.",
    en: "You can repeat any step. After each step your account is in a safe state.",
  },

  "tx.status.awaitingSignature": { ru: "Ждёт подписи", en: "Waiting for signature" },
  "tx.status.sent": { ru: "Отправлена", en: "Sent" },
  "tx.status.confirmed": { ru: "Подтверждена", en: "Confirmed" },
  "tx.status.finalized": { ru: "Окончательна", en: "Finalized" },
  "tx.status.failed": { ru: "Не прошла", en: "Failed" },
  "tx.rejected.body": {
    ru: "Подпись отменена. Ничего не изменилось.",
    en: "Signature cancelled. Nothing changed.",
  },
  "tx.awaitingSignature.note": {
    ru: "Отменить подпись можно в кошельке.",
    en: "You can cancel the signature in your wallet.",
  },
  "tx.fee.note": {
    ru: "Комиссия сети за эту транзакцию: {fee}.",
    en: "Network fee for this transaction: {fee}.",
  },
  "tx.failed.body": {
    ru: "{reason} Деньги на месте, кроме комиссии сети. Попробуйте ещё раз, а если не выйдет, напишите в поддержку.",
    en: "{reason} Your funds haven’t moved, apart from the network fee. Try again, and if it fails again, contact support.",
  },
  "tx.expired.body": {
    ru: "Транзакция не попала в блок вовремя и уже не пройдёт. Деньги на месте. Отправьте её заново.",
    en: "The transaction didn’t land in time and won’t go through now. Your funds haven’t moved. Send it again.",
  },
  "tx.sign.button": { ru: "Подписать в кошельке", en: "Sign in wallet" },

  "preview.title": { ru: "Что изменится", en: "What changes" },
  "preview.empty.body": {
    ru: "Введите сумму, чтобы увидеть, что изменится.",
    en: "Enter an amount to see what changes.",
  },
  "preview.before": { ru: "Было", en: "Before" },
  "preview.after": { ru: "Станет", en: "After" },
  "preview.row.netValue": { ru: "Капитал", en: "Net value" },
  "preview.row.headroom": { ru: "Запас хода", en: "Headroom" },
  "preview.row.debtLoad": { ru: "Загрузка займа Kamino", en: "Kamino debt load" },
  "preview.row.marginLevel": { ru: "Уровень маржи Phoenix", en: "Phoenix margin level" },
  "preview.row.debt": { ru: "Долг", en: "Debt" },
  "preview.row.yield": { ru: "Доход в год", en: "Yield per year" },
  "preview.row.fees": { ru: "Комиссии операции", en: "Fees for this operation" },
  "preview.risk.up": { ru: "Риск вырастет", en: "Risk goes up" },
  "preview.risk.down": { ru: "Риск снизится", en: "Risk goes down" },
  "preview.risk.same": { ru: "Риск не изменится", en: "Risk stays the same" },
  "preview.stale.body": {
    ru: "Цены сдвинулись. Обновите превью перед подписью.",
    en: "Prices have moved. Refresh the preview before signing.",
  },
  "preview.simulationFailed.body": {
    ru: "Проверка транзакции не прошла: {reason}. Подписывать нечего, деньги на месте. Измените параметры и проверьте снова.",
    en: "The transaction check failed: {reason}. There’s nothing to sign, and your funds haven’t moved. Change the parameters and check again.",
  },

  "error.title": { ru: "Не получилось", en: "That didn’t work" },
  "error.insufficientBalance": {
    ru: "Сумма больше доступного остатка. Уменьшите её.",
    en: "The amount is more than your available balance. Lower it.",
  },
  "error.slippageExceeded": {
    ru: "Цена ушла дальше допустимого проскальзывания, и транзакция не прошла. Деньги на месте. Обновите превью и попробуйте снова.",
    en: "The price moved past your slippage limit, so the transaction didn’t go through. Your funds haven’t moved. Refresh the preview and try again.",
  },
  "error.rpcUnavailable": {
    ru: "RPC не отвечает. Деньги на счёте это не затрагивает. Попробуйте позже или выберите другой RPC в настройках приложения.",
    en: "The RPC isn’t responding. This doesn’t affect your funds. Try again later, or pick another RPC in app settings.",
  },
  "error.venueStale": {
    ru: "Данные {venue} устарели, и программа не будет действовать по ним. Деньги на месте. Дождитесь обновления цен.",
    en: "{venue} data is out of date, so the program won’t act on it. Your funds haven’t moved. Wait for prices to update.",
  },
  "error.program.lendingLimit": {
    ru: "Программа отказала: после этой операции долг в Kamino был бы слишком близко к ликвидации. На счёте ничего не изменилось. Уменьшите сумму.",
    en: "The program refused: after this the Kamino debt would be too close to liquidation. Nothing changed in your account. Lower the amount.",
  },
  "error.program.tradingLimit": {
    ru: "Программа отказала: после этой операции уровень маржи на Phoenix был бы ниже минимума. На счёте ничего не изменилось. Уменьшите сумму.",
    en: "The program refused: after this the Phoenix margin level would be below its minimum. Nothing changed in your account. Lower the amount.",
  },
  "error.program.withdrawalPending": {
    ru: "С Phoenix уже идёт вывод, и он ещё не завершён: новая заявка заменила бы его. На счёте ничего не изменилось. Попробуйте позже.",
    en: "A Phoenix withdrawal is already under way and not finished: a new request would replace it. Nothing changed in your account. Try again later.",
  },
  "error.program.notOwner": {
    ru: "Этот кошелёк не владелец счёта, а действовать может только владелец. Подключите его кошелёк.",
    en: "This wallet doesn’t own the account, and only the owner can act. Connect the owner’s wallet.",
  },
  "error.program.venueNotOpen": {
    ru: "Эта площадка у счёта ещё не открыта. Сначала откройте её.",
    en: "The account hasn’t opened this venue yet. Open it first.",
  },
  "error.program.settingsNotDue": {
    ru: "Срок отложенного изменения ещё не наступил. Примените его позже.",
    en: "The pending change isn’t due yet. Apply it later.",
  },
  "error.unexpected": {
    ru: "Непредвиденная ошибка. Если транзакция не подтверждена, на счёте ничего не изменилось. Напишите в поддержку, код {code}.",
    en: "Unexpected error. If no transaction was confirmed, nothing changed in your account. Contact support with code {code}.",
  },
} satisfies Messages;
