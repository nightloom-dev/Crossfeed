import type { Messages } from "./message.js";

/** Words shared by every screen: buttons, navigation, generic states, transactions, errors. */
export const common = {
  "app.name": { ru: "Crossfeed", en: "Crossfeed" },
  "app.tagline": {
    ru: "Kamino держит ваш JLP и заём, Phoenix — хедж, и площадки не видят друг друга: рост цен ликвидирует хедж, когда у займа ещё полно запаса. Автопилот Crossfeed вовремя переносит USDC между ними.",
    en: "Kamino holds your JLP and its loan, Phoenix holds your hedge, and neither sees the other: a rally can liquidate the hedge while the loan has room to spare. Crossfeed’s autopilot moves USDC between them in time.",
  },

  "common.back.button": { ru: "Назад", en: "Back" },
  "common.cancel.button": { ru: "Отмена", en: "Cancel" },
  "common.close.button": { ru: "Закрыть", en: "Close" },
  "common.continue.button": { ru: "Продолжить", en: "Continue" },
  "common.backToOverview.button": { ru: "К обзору счёта", en: "Back to overview" },
  "common.solscan.short": { ru: "в Solscan", en: "on Solscan" },
  "common.solscan.button": { ru: "Транзакция в Solscan", en: "View transaction on Solscan" },
  "common.signature.label": { ru: "Подпись транзакции", en: "Transaction signature" },
  "common.testNetwork.note": {
    ru: "Транзакция прошла в тестовой сети Crossfeed, поэтому публичные обозреватели её не показывают.",
    en: "This transaction is on Crossfeed’s test network, so public explorers don’t show it.",
  },
  "common.updated.note": {
    ru: "Шапка выше уже показывает счёт после этой транзакции.",
    en: "The header above now shows the account after this transaction.",
  },
  "common.done.levels.note": {
    ru: "Ожидается после транзакции: загрузка займа на Kamino {load}, уровень маржи на Phoenix {margin}. «Здоровье площадок» на обзоре показывает их по данным сети.",
    en: "Expected after this transaction: Kamino debt load {load}, Phoenix margin level {margin}. Venue health on the overview shows them as read from the chain.",
  },
  "common.done.kamino.note": {
    ru: "Теперь загрузка займа на Kamino — {load}. Шапка выше уже показывает счёт после этой транзакции.",
    en: "Kamino debt load is now {load}. The header above shows the account after this transaction.",
  },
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
  "common.over": { ru: "больше {value}", en: "over {value}" },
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
  "nav.siteMap.label": { ru: "Карта сайта", en: "Site map" },
  "nav.check": { ru: "Проверка кошелька", en: "Wallet check" },
  "nav.checkTab": { ru: "Проверка", en: "Check" },
  "nav.crashTest": { ru: "Crash test", en: "Crash test" },
  "nav.example": { ru: "Пример счёта", en: "Example account" },
  "nav.exampleTab": { ru: "Пример", en: "Example" },
  "nav.mine": { ru: "Мой счёт", en: "My account" },
  "nav.mineTab": { ru: "Счёт", en: "Account" },
  "previewMode.title": { ru: "Превью", en: "Preview" },
  "previewMode.label": {
    ru: "Превью: программы ещё нет в основной сети Solana",
    en: "Preview: not live on Solana mainnet yet",
  },
  "previewMode.body": {
    ru: "Программы Crossfeed ещё нет в основной сети Solana. Всё, что вы создаёте и подписываете здесь, остаётся в тестовой сети и не двигает настоящие деньги.",
    en: "The Crossfeed program isn’t on Solana’s mainnet yet. What you create and sign here stays on a test network and moves no real money.",
  },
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
  "stepper.status.now": { ru: "Сейчас", en: "Now" },
  "stepper.status.waiting": { ru: "Ждём площадку", en: "Waiting for the venue" },
  "stepper.status.done": { ru: "Готово", en: "Done" },
  "stepper.status.failed": { ru: "Не прошёл", en: "Failed" },
  "stepper.retry.button": { ru: "Повторить шаг", en: "Retry step" },
  "stepper.resume.button": { ru: "Продолжить", en: "Resume" },
  "stepper.cancelRest.button": { ru: "Отменить остаток", en: "Cancel remaining steps" },
  "stepper.safe.note": {
    ru: "Если шаг не прошёл, подпишите его снова: ничего не выполнится дважды. После каждого шага счёт в безопасном состоянии.",
    en: "If a step fails, sign it again: nothing is done twice. After each step your account is in a safe state.",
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
  "tx.locked.note": {
    ru: "Чтобы что-то изменить, отклоните запрос в кошельке.",
    en: "To change anything, reject the request in your wallet.",
  },
  "tx.awaitingSignature.note": {
    ru: "Отменить подпись можно в кошельке.",
    en: "You can cancel the signature in your wallet.",
  },
  "tx.fee.note": {
    ru: "Комиссия сети: {fee}, меньше {bound}.",
    en: "Network fee: {fee}, under {bound}.",
  },
  "tx.failed.body": {
    ru: "{reason} Транзакция дошла до сети. Списана только её комиссия.",
    en: "{reason} The transaction reached the network. Only its fee was spent.",
  },
  "tx.expired.body": {
    ru: "Транзакция не попала в блок вовремя и уже не пройдёт. Деньги на месте. Отправьте её заново.",
    en: "The transaction didn’t land in time and won’t go through now. Your funds haven’t moved. Send it again.",
  },
  "tx.sign.button": { ru: "Подписать в кошельке", en: "Sign with your wallet" },

  "preview.title": { ru: "Что изменится", en: "What changes" },
  "preview.empty.body": {
    ru: "Введите сумму, чтобы увидеть, что изменится.",
    en: "Enter an amount to see what changes.",
  },
  "preview.invalid.body": {
    ru: "Исправьте сумму, чтобы увидеть, что изменится.",
    en: "Fix the amount to see what changes.",
  },
  "preview.before": { ru: "Было", en: "Before" },
  "preview.after": { ru: "Станет", en: "After" },
  "preview.row.netValue": { ru: "Капитал", en: "Net value" },
  "preview.row.headroom": { ru: "Запас хода", en: "Headroom" },
  "preview.row.debtLoad": { ru: "Загрузка займа Kamino", en: "Kamino debt load" },
  "preview.row.marginLevel": { ru: "Уровень маржи Phoenix", en: "Phoenix margin level" },
  "preview.row.debt": { ru: "Долг в Kamino", en: "Kamino debt" },
  "preview.row.collateral": { ru: "Залог в Kamino", en: "Kamino collateral" },
  "preview.row.margin": { ru: "Маржа на Phoenix", en: "Phoenix margin" },
  "preview.row.free": { ru: "Свободные USDC", en: "Free USDC" },
  "preview.row.yield": { ru: "Доход в год", en: "Yield per year" },
  "preview.row.fees": { ru: "Комиссии", en: "Fees" },
  "preview.fee.under": {
    ru: "комиссия сети в SOL, меньше {amount}",
    en: "network fee in SOL, under {amount}",
  },
  "preview.row.hedge": { ru: "Хедж, доля крипты в JLP", en: "Hedge, share of JLP’s crypto" },
  "preview.row.extra": {
    ru: "Шорты сверх крипты в JLP",
    en: "Shorts beyond JLP’s crypto",
  },
  "preview.row.short": {
    ru: "Шорт {asset}",
    en: "{asset} short",
  },
  "preview.none": {
    ru: "нет",
    en: "none",
  },
  "preview.hedge.under.body": {
    ru: "Новый JLP пока без хеджа: крипта внутри него двигает ваш капитал, пока вы не пересоберёте хедж. Это следующий шаг после подписи.",
    en: "The new JLP isn’t hedged yet: the crypto inside it moves your net value until you rebalance the hedge. That’s the next step after you sign.",
  },
  "preview.hedge.over.body": {
    ru: "После этого шорты на {extra} больше крипты в вашем JLP: эта часть теряет деньги на росте цен. Уменьшать шорт приложение пока не умеет; «Закрыть всё» закрывает их все.",
    en: "After this the shorts are {extra} larger than your JLP’s crypto: that part loses money when prices rise. The app can’t reduce a short yet; Close everything closes them all.",
  },
  "preview.hedge.better.body": {
    ru: "Ценовой риск снизится: хедж покроет {after} крипты в JLP, а сейчас {before}.",
    en: "Price risk goes down: the hedge covers {after} of JLP’s crypto, up from {before}.",
  },
  "preview.risk.up": { ru: "Риск ликвидации вырастет", en: "Liquidation risk goes up" },
  "preview.risk.cut": {
    ru: "Запас на росте сузится: после +{move} автопилот начнёт закрывать часть хеджа. Ликвидации там нет.",
    en: "Headroom on a rise shrinks: past +{move} the autopilot starts closing part of the hedge. Nothing is liquidated there.",
  },
  "preview.legend.cut": {
    ru: "○ — место, где автопилот начинает закрывать часть хеджа: ликвидации там нет; ● — ликвидация.",
    en: "○ marks where the autopilot starts closing part of the hedge: nothing is liquidated there; ● marks liquidation.",
  },
  "preview.legend.liquidation": {
    ru: "● — ликвидация.",
    en: "● marks liquidation.",
  },
  "preview.risk.thin.rise": {
    ru: "Риск ликвидации вырастет сильно: после этого перекладывания денег хватит только на рост на {move}. Крипта может пройти столько за день.",
    en: "Liquidation risk goes up sharply: after this, moving money covers a rise of only {move}. Crypto can move that much in a day.",
  },
  "preview.risk.thin.fall": {
    ru: "Риск ликвидации вырастет сильно: после этого перекладывания денег хватит только на падение на {move}. Крипта может пройти столько за день.",
    en: "Liquidation risk goes up sharply: after this, moving money covers a fall of only {move}. Crypto can move that much in a day.",
  },
  "preview.risk.thin.rise.cut": {
    ru: "После этого уже рост на {move} заставит автопилот закрывать часть хеджа. Ликвидации нет, но эта часть JLP останется без хеджа. Крипта может пройти столько за день.",
    en: "After this, a rise of only {move} makes the autopilot start closing part of the hedge. Nothing is liquidated, but that part of your JLP is no longer hedged. Crypto can move that much in a day.",
  },
  "preview.risk.thin.fall.cut": {
    ru: "После этого уже падение на {move} заставит автопилот закрывать часть хеджа. Ликвидации нет, но эта часть JLP останется без хеджа. Крипта может пройти столько за день.",
    en: "After this, a fall of only {move} makes the autopilot start closing part of the hedge. Nothing is liquidated, but that part of your JLP is no longer hedged. Crypto can move that much in a day.",
  },
  "preview.risk.off.rise": {
    ru: "С выключенным автопилотом Phoenix ликвидирует хедж, если крипта вырастет на {move}.",
    en: "With the autopilot off, Phoenix liquidates the hedge if crypto rises {move}.",
  },
  "preview.risk.off.fall": {
    ru: "С выключенным автопилотом Kamino ликвидирует заём, если крипта упадёт на {move}.",
    en: "With the autopilot off, Kamino liquidates the loan if crypto falls {move}.",
  },
  "preview.risk.warnOnly.rise": {
    ru: "В режиме «Только предупреждать» деньги за вас никто не переносит: если крипта вырастет на {move}, а вы ничего не сделаете, Phoenix ликвидирует хедж.",
    en: "In Warn only nothing moves money for you: if crypto rises {move} and you don’t act, Phoenix liquidates the hedge.",
  },
  "preview.risk.warnOnly.fall": {
    ru: "В режиме «Только предупреждать» деньги за вас никто не переносит: если крипта упадёт на {move}, а вы ничего не сделаете, Kamino ликвидирует заём.",
    en: "In Warn only nothing moves money for you: if crypto falls {move} and you don’t act, Kamino liquidates the loan.",
  },
  "preview.risk.day.note": {
    ru: "Крипта может пройти столько за день.",
    en: "Crypto can move that much in a day.",
  },
  "preview.risk.slight": {
    ru: "Риск ликвидации вырастет немного: счёт останется в пределах настроек автопилота",
    en: "Liquidation risk goes up slightly: the account stays within the autopilot’s settings",
  },
  "preview.risk.down": { ru: "Риск ликвидации снизится", en: "Liquidation risk goes down" },
  "preview.risk.same": {
    ru: "Риск ликвидации не изменится",
    en: "Liquidation risk stays the same",
  },
  "preview.risk.sooner": {
    ru: "Запас хода не изменится, а автопилот будет действовать раньше",
    en: "Headroom doesn’t change, and the autopilot acts sooner",
  },
  "preview.unchanged": { ru: "Без изменений", en: "Unchanged" },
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
  "error.wrongWallet": {
    ru: "Кошелёк сейчас не тот: это делает владелец счёта. Переключитесь в кошельке на него и попробуйте снова: ничего не изменилось.",
    en: "The wallet connected now isn’t this account’s owner, who signs this. Switch back to it in your wallet and try again: nothing has changed.",
  },
  "error.notEnoughSol": {
    ru: "На кошельке не хватает SOL на комиссию сети и ренту этого шага. Пополните его немного и попробуйте снова: ничего не изменилось.",
    en: "Your wallet doesn’t have enough SOL for this step’s network fee and rent. Add a little SOL to it and try again: nothing has changed.",
  },
  "error.outcomeUnknown": {
    ru: "Solana перестала отвечать уже после отправки, поэтому неизвестно, прошла ли транзакция. Проверьте её на Solscan, прежде чем подписывать снова.",
    en: "Solana stopped answering after the transaction was sent, so it isn’t known whether it went through. Check it on Solscan before you sign again.",
  },
  "error.rpcUnavailable": {
    ru: "Solana не отвечает. Деньги на счёте это не затрагивает. Попробуйте через минуту.",
    en: "Solana isn’t answering. This doesn’t affect your funds. Try again in a minute.",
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
    ru: "Не прошло, и на счёте ничего не изменилось. Попробуйте ещё раз. Если снова не выйдет, пришлите нам код ниже.",
    en: "This didn’t go through, and nothing changed in your account. Try again. If it fails again, send us the code below.",
  },
  "error.unexpected.landed": {
    ru: "Транзакция дошла до сети, но не прошла: на счёте ничего не изменилось, списана только комиссия сети. Попробуйте ещё раз. Если снова не выйдет, пришлите нам код ниже.",
    en: "The transaction reached the network but didn’t go through: nothing changed in your account apart from the network fee. Try again. If it fails again, send us the code below.",
  },
  "error.venue.liquidity": {
    ru: "У {venue} сейчас не хватает свободных токенов на эту операцию. На счёте ничего не изменилось. Уменьшите сумму или попробуйте позже.",
    en: "{venue} doesn’t have enough of this token free for this right now. Nothing changed in your account. Lower the amount, or try later.",
  },
  "error.venue.limit": {
    ru: "У {venue} исчерпан лимит по этому токену. На счёте ничего не изменилось. Уменьшите сумму или попробуйте позже.",
    en: "{venue} has reached its limit for this token. Nothing changed in your account. Lower the amount, or try later.",
  },
  "tx.code.label": { ru: "Код", en: "Code" },
  "tx.details.label": { ru: "Что ответила сеть", en: "What the network said" },
  "tx.report.button": { ru: "Сообщить о проблеме", en: "Report a problem" },
} satisfies Messages;
