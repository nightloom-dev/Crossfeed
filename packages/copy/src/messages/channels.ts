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
    ru: "Бот пришлёт сообщения, которые получил бы владелец счёта 5–6 февраля 2026 года: каждое действие автопилота в тот день.",
    en: "The bot sends the messages an owner would have got on February 5–6, 2026: each action of the autopilot on those days.",
  },
  "notify.telegram.button": { ru: "Открыть в Telegram", en: "Open in Telegram" },
  "notify.telegram.status.note": {
    ru: "Подключён ли бот, страница не видит: это знает только ваш чат. Нажмите «Открыть в Telegram» — бот ответит, следит ли он уже за счётом, а если нет, начнёт.",
    en: "This page can’t see your chat, so it can’t tell whether the bot is connected. Tap Open in Telegram: the bot answers whether it already follows this account, and starts if it doesn’t.",
  },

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
    ru: "В сети, которую читает этот бот, нет программы Crossfeed, поэтому сообщать не о чем.",
    en: "The Crossfeed program isn’t on the network this bot reads, so there is nothing to report.",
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
  "notify.message.noInstruction.title": {
    ru: "Автопилоту нужна ваша помощь",
    en: "The autopilot needs your help",
  },
  "notify.message.noInstruction.body": {
    ru: "Одна из площадок в опасности, и автопилот не может исправить это сам: ни перенос, ни сокращение по вашим настройкам не помогают. Пополните счёт или сократите позиции.",
    en: "A venue is at risk, and the autopilot can’t fix it alone: neither a transfer nor a reduction within your settings helps. Add funds or reduce positions.",
  },
  "notify.message.waiting.title": {
    ru: "Автопилот ждёт вывод с Phoenix",
    en: "The autopilot is waiting for a Phoenix withdrawal",
  },
  "notify.message.waiting.body": {
    ru: "Автопилоту нужно действие, но он ждёт выплату по своему прошлому выводу с Phoenix: она ещё в очереди. Когда выплата придёт, он продолжит. Если ждать не хотите, пополните счёт или сократите позиции сами.",
    en: "The autopilot needs to act, but it is waiting for the payout of its earlier Phoenix withdrawal, which is still in Phoenix’s queue. It goes on when the payout arrives. If you’d rather not wait, add funds or reduce positions yourself.",
  },
  "notify.message.broken.title": {
    ru: "Автопилот не может выполнить действие",
    en: "The autopilot can’t complete an action",
  },
  "notify.message.broken.body": {
    ru: "Площадка отклоняет транзакцию автопилота, и он повторяет попытки. Пока она не пройдёт, счёт остаётся как есть. Проверьте его: если риск растёт, пополните счёт или сократите позиции.",
    en: "A venue is refusing the autopilot’s transaction, and it keeps retrying. Until it goes through, the account stays as it is. Check it: if risk is rising, add funds or reduce positions.",
  },
  "notify.message.uncross.title": {
    ru: "Сокращение позиций на Phoenix задерживается",
    en: "Reducing positions on Phoenix is delayed",
  },
  "notify.message.uncross.body": {
    ru: "После резкого движения цены в книге заявок Phoenix остались заявки по старым ценам. Пока они там, сокращение не помещается в одну транзакцию автопилота. Бот Crossfeed убирает эти заявки, после этого автопилот сократит позиции.",
    en: "After a fast price move, Phoenix’s order book holds orders at old prices. While they are there, the autopilot’s reduction doesn’t fit in one transaction. Crossfeed’s bot is clearing these orders, and the autopilot reduces positions after that.",
  },
  "notify.message.uncross.note": {
    ru: "До тех пор позиции на Phoenix остаются как есть. «Закрыть всё» работает: оно само убирает эти заявки.",
    en: "Until then positions on Phoenix stay as they are. “Close everything” still works: it clears these orders itself.",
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
  "help.site.title": { ru: "Что показывает сайт", en: "What the site shows" },
  "help.closeWithoutUs.title": {
    ru: "Как закрыть всё без нашего сайта",
    en: "How to close everything without our website",
  },
  "help.report.title": { ru: "Если что-то не так", en: "If something goes wrong" },
  "help.report.code.body": {
    ru: "Если транзакция не прошла и страница показала код, откройте сообщение о проблеме на GitHub: приложите код и напишите, что вы делали. Ссылка «Сообщить о проблеме» под ошибкой заполнит код сама.",
    en: "If a transaction fails and the page shows a code, open an issue on GitHub with the code and what you were doing. The “Report a problem” link under the error fills in the code for you.",
  },
  "help.report.phrase.body": {
    ru: "Никому не сообщайте секретную фразу кошелька: Crossfeed никогда её не попросит, а issue на GitHub видят все.",
    en: "Never share your wallet’s secret phrase: Crossfeed will never ask for it, and issues on GitHub are public.",
  },
  "help.program.title": { ru: "Программа", en: "The program" },

  "help.lead.body": {
    ru: "Коротко о том, как устроен Crossfeed, чем вы рискуете и за что платите.",
    en: "How Crossfeed works, what you risk and what you pay, in short.",
  },
  "help.contents.label": { ru: "Разделы справки", en: "Help sections" },
  "help.howAutopilotWorks.watch.body": {
    ru: "Автопилот следит за двумя числами: уровнем маржи на Phoenix и загрузкой займа на Kamino. Для каждого вы задаёте коридор.",
    en: "The autopilot watches two numbers: your margin level on Phoenix and your debt load on Kamino. You set a band for each.",
  },
  "help.howAutopilotWorks.topUp.body": {
    ru: "Когда уровень маржи падает ниже минимума, автопилот занимает под залог на Kamino и добавляет маржу на Phoenix до цели.",
    en: "When the margin level falls below its minimum, the autopilot borrows against your Kamino collateral and adds margin on Phoenix, up to the target.",
  },
  "help.howAutopilotWorks.repay.body": {
    ru: "Когда загрузка займа поднимается выше триггера, автопилот забирает свободную маржу с Phoenix и гасит часть долга на Kamino до цели.",
    en: "When the debt load rises above its trigger, the autopilot takes spare margin from Phoenix and repays part of the Kamino debt, down to the target.",
  },
  "help.howAutopilotWorks.reduce.body": {
    ru: "Если перевода не хватает, автопилот сокращает позиции: наименьшую часть, которая возвращает площадку к цели. Новых позиций он не открывает.",
    en: "When moving money isn’t enough, the autopilot reduces positions: the smallest part that brings the venue back to its target. It never opens new ones.",
  },
  "help.howAutopilotWorks.program.body": {
    ru: "Правило записано в программе Crossfeed. Запустить его может любой бот, но что делать и на какую сумму, решает программа. Вывести деньги со счёта автопилот не может.",
    en: "The rule is written in the Crossfeed program. Any bot can trigger it, but the program decides what to do and how much. The autopilot can’t move money out of your account.",
  },
  "help.howAutopilotWorks.modes.body": {
    ru: "В режиме «Только предупреждать» автопилот говорит, что сделал бы, а действуете вы. Изменение, которое ослабляет защиту, вступает в силу с задержкой, и до этого его можно отменить.",
    en: "In “Warn only” the autopilot tells you what it would do, and you act yourself. A change that weakens protection takes effect after a delay, and you can cancel it until then.",
  },
  "help.fees.own.body": {
    ru: "Программа Crossfeed не берёт своей комиссии.",
    en: "The Crossfeed program charges no fee of its own.",
  },
  "help.fees.network.body": {
    ru: "Каждая транзакция, которую вы подписываете, стоит комиссию сети Solana. Она показана до подписи.",
    en: "Each transaction you sign costs a Solana network fee. You see it before you sign.",
  },
  "help.fees.autopilot.body": {
    ru: "За транзакции автопилота комиссию сети платит бот, который его запустил. Со счёта ему ничего не уходит.",
    en: "The bot that triggers the autopilot pays the network fee for its transactions. Nothing leaves your account to it.",
  },
  "help.fees.venues.body": {
    ru: "Kamino берёт процент по займу и может взять комиссию при его выдаче. На Phoenix вы платите торговые комиссии, а фандинг по позициям бывает расходом или доходом. Вывод, который ждёт в очереди Phoenix, стоит комиссию.",
    en: "Kamino charges interest on the loan and can charge a fee when you borrow. On Phoenix you pay trading fees, and funding on positions can be a cost or income. A withdrawal that waits in Phoenix’s queue costs a fee.",
  },
  "help.fees.rent.body": {
    ru: "При создании счёта сеть удерживает немного SOL как ренту. Экран создания показывает сумму до подписи.",
    en: "Creating the account locks some SOL as Solana rent. The creation screen shows the amount before you sign.",
  },
  "help.site.check.body": {
    ru: "Проверка кошелька читает из сети ваши настоящие позиции на Kamino и Phoenix. Подпись для неё не нужна.",
    en: "The wallet check reads your real positions on Kamino and Phoenix from the chain. It needs no signature.",
  },
  "help.site.model.body": {
    ru: "Пример счёта и crash test считает модель. Это не настоящие деньги.",
    en: "The example account and the crash test are a model’s calculation, not real money.",
  },
  "help.closeWithoutUs.tool.body": {
    ru: "В репозитории, в папке scripts/close-all, лежит программа для командной строки. Она закрывает всё с вашего компьютера: позиции, маржу, долг и залог, и возвращает деньги на ваш кошелёк.",
    en: "The repository’s folder scripts/close-all holds a command-line tool. It closes everything from your computer: positions, margin, debt and collateral, and returns the money to your wallet.",
  },
  "help.closeWithoutUs.commands.body": {
    ru: "Команда plan показывает, что лежит на счёте, и ничего не отправляет. Команда run закрывает всё на счёте и перед каждой транзакцией спрашивает подтверждение. Её можно остановить в любой момент: счёт останется целым, а следующий запуск продолжит с того же места.",
    en: "Its plan command shows what the account holds and sends nothing. Its run command closes everything on the account and asks before each transaction. You can stop it at any point: the account stays whole, and the next run goes on from there.",
  },
  "help.closeWithoutUs.needs.body": {
    ru: "Ей нужны Node.js, RPC Solana и файл ключа вашего кошелька; наши серверы не участвуют. С Ledger она не работает, а у браузерного кошелька файла ключа нет: экспорт приватного ключа в файл рискован. Делайте это только на компьютере, которому доверяете, и удалите файл после закрытия.",
    en: "It needs Node.js, a Solana RPC and your wallet’s keypair file; no server of ours is involved. It doesn’t work with a Ledger, and a browser wallet has no keypair file: exporting your private key to a file is risky. Do it only on a computer you trust, and delete the file once closing is done.",
  },
  "help.program.address.body": {
    ru: "Программа Crossfeed работает в основной сети Solana по этому адресу. Перед подписью проверьте, что кошелёк называет именно его.",
    en: "The Crossfeed program runs on Solana’s mainnet at this address. Before you sign, check that your wallet names it.",
  },
  "help.program.solscan.link": {
    ru: "Программа на Solscan",
    en: "The program on Solscan",
  },
  "help.program.upgrade.body": {
    ru: "Обновить программу может один ключ, который хранит команда Crossfeed. Solscan показывает его в поле «Upgrade Authority».",
    en: "One key, held by the Crossfeed team, can upgrade the program. Solscan shows it as the program’s upgrade authority.",
  },
  "help.program.code.body": {
    ru: "Программа, её тесты и этот сайт лежат в одном открытом репозитории. Внешнего аудита программы не было.",
    en: "The program, its tests and this site are in one public repository. The program has had no outside audit.",
  },
  "help.program.tests.body": {
    ru: "При каждом изменении кода сборку программы для Solana запускают на копии основной сети рядом с настоящими программами Kamino и Phoenix: от создания счёта, займа и шорта до доплаты автопилота после роста и возврата всего на кошелёк владельца.",
    en: "On every change to the code, the program’s Solana build runs on a copy of mainnet beside Kamino’s and Phoenix’s own programs: from creating an account, borrowing and shorting, to the autopilot topping up Phoenix after a rally and everything coming back to the owner’s wallet.",
  },
  "help.program.nightly.body": {
    ru: "Каждую ночь копию снимают с основной сети заново, а длинные серии случайных инструкций после каждого шага проверяют те инварианты программы, которые видны тесту. Как запустить эти тесты, сказано в репозитории.",
    en: "Each night the copy is taken from mainnet afresh, and long runs of random instructions check, after each step, the program’s invariants that a test can see. How to run these tests is in the repository.",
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
  "disclosure.hedgeDrift": {
    ru: "Состав JLP меняется, и хедж со временем расходится с ним. Обзор показывает, какую долю крипты JLP он покрывает, а «Пересобрать хедж» добавляет недостающие шорты. Сам Crossfeed хедж не увеличивает.",
    en: "JLP’s mix changes, so the hedge drifts over time. The overview shows how much of JLP’s crypto it covers, and Rebalance hedge adds the shorts it lacks. Crossfeed never grows the hedge on its own.",
  },
  "disclosure.upgrades": {
    ru: "Программу может обновить один ключ команды, сразу и без задержки. Обновление может изменить то, что программа делает с вашими позициями, поэтому вы доверяете владельцу этого ключа.",
    en: "One team key can upgrade the program at once, with no delay. An upgrade can change what the program does with your positions, so you trust that key’s holder.",
  },
} satisfies Messages;
