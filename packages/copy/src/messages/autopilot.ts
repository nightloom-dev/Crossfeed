import type { Messages } from "./message.js";

/**
 * The autopilot: modes, settings, pending changes, and the explanation of every
 * action. The action texts serve the history, the notifications and the previews
 * alike (`ballast-plan.md`, 6.4), so each action has a title (what), a reason (why),
 * and shares the result and cost lines.
 */
export const autopilot = {
  "autopilot.title": { ru: "Автопилот", en: "Autopilot" },
  "autopilot.mode.label": { ru: "Режим", en: "Mode" },
  "autopilot.mode.protect": { ru: "Защищать", en: "Protect" },
  "autopilot.mode.protect.description": {
    ru: "Автопилот сам переносит деньги между площадками и при необходимости сокращает позиции. Вывести деньги со счёта он не может.",
    en: "The autopilot moves money between venues and reduces positions when needed. It can’t move money out of your account.",
  },
  "autopilot.mode.warnOnly": { ru: "Только предупреждать", en: "Warn only" },
  "autopilot.mode.warnOnly.description": {
    ru: "Автопилот ничего не делает сам, а сообщает, что сделал бы. Действовать будете вы.",
    en: "The autopilot doesn’t act on its own; it tells you what it would do. You act yourself.",
  },
  "autopilot.mode.off": { ru: "Выключен", en: "Off" },
  "autopilot.mode.off.description": {
    ru: "Ни действий, ни предупреждений. Площадки ликвидируют позиции по своим правилам.",
    en: "No actions and no warnings. Each venue liquidates by its own rules.",
  },
  "autopilot.mode.inForce": { ru: "Действует", en: "In force" },
  "autopilot.mode.draft": { ru: "Выбран, не подписан", en: "Selected, not signed yet" },
  "autopilot.thresholds.title": { ru: "Когда автопилот действует", en: "When the autopilot acts" },
  "autopilot.thresholds.margin.protect.note": {
    ru: "Когда уровень маржи на Phoenix ниже {min}, занимает в Kamino и доливает маржу до {target}.",
    en: "When Phoenix margin level falls below {min}, borrows on Kamino and tops it up to {target}.",
  },
  "autopilot.thresholds.debt.protect.note": {
    ru: "Когда загрузка займа в Kamino выше {trigger}, гасит его до {target} свободной маржой с Phoenix.",
    en: "When Kamino debt load goes above {trigger}, repays the loan down to {target} with spare Phoenix margin.",
  },
  "autopilot.thresholds.excess.protect.note": {
    ru: "Когда уровень маржи на Phoenix выше {max}, возвращает излишек в Kamino.",
    en: "When Phoenix margin level goes above {max}, returns the excess to Kamino.",
  },
  "autopilot.thresholds.cap.protect.note": {
    ru: "Никогда не занимает больше загрузки займа {load} — это ваш потолок займа: дальше сокращает позиции.",
    en: "Never borrows past debt load {load}, your borrow cap; it reduces positions instead.",
  },
  "autopilot.thresholds.cap.trigger.note": {
    ru: "Никогда не занимает выше загрузки займа {trigger}: там он, наоборот, начинает гасить заём, так что ваш потолок займа (загрузка {load}) не достигается.",
    en: "Never borrows past debt load {trigger}: there it starts repaying instead, so your borrow cap (debt load {load}) is never reached.",
  },
  "autopilot.thresholds.cap.hedge.note": {
    ru: "На маржу Phoenix занимает не дальше загрузки займа {load} — это ваш потолок займа. Дальше закрывает часть хеджа.",
    en: "For Phoenix margin it borrows up to debt load {load}, your borrow cap. Past it, it closes part of the hedge instead.",
  },
  "autopilot.thresholds.cap.below.note": {
    ru: "Ваш потолок займа — загрузка {load}: ниже цели долга ({target}) и ниже значения Hedged JLP по умолчанию. После {load} автопилот не занимает на маржу Phoenix, а закрывает часть хеджа.",
    en: "Your borrow cap is debt load {load}: below your debt target ({target}) and below the Hedged JLP default. Past {load} the autopilot closes part of the hedge instead of borrowing for Phoenix margin.",
  },
  "autopilot.thresholds.margin.warnOnly.note": {
    ru: "Предупреждает, когда уровень маржи на Phoenix ниже {min}.",
    en: "Warns you when Phoenix margin falls below {min}.",
  },
  "autopilot.thresholds.debt.warnOnly.note": {
    ru: "Предупреждает, когда загрузка займа в Kamino выше {trigger}.",
    en: "Warns you when Kamino debt load goes above {trigger}.",
  },
  "autopilot.thresholds.act.warnOnly.note": {
    ru: "Сам деньги не двигает: по предупреждению действуете вы.",
    en: "It doesn’t move money itself: you act on its warning.",
  },
  "autopilot.card.settings.button": { ru: "Настройки", en: "Settings" },
  "autopilot.card.history.button": { ru: "Что он делал", en: "What it has done" },
  "autopilot.card.last.label": {
    ru: "Последнее действие",
    en: "Last action",
  },
  "autopilot.card.last.value": {
    ru: "{day}, {time} · {action}",
    en: "{day}, {time} · {action}",
  },
  "autopilot.card.last.none": {
    ru: "Действий пока не было.",
    en: "No actions yet.",
  },
  "autopilot.card.history.body": {
    ru: "Каждый перенос денег, с причиной и транзакцией.",
    en: "Every move of money, with its reason and its transaction.",
  },
  "autopilot.card.history.link": { ru: "Открыть историю", en: "Open its history" },
  "autopilot.warnOnly.telegram.note": {
    ru: "Предупреждения приходят только в Telegram: без бота их никто не увидит, а деньги за вас никто не переведёт. Откройте бота: он ответит, следит ли за этим счётом.",
    en: "Warnings come only by Telegram: without the bot no one sees them, and nothing moves money for you. Open the bot: it answers whether it follows this account.",
  },
  "autopilot.warnOnly.bot.label": {
    ru: "Бот ответил, что следит за этим счётом",
    en: "The bot answered that it follows this account",
  },
  "autopilot.warnOnly.bot.unavailable": {
    ru: "Сначала проверьте бота.",
    en: "Confirm the bot first.",
  },
  "autopilot.thresholds.off.note": {
    ru: "Автопилот выключен: не следит за счётом и не действует. Пороги ниже заработают, когда режим сменится.",
    en: "The autopilot is off: it neither watches nor acts. The thresholds below apply once the mode changes.",
  },
  "autopilot.settings.all.label": {
    ru: "Показать все значения",
    en: "Show all values",
  },
  "autopilot.example.note": {
    ru: "Это пример: менять здесь нечего. На своём счёте режим меняется на этом экране, а ослабление защиты вступает в силу через {delay}.",
    en: "This is an example: there is nothing to change here. On your own account you change the mode on this screen, and a change that weakens protection takes effect in {delay}.",
  },
  "autopilot.lastCheck": { ru: "Последняя проверка: {ago}", en: "Last check: {ago}" },
  "autopilot.lastAction": { ru: "Последнее действие: {ago}", en: "Last action: {ago}" },
  "autopilot.noActions": { ru: "Пока ничего не делал", en: "No actions yet" },
  "autopilot.idle.body": {
    ru: "Делать сейчас нечего: обе площадки в пределах его настроек.",
    en: "Nothing to do now: both venues are within its settings.",
  },
  "autopilot.actingNow.label": { ru: "Сейчас", en: "Acting now" },
  "autopilot.manage.button": { ru: "Режим и настройки", en: "Mode and settings" },
  "autopilot.botDown.body": {
    ru: "Бот Crossfeed сейчас не отвечает. Запустить защиту может любой бот, но если других нет, автопилот не сработает, пока наш бот не вернётся.",
    en: "Crossfeed’s bot isn’t responding. Any bot can trigger protection, but if none does, the autopilot won’t act until ours is back.",
  },

  "autopilot.settings.title": { ru: "Настройки", en: "Settings" },
  "autopilot.settings.default": {
    ru: "По умолчанию: {value}",
    en: "Default: {value}",
  },
  "autopilot.settings.reset.button": {
    ru: "Вернуть значения Hedged JLP",
    en: "Reset to Hedged JLP defaults",
  },
  "autopilot.settings.defaults.note": {
    ru: "Значения по умолчанию подобраны на модели по истории цен 2024–2026: в ней ни одно 30-дневное окно не дошло до ликвидации.",
    en: "The defaults were chosen on a model replaying 2024–2026 prices: in it, no 30-day window reached liquidation.",
  },
  "autopilot.settings.marginBand.label": {
    ru: "Коридор маржи на Phoenix",
    en: "Phoenix margin band",
  },
  "autopilot.settings.marginBand.hint": {
    ru: "Минимум, цель и максимум уровня маржи. Ниже минимума автопилот доливает маржу до цели, выше максимума возвращает излишек в Kamino.",
    en: "Minimum, target and maximum margin level. Below the minimum the autopilot tops margin up to the target; above the maximum it returns the excess to Kamino.",
  },
  "autopilot.settings.min.label": { ru: "Минимум", en: "Minimum" },
  "autopilot.settings.target.label": { ru: "Цель", en: "Target" },
  "autopilot.settings.max.label": { ru: "Максимум", en: "Maximum" },
  "autopilot.settings.trigger.label": { ru: "Триггер", en: "Trigger" },
  "autopilot.settings.debtBand.label": { ru: "Коридор займа в Kamino", en: "Kamino debt band" },
  "autopilot.settings.debtBand.hint": {
    ru: "В процентах от долга, при котором Kamino ликвидирует (100\u00a0% — ликвидация). Когда загрузка займа выше триггера, автопилот гасит долг до цели.",
    en: "As a share of the debt at which Kamino liquidates (100% is liquidation). When debt load goes above the trigger, the autopilot repays debt down to the target.",
  },
  "autopilot.settings.borrowCap.label": { ru: "Потолок займа", en: "Borrow cap" },
  "autopilot.settings.borrowCap.value": {
    ru: "{ltv} LTV (загрузка займа {load})",
    en: "{ltv} LTV (debt load {load})",
  },
  "autopilot.settings.borrowCap.hint": {
    ru: "В процентах от стоимости залога (LTV), а не от предела Kamino. Выше этой доли автопилот не займёт даже ради защиты: вместо этого сократит позиции.",
    en: "As a share of the collateral’s value (LTV), not of Kamino’s limit. The autopilot never borrows above it, even to protect you; it reduces positions instead.",
  },
  "autopilot.settings.borrowCap.load": {
    ru: "Это загрузка займа {load}.",
    en: "That is debt load {load}.",
  },
  "autopilot.settings.borrowCap.aboveTrigger": {
    ru: "Это загрузка займа {load}, выше порога погашения ({trigger}): граница — сам порог.",
    en: "That is debt load {load}, above the repay trigger ({trigger}): the trigger is the limit.",
  },
  "autopilot.settings.borrowCap.belowTarget": {
    ru: "Это загрузка займа {load}, ниже вашей цели долга ({target}): после {load} автопилот не занимает на маржу Phoenix, а закрывает часть хеджа.",
    en: "That is debt load {load}, below your debt target ({target}): past {load} the autopilot closes part of the hedge instead of borrowing for Phoenix margin.",
  },
  "autopilot.settings.returnThreshold.label": { ru: "Порог возврата", en: "Return threshold" },
  "autopilot.settings.returnThreshold.hint": {
    ru: "Излишек меньше этой суммы остаётся на Phoenix: каждый вывод стоит транзакций, а через очередь Phoenix — ещё и комиссии.",
    en: "Excess below this amount stays on Phoenix: every withdrawal costs transactions, plus a fee if it goes through Phoenix’s queue.",
  },
  "autopilot.settings.slippage.label": {
    ru: "Максимальное проскальзывание",
    en: "Maximum slippage",
  },
  "autopilot.settings.slippage.hint": {
    ru: "Сколько можно потерять на автоматическом закрытии позиций или продаже залога. Не больше {max}.",
    en: "How much automatic position closes or collateral sales may lose. At most {max}.",
  },
  "autopilot.settings.order.label": { ru: "Что сокращать сначала", en: "What to reduce first" },
  "autopilot.settings.order.hint": {
    ru: "Когда переноса не хватает. «Сначала хедж»: весь JLP остаётся, но счёт начинает двигаться вместе с криптой. «Сначала залог»: хедж остаётся, но часть JLP продаётся с проскальзыванием, и доход ниже.",
    en: "When a transfer isn’t enough. Hedge first: you keep all the JLP, but the account starts moving with crypto. Collateral first: you stay hedged, but part of the JLP is sold with slippage, and you earn less.",
  },
  "autopilot.settings.order.hedgeFirst": { ru: "Сначала хедж", en: "Hedge first" },
  "autopilot.settings.order.collateralFirst": { ru: "Сначала залог", en: "Collateral first" },
  "autopilot.settings.save.button": { ru: "Сохранить", en: "Save" },
  "autopilot.settings.sign.button": { ru: "Сохранить новые пороги", en: "Save the new thresholds" },
  "autopilot.mode.switch.button": { ru: "Переключить на «{mode}»", en: "Switch to {mode}" },
  "autopilot.mode.off.switch.button": { ru: "Выключить автопилот", en: "Switch off the autopilot" },
  "autopilot.settings.edit.title": { ru: "Изменить настройки", en: "Change the settings" },
  "autopilot.settings.edit.button": { ru: "Изменить настройки", en: "Edit settings" },
  "autopilot.settings.edit.body": {
    ru: "Значения, которые сейчас в силе. Поменяйте нужные: ниже появится, что изменится и когда. Значения по умолчанию — стратегии Hedged JLP.",
    en: "These are the values in force. Change the ones you need: what changes, and when, shows below. The defaults are the Hedged JLP strategy’s.",
  },
  "autopilot.settings.edit.pending.note": {
    ru: "Одно изменение уже ждёт своего срока. Отмените его или дождитесь, прежде чем менять настройки снова.",
    en: "One change is already waiting for its time. Cancel it or wait for it before changing the settings again.",
  },
  "autopilot.settings.invalid.number": {
    ru: "Введите число, не больше двух знаков после запятой.",
    en: "Enter a number with at most two decimal places.",
  },
  "autopilot.settings.invalid.empty": {
    ru: "Введите число.",
    en: "Enter a number.",
  },
  "autopilot.settings.fix.note": {
    ru: "Сначала исправьте отмеченные значения.",
    en: "Fix the marked values first.",
  },
  "autopilot.settings.immediate.body": {
    ru: "Вступит в силу сразу: защита станет строже.",
    en: "Takes effect right away: protection gets stricter.",
  },
  "autopilot.settings.delayed.body": {
    ru: "Вступит в силу через {delay}: защита станет слабее. До этого действуют прежние настройки, и изменение можно отменить.",
    en: "Takes effect in {delay}: protection gets weaker. Until then the current settings apply, and you can cancel the change.",
  },
  "autopilot.scheduled.note": {
    ru: "Запланировано: {change}. Вступит в силу в {time}, через {delay}.",
    en: "Scheduled: {change}. Takes effect at {time}, in {delay}.",
  },
  "autopilot.scheduled.body": {
    ru: "До этого действуют прежние настройки. Пока срок не наступил, изменение можно отменить на экране автопилота.",
    en: "Until then the current settings apply. Until it takes effect, you can cancel it on the autopilot screen.",
  },
  "autopilot.scheduled.button": {
    ru: "К автопилоту",
    en: "Back to autopilot",
  },
  "autopilot.settings.preview.empty": {
    ru: "Измените значение — здесь появится, что изменится, и кнопка сохранения.",
    en: "Change a value: what it changes and the button to save it appear here.",
  },
  "autopilot.settings.whyDelay.body": {
    ru: "Так случайное или чужое ослабление защиты не сработает посреди обвала незаметно.",
    en: "This way an accidental or malicious weakening can’t take effect unnoticed in the middle of a crash.",
  },
  "autopilot.settings.invalid.marginOrder": {
    ru: "Минимум должен быть меньше цели, а цель — меньше максимума.",
    en: "The minimum must be below the target, and the target below the maximum.",
  },
  "autopilot.settings.invalid.marginPair": {
    ru: "Минимум ({min}) должен быть меньше цели ({target}).",
    en: "The minimum ({min}) must be below the target ({target}).",
  },
  "autopilot.settings.invalid.marginTop": {
    ru: "Цель ({target}) должна быть меньше максимума ({max}).",
    en: "The target ({target}) must be below the maximum ({max}).",
  },
  "autopilot.settings.invalid.marginMin": {
    ru: "Минимум должен быть больше 100\u00a0%: при 100\u00a0% Phoenix ликвидирует.",
    en: "The minimum must be above 100%: Phoenix liquidates at 100%.",
  },
  "autopilot.settings.invalid.debtOrder": {
    ru: "Цель должна быть меньше триггера, а триггер — меньше 100\u00a0%.",
    en: "The target must be below the trigger, and the trigger below 100%.",
  },
  "autopilot.settings.invalid.debtPair": {
    ru: "Цель ({target}) должна быть меньше триггера ({trigger}).",
    en: "The target ({target}) must be below the trigger ({trigger}).",
  },
  "autopilot.settings.invalid.borrowCap": {
    ru: "Потолок займа должен быть больше 0\u00a0% и меньше 100\u00a0%.",
    en: "The borrow cap must be above 0% and below 100%.",
  },
  "autopilot.settings.invalid.slippage": {
    ru: "Проскальзывание — не больше {max}.",
    en: "Slippage can’t be more than {max}.",
  },
  "autopilot.settings.invalid.threshold": {
    ru: "Порог не может быть отрицательным.",
    en: "The threshold can’t be negative.",
  },

  "autopilot.pending.title": { ru: "Отложенное изменение", en: "Pending change" },
  "autopilot.pending.body": {
    ru: "{change}. Вступит в силу через {remaining}, в {time}.",
    en: "{change}. Takes effect in {remaining}, at {time}.",
  },
  "autopilot.pending.cancel.button": { ru: "Отменить изменение", en: "Cancel change" },
  "autopilot.pending.cancelled.body": {
    ru: "Изменение отменено. Действуют прежние настройки.",
    en: "Change cancelled. The current settings stay.",
  },
  "autopilot.pending.applied.body": {
    ru: "Изменение вступило в силу: {change}.",
    en: "The change has taken effect: {change}.",
  },
  "autopilot.pending.due.body": {
    ru: "Срок наступил. Применить изменение можете и вы сами.",
    en: "It’s due. You can also apply the change yourself.",
  },
  "autopilot.pending.apply.button": { ru: "Применить", en: "Apply" },
  "autopilot.change.mode": { ru: "Режим «{from}» → «{to}»", en: "Mode “{from}” → “{to}”" },
  "autopilot.change.settings": { ru: "Новые пороги автопилота", en: "New autopilot thresholds" },
  "autopilot.change.min.label": { ru: "Минимум маржи на Phoenix", en: "Phoenix margin minimum" },
  "autopilot.change.target.label": { ru: "Цель маржи на Phoenix", en: "Phoenix margin target" },
  "autopilot.change.max.label": { ru: "Максимум маржи на Phoenix", en: "Phoenix margin maximum" },
  "autopilot.change.debtTarget.label": {
    ru: "Цель загрузки займа в Kamino",
    en: "Kamino debt load target",
  },
  "autopilot.change.trigger.label": {
    ru: "Триггер загрузки займа в Kamino",
    en: "Kamino debt load trigger",
  },
  "autopilot.change.min.sooner.note": {
    ru: "Автопилот будет доливать маржу на Phoenix раньше: ниже {to}, а не {from}. Чаще и меньшими суммами.",
    en: "The autopilot will top up Phoenix sooner: below {to} instead of {from}. More often, in smaller amounts.",
  },
  "autopilot.change.min.later.note": {
    ru: "Автопилот будет доливать маржу на Phoenix позже: только ниже {to}, а не {from}. Реже, но ближе к ликвидации.",
    en: "The autopilot will top up Phoenix later: only below {to} instead of {from}. Less often, closer to liquidation.",
  },
  "autopilot.change.trigger.sooner.note": {
    ru: "Автопилот будет гасить долг в Kamino раньше: выше {to}, а не {from}.",
    en: "The autopilot will repay the Kamino loan sooner: above {to} instead of {from}.",
  },
  "autopilot.change.trigger.later.note": {
    ru: "Автопилот будет гасить долг в Kamino позже: только выше {to}, а не {from}. Ближе к ликвидации.",
    en: "The autopilot will repay the Kamino loan later: only above {to} instead of {from}. Closer to liquidation.",
  },
  "autopilot.change.borrowCap.more.note": {
    ru: "Ради маржи автопилот сможет занять больше: до {to} стоимости залога, а не {from}.",
    en: "The autopilot may borrow more for margin: up to {to} of the collateral’s value instead of {from}.",
  },
  "autopilot.change.borrowCap.less.note": {
    ru: "Ради маржи автопилот займёт меньше: до {to} стоимости залога, а не {from}. Раньше перейдёт к сокращению позиций.",
    en: "The autopilot will borrow less for margin: up to {to} of the collateral’s value instead of {from}. It turns to reducing positions sooner.",
  },

  "autopilot.history.title": { ru: "Что делал автопилот", en: "What the autopilot did" },
  "autopilot.history.empty": {
    ru: "Автопилот пока ничего не делал. Он проверяет счёт постоянно и действует, только когда площадка выходит за пределы настроек.",
    en: "The autopilot hasn’t acted yet. It checks your account continuously and acts only when a venue leaves its settings.",
  },
  "autopilot.history.checks": {
    ru: "{count, plural, one {# проверка, действий не требовалось} few {# проверки, действий не требовалось} many {# проверок, действий не требовалось} other {# проверки, действий не требовалось}}",
    en: "{count, plural, one {# check, no action needed} other {# checks, no action needed}}",
  },
  "autopilot.history.tally": {
    ru: "{checks, plural, one {# проверка} few {# проверки} many {# проверок} other {# проверки}}, {actions, plural, one {# действие} few {# действия} many {# действий} other {# действия}}",
    en: "{checks, plural, one {# check} other {# checks}}, {actions, plural, one {# action} other {# actions}}",
  },
  "autopilot.history.why.label": { ru: "Почему", en: "Why" },
  "autopilot.history.result.label": { ru: "Результат", en: "Result" },
  "autopilot.history.cost.label": { ru: "Стоимость", en: "Cost" },
  "autopilot.history.by.ballast": {
    ru: "Запустил бот Crossfeed",
    en: "Triggered by Crossfeed’s bot",
  },
  "autopilot.history.by.other": {
    ru: "Запустил сторонний бот",
    en: "Triggered by a third-party bot",
  },
  "autopilot.history.by.note": {
    ru: "Запустить защиту может любой бот, но что делать, решает программа.",
    en: "Any bot can trigger protection, but the program decides what to do.",
  },

  "autopilot.action.topUpTrading.title": {
    ru: "Занял {amount} в Kamino и внёс на Phoenix",
    en: "Borrowed {amount} on Kamino and added it to Phoenix",
  },
  "autopilot.action.topUpTrading.why": {
    ru: "Уровень маржи на Phoenix упал до {level}, ниже минимума {min}.",
    en: "Phoenix margin level fell to {level}, below the {min} minimum.",
  },
  "autopilot.action.repayLending.title": {
    ru: "Вывел {amount} с Phoenix и погасил долг в Kamino",
    en: "Withdrew {amount} from Phoenix and repaid Kamino debt",
  },
  "autopilot.action.repayLending.why": {
    ru: "Загрузка займа в Kamino выросла до {load}, выше триггера {trigger}.",
    en: "Kamino debt load rose to {load}, above the {trigger} trigger.",
  },
  "autopilot.action.returnExcess.title": {
    ru: "Вернул излишек {amount} с Phoenix и погасил долг",
    en: "Returned {amount} of excess from Phoenix and repaid debt",
  },
  "autopilot.action.returnExcess.why": {
    ru: "Уровень маржи на Phoenix — {level}, выше максимума {max}. Лишняя маржа не приносит дохода.",
    en: "Phoenix margin level is {level}, above the {max} maximum. Excess margin earns nothing.",
  },
  "autopilot.action.reduceTrading.title": {
    ru: "Закрыл {fraction} каждой позиции на Phoenix",
    en: "Closed {fraction} of each Phoenix position",
  },
  "autopilot.action.reduceTrading.why.margin": {
    ru: "Уровень маржи упал до {level}, а занять в Kamino больше нельзя: {reason}.",
    en: "Margin level fell to {level}, and Kamino can’t lend more: {reason}.",
  },
  "autopilot.action.reduceTrading.why.debt": {
    ru: "Загрузка займа выросла до {load}, а свободной маржи не хватает. Закрытие части хеджа освобождает маржу для погашения.",
    en: "Debt load rose to {load}, and there isn’t enough free margin. Closing part of the hedge frees margin to repay.",
  },
  "autopilot.action.reduceLending.title": {
    ru: "Продал залог на {amount} и погасил долг",
    en: "Sold {amount} of collateral and repaid debt",
  },
  "autopilot.action.reduceLending.why": {
    ru: "Загрузка займа выросла до {load}, а маржи на Phoenix не хватает, чтобы погасить долг.",
    en: "Debt load rose to {load}, and Phoenix margin isn’t enough to repay the debt.",
  },
  "autopilot.action.noRemedy.title": { ru: "Нужна ваша помощь", en: "Your help is needed" },
  "autopilot.action.noRemedy.why": {
    ru: "{venue} в опасности, и ни перенос, ни сокращение по вашим настройкам не помогают.",
    en: "{venue} is at risk, and neither a transfer nor a reduction within your settings helps.",
  },
  "autopilot.reason.borrowCap": {
    ru: "долг упёрся в потолок займа",
    en: "the debt is at your borrow cap",
  },
  "autopilot.reason.debtTrigger": {
    ru: "заём поднял бы загрузку Kamino выше триггера",
    en: "borrowing would push Kamino above its trigger",
  },
  "autopilot.reason.venueLimit": {
    ru: "Kamino не даёт занять больше",
    en: "Kamino won’t lend more",
  },
  "autopilot.acting.topUpTrading": {
    ru: "Автопилот занимает {amount} в Kamino и вносит на Phoenix.",
    en: "The autopilot is borrowing {amount} on Kamino and adding it to Phoenix.",
  },
  "autopilot.acting.repayLending": {
    ru: "Автопилот выводит {amount} с Phoenix и гасит долг в Kamino.",
    en: "The autopilot is withdrawing {amount} from Phoenix and repaying Kamino debt.",
  },
  "autopilot.acting.returnExcess": {
    ru: "Автопилот возвращает излишек {amount} с Phoenix и гасит долг.",
    en: "The autopilot is returning {amount} of excess from Phoenix and repaying debt.",
  },
  "autopilot.acting.reduceTrading": {
    ru: "Автопилот закрывает {fraction} каждой позиции на Phoenix.",
    en: "The autopilot is closing {fraction} of each Phoenix position.",
  },
  "autopilot.acting.reduceLending": {
    ru: "Автопилот продаёт залог на {amount} и гасит долг.",
    en: "The autopilot is selling {amount} of collateral and repaying debt.",
  },
  "autopilot.action.result.line": { ru: "{metric}: {change}", en: "{metric}: {change}" },
  "autopilot.action.cost.network": { ru: "Комиссия сети {amount}", en: "Network fee {amount}" },
  "autopilot.action.cost.venue": { ru: "Комиссия {venue} {amount}", en: "{venue} fee {amount}" },
  "autopilot.action.cost.slippage": { ru: "Проскальзывание {amount}", en: "Slippage {amount}" },
  "attention.acting.title": { ru: "Автопилот действует", en: "The autopilot is acting" },
  "attention.acting.body": {
    ru: "Вам ничего делать не нужно. Запас хода ниже уже учитывает эти переводы.",
    en: "You don’t need to do anything. The headroom below already counts these moves.",
  },
  "attention.suggest.body": {
    ru: "В режиме «Только предупреждать» автопилот сам не действует: сделайте это в разделах «Средства» и «Заём» или включите режим «Защищать».",
    en: "In Warn only mode the autopilot doesn’t act: make these moves yourself in Funds and Loan, or switch it to Protect.",
  },
  "attention.noRemedy.body": {
    ru: "Переводом между площадками уже не обойтись. Пополните счёт, погасите часть займа или сократите позиции сами.",
    en: "Moving money between the venues isn’t enough now. Add funds, repay part of the loan, or reduce positions yourself.",
  },
  "attention.hedge.title": {
    ru: "Хедж покрывает {share} крипты в JLP",
    en: "The hedge covers {share} of JLP’s crypto",
  },
  "attention.hedge.order.body": {
    ru: "Сначала внесите JLP из кошелька: так ребаланс понадобится один раз.",
    en: "Add the JLP from your wallet first: then one rebalance does it.",
  },
  "attention.hedge.body": {
    ru: "Состав JLP сдвинулся, и шорты больше ему не соответствуют: пока хедж не выровнен, часть стоимости счёта движется вместе с ценами крипты.",
    en: "JLP’s mix has moved and the shorts no longer match it: until the hedge is evened out, part of your net value moves with crypto prices.",
  },
  "attention.off.title": {
    ru: "Площадка вышла за пределы настроек",
    en: "A venue is outside its settings",
  },
  "attention.off.body": {
    ru: "Автопилот выключен: он не действует и не предупреждает. Подробности — в «Здоровье площадок» ниже.",
    en: "The autopilot is off, so it neither acts nor warns. Venue health below has the details.",
  },
  "autopilot.warn.title": { ru: "Автопилот предлагает", en: "The autopilot suggests" },
  "autopilot.warn.do.button": { ru: "Сделать", en: "Do it" },
  "autopilot.warn.topUpTrading": {
    ru: "Занять {amount} в Kamino и внести на Phoenix",
    en: "Borrow {amount} on Kamino and add it to Phoenix",
  },
  "autopilot.warn.repayLending": {
    ru: "Вывести {amount} с Phoenix и погасить долг в Kamino",
    en: "Withdraw {amount} from Phoenix and repay Kamino debt",
  },
  "autopilot.warn.returnExcess": {
    ru: "Вернуть излишек {amount} с Phoenix и погасить долг",
    en: "Return {amount} of excess from Phoenix and repay debt",
  },
  "autopilot.warn.reduceTrading": {
    ru: "Закрыть {fraction} каждой позиции на Phoenix",
    en: "Close {fraction} of each Phoenix position",
  },
  "autopilot.warn.reduceLending": {
    ru: "Продать залог на {amount} и погасить долг",
    en: "Sell {amount} of collateral and repay debt",
  },
} satisfies Messages;
