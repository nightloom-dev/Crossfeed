<!-- Создан из packages/copy (src/messages/glossary.ts, src/glossary.ts, test/rules.ts) командой `make copy`. Не правьте руками. -->

# Словарь

Одно понятие — одно слово (принцип 13 в [principles.md](principles.md)). Интерфейс, уведомления, справка и документация называют вещи так, как здесь, а тесты пакета `@ballast/copy` проверяют каждое сообщение: слова из строк «Не говорим» в интерфейс не попадут. Как писать, объясняет [voice-and-tone.md](voice-and-tone.md).

Чтобы изменить термин, правьте `packages/copy/src/messages/glossary.ts` (название и определение) и `packages/copy/src/glossary.ts` (имя в коде, запреты, пояснение), затем запустите `make copy`.

## Термины

| Термин | English | В коде |
|---|---|---|
| [Счёт](#account) | Account | `BallastAccount` |
| [Кошелёк](#wallet) | Wallet | `owner` |
| [Площадка](#venue) | Venue | `venue` |
| [Капитал](#netValue) | Net value |  |
| [Запас хода](#headroom) | Headroom | `headroom` |
| [Здоровье](#health) | Health |  |
| [Загрузка займа](#debtLoad) | Debt load | `LendingHealth: debt ÷ liquidation_debt` |
| [Уровень маржи](#marginLevel) | Margin level | `TradingHealth: equity ÷ maintenance` |
| [Маржа](#margin) | Margin |  |
| [Поддерживающая маржа](#maintenanceMargin) | Maintenance margin | `maintenance` |
| [Залог](#collateral) | Collateral |  |
| [Долг](#debt) | Debt | `debt` |
| [Автопилот](#autopilot) | Autopilot | `decide(), protect_*, return_excess, deleverage` |
| [Бот](#bot) | Bot | `keeper` |
| [Коридор маржи](#marginBand) | Margin band | `TradingBand` |
| [Коридор займа](#debtBand) | Debt band | `LendingBand` |
| [Потолок займа](#borrowCap) | Borrow cap | `borrow_cap_ltv` |
| [Порог возврата](#returnThreshold) | Return threshold | `return_threshold` |
| [Проскальзывание](#slippage) | Slippage | `max_slippage` |
| [Порядок сокращения](#reductionOrder) | Reduction order | `DeleverageOrder` |
| [Отложенное изменение](#pendingChange) | Pending change | `pending_settings` |
| [Закрыть всё](#closeEverything) | Close everything | `close_*` |
| [Стратегия](#strategy) | Strategy |  |
| [Хедж](#hedge) | Hedge |  |
| [Фандинг](#funding) | Funding |  |
| [Доход](#netYield) | Net yield |  |
| [Ликвидация](#liquidation) | Liquidation |  |
| [Очередь выводов Phoenix](#withdrawalQueue) | Phoenix withdrawal queue |  |
| [Рента Solana](#rent) | Solana rent |  |
| [PnL](#pnl) | PnL |  |
| [Свежесть данных](#freshness) | Data freshness |  |

<a id="account"></a>

### Счёт · Account

Ваш счёт в Crossfeed. Им управляет программа Crossfeed, а выводить деньги можно только на кошелёк владельца. Внутри — позиция в Kamino и торговый аккаунт на Phoenix.

*Your Crossfeed account. The Crossfeed program runs it, and money can only be withdrawn to the owner’s wallet. It holds a Kamino position and a Phoenix trading account.*

- **В коде:** `BallastAccount`
- **Не говорим:** PDA, obligation…, облигаци… · *PDA, obligation…*
- **Почему:** Счёт — только наш. Аккаунтами называем аккаунты площадок и Solana. Внутренние имена (PDA, obligation) — только в «Технических подробностях».

<a id="wallet"></a>

### Кошелёк · Wallet

Ваш кошелёк Solana, например Solflare или Phantom. Он владеет счётом и подписывает ваши действия.

*Your Solana wallet, such as Solflare or Phantom. It owns the account and signs your actions.*

- **В коде:** `owner`

<a id="venue"></a>

### Площадка · Venue

Протокол, где счёт держит деньги: Kamino — для залога и займа, Phoenix — для маржи и позиций.

*A protocol where the account keeps money: Kamino for collateral and loans, Phoenix for margin and positions.*

- **В коде:** `venue`

<a id="netValue"></a>

### Капитал · Net value

Стоимость всего на счёте за вычетом долга.

*Everything in the account minus debt.*

- **Не говорим:** эквити · *equity*
- **Почему:** У Phoenix equity — это капитал на площадке. Чтобы не путать, для всего счёта говорим «капитал».

<a id="headroom"></a>

### Запас хода · Headroom

Насколько могут сдвинуться цены крипты, прежде чем переносов USDC между Kamino и Phoenix перестанет хватать, чтобы обе площадки были в безопасности. Дальше автопилот сокращает позиции, но это не ликвидация. Для каждой площадки отдельно запас хода кончается там, где она ликвидирует позицию.

*How far crypto prices can move before moving USDC between Kamino and Phoenix is no longer enough to keep both venues safe. Past it the autopilot reduces positions, which isn’t liquidation. For each venue alone, headroom ends where that venue liquidates the position.*

- **В коде:** `headroom`
- **Не говорим:** буфер…, безопасн… зон…, запас прочности · *runway, buffer…, safety zone…, cushion…*
- **Почему:** Главная цифра продукта. Одно имя везде, иначе человек решит, что это разные числа.

<a id="health"></a>

### Здоровье · Health

Насколько площадка или портфель далеко от опасности: «В норме», «Внимание», «Опасно» или «Ликвидация». Пока автопилот сам возвращает площадку в коридор, вместо «Внимание» стоит «Автопилот действует».

*How far a venue or the portfolio is from danger: Healthy, Needs attention, At risk or Liquidating. While the autopilot is bringing a venue back into its band itself, Autopilot acting stands in for Needs attention.*

- **Не говорим:** health factor, хелс…, фактор здоровья · *health factor*
- **Почему:** У Crossfeed нет одного «health factor»: здоровье — это уровень из четырёх, его выводит правило решений.

<a id="debtLoad"></a>

### Загрузка займа · Debt load

Долг в Kamino как доля долга, при котором Kamino начинает ликвидацию. При 100 % позицию могут ликвидировать.

*Your Kamino debt as a share of the debt at which Kamino starts liquidating. At 100% the position can be liquidated.*

- **В коде:** `LendingHealth: debt ÷ liquidation_debt`
- **Не говорим:** утилизаци… · *utilization*
- **Почему:** «Утилизация» в кредитных протоколах — загрузка пула, а не займа пользователя.

<a id="marginLevel"></a>

### Уровень маржи · Margin level

Маржа на Phoenix как доля поддерживающей маржи. При 100 % Phoenix начинает ликвидацию.

*Your Phoenix margin as a share of the maintenance margin. At 100% Phoenix starts liquidating.*

- **В коде:** `TradingHealth: equity ÷ maintenance`
- **Не говорим:** маржин-рейт…, коэффициент маржи · *margin ratio*
- **Почему:** У бирж margin ratio часто означает обратную величину (требование ÷ капитал). Не используем, чтобы не путать.

<a id="margin"></a>

### Маржа · Margin

Деньги на Phoenix под позиции, вместе с прибылью и убытком открытых позиций.

*Money on Phoenix backing your positions, including open profit and loss.*

<a id="maintenanceMargin"></a>

### Поддерживающая маржа · Maintenance margin

Минимум маржи, который Phoenix требует под открытые позиции. Ниже него Phoenix ликвидирует.

*The minimum margin Phoenix requires for open positions. Below it, Phoenix liquidates.*

- **В коде:** `maintenance`

<a id="collateral"></a>

### Залог · Collateral

Активы в Kamino, под которые счёт занимает, например JLP.

*Assets on Kamino that the account borrows against, such as JLP.*

<a id="debt"></a>

### Долг · Debt

Сколько счёт занял в Kamino, вместе с начисленными процентами.

*What the account has borrowed on Kamino, including accrued interest.*

- **В коде:** `debt`
- **Не говорим:** займ, заем
- **Почему:** Нормативно — «заём» (и «займа», «займом»). Где можно, говорим «долг».

<a id="autopilot"></a>

### Автопилот · Autopilot

Правила в программе Crossfeed, по которым деньги переносятся между площадками, а при необходимости сокращаются позиции. Вывести деньги со счёта автопилот не может.

*Rules in the Crossfeed program that move money between venues and reduce positions when needed. The autopilot can’t move money out of the account.*

- **В коде:** `decide(), protect_*, return_excess, deleverage`
- **Не говорим:** робот…, ИИ · *robot…, AI*
- **Почему:** Автопилот — детерминированные правила в программе, а не ИИ и не наш сервер.

<a id="bot"></a>

### Бот · Bot

Программа, которая следит за счетами и запускает защиту. Запустить её может любой бот, а что делать, решает программа Crossfeed.

*A program that watches accounts and triggers protection. Any bot can trigger it; the Crossfeed program decides what to do.*

- **В коде:** `keeper`
- **Не говорим:** кипер…, keeper… · *keeper…*

<a id="marginBand"></a>

### Коридор маржи · Margin band

Минимум, цель и максимум уровня маржи на Phoenix, которые держит автопилот.

*The minimum, target and maximum margin level the autopilot keeps on Phoenix.*

- **В коде:** `TradingBand`

<a id="debtBand"></a>

### Коридор займа · Debt band

Цель и триггер загрузки займа в Kamino. Выше триггера автопилот гасит долг до цели.

*The target and trigger for Kamino debt load. Above the trigger, the autopilot repays debt down to the target.*

- **В коде:** `LendingBand`

<a id="borrowCap"></a>

### Потолок займа · Borrow cap

Доля залога, выше которой автопилот не займёт даже ради защиты.

*The share of collateral above which the autopilot won’t borrow, even to protect you.*

- **В коде:** `borrow_cap_ltv`

<a id="returnThreshold"></a>

### Порог возврата · Return threshold

Самый маленький излишек маржи, который автопилот возвращает с Phoenix. Меньшие суммы остаются там.

*The smallest excess margin the autopilot moves back from Phoenix. Smaller amounts stay there.*

- **В коде:** `return_threshold`

<a id="slippage"></a>

### Проскальзывание · Slippage

Разница между ожидаемой и фактической ценой сделки.

*The difference between the expected and the actual price of a trade.*

- **В коде:** `max_slippage`

<a id="reductionOrder"></a>

### Порядок сокращения · Reduction order

Что автопилот сокращает первым, когда переноса не хватает: хедж на Phoenix или залог в Kamino.

*What the autopilot reduces first when a transfer isn’t enough: the hedge on Phoenix or the collateral on Kamino.*

- **В коде:** `DeleverageOrder`
- **Не говорим:** делеверидж…, делевередж… · *deleverag…*

<a id="pendingChange"></a>

### Отложенное изменение · Pending change

Изменение настроек, которое ослабляет защиту. Вступает в силу с задержкой, а до этого его можно отменить.

*A settings change that weakens protection. It takes effect after a delay and can be cancelled until then.*

- **В коде:** `pending_settings`
- **Не говорим:** таймлок… · *timelock…, time lock…*
- **Почему:** Механизм — таймлок, но человеку важно другое: изменение вступит позже, и его можно отменить.

<a id="closeEverything"></a>

### Закрыть всё · Close everything

Закрыть позиции на Phoenix, погасить долг в Kamino и вернуть залог и остатки на кошелёк. Работает и без сайта Crossfeed.

*Close Phoenix positions, repay Kamino debt, and return collateral and balances to your wallet. Works without Crossfeed’s website too.*

- **В коде:** `close_*`
- **Не говорим:** закрыть все · *close all*
- **Почему:** «Всё» — с «ё»: «закрыть все» читается как «закрыть все позиции», а закрывается весь счёт.

<a id="strategy"></a>

### Стратегия · Strategy

Готовый набор позиций и настроек автопилота, который открывается за несколько подписей, шаг за шагом.

*A ready-made set of positions and autopilot settings, opened step by step in a few signatures.*

- **Почему:** В SDK стратегия — шаблон: инструкции открытия и настройки автопилота по умолчанию. В программе стратегий нет, есть только счёт.

<a id="hedge"></a>

### Хедж · Hedge

Позиции, которые гасят движение цены, например шорты на Phoenix против крипты в JLP.

*Positions that offset price moves, such as Phoenix shorts against the crypto in JLP.*

<a id="funding"></a>

### Фандинг · Funding

Регулярные платежи между лонгами и шортами на перпах. Бывает доходом, бывает расходом.

*Regular payments between longs and shorts on perps. It can be income or a cost.*

- **Не говорим:** funding
- **Почему:** В русском тексте — «фандинг» кириллицей.

<a id="netYield"></a>

### Доход · Net yield

Доход за вычетом процента по займу, фандинга и комиссий. Бывает отрицательным.

*Income minus borrow interest, funding and fees. It can be negative.*

- **Не говорим:** APY, APR · *APY, APR*
- **Почему:** Пишем «годовых» и всегда за вычетом расходов, без аббревиатур, которые считают по-разному.

<a id="liquidation"></a>

### Ликвидация · Liquidation

Принудительное закрытие позиции площадкой, когда денег под неё не хватает. Обычно со штрафом.

*A venue force-closing a position that lacks funds, usually with a penalty.*

<a id="withdrawalQueue"></a>

### Очередь выводов Phoenix · Phoenix withdrawal queue

Когда общий бюджет выводов Phoenix исчерпан, заявки ждут в очереди. Заявка из очереди стоит комиссию Phoenix.

*When Phoenix’s shared withdrawal budget runs out, requests wait in a queue. A queued request costs a Phoenix fee.*

<a id="rent"></a>

### Рента Solana · Solana rent

SOL, который сеть держит за хранение данных аккаунта. Возвращается при закрытии аккаунта, если его можно закрыть.

*SOL the network holds for storing an account’s data. It comes back when the account is closed, if it can be closed.*

<a id="pnl"></a>

### PnL · PnL

Прибыль или убыток позиции.

*A position’s profit or loss.*

<a id="freshness"></a>

### Свежесть данных · Data freshness

Сколько времени прошло с последнего обновления цен и состояния площадок.

*How long it has been since prices and venue state were last updated.*

## Не говорим никогда

Обещания, которые Ballast не может выполнить, и просьбы, которых честный интерфейс не делает. Отрицание разрешено: «Ballast не гарантирует доход» — нужная оговорка.

| Язык | Не говорим | Почему |
|---|---|---|
| ru | «гарантируем», «гарантированно» | Ballast снижает риск, но ничего не гарантирует. |
| ru | «без риска», «безрисковый» | Риск есть всегда: площадки, цены, сеть. |
| ru | «защищён от ликвидации», «ликвидации не будет» | Автопилот снижает риск ликвидации, но не исключает её. |
| ru | «введите seed-фразу», «пришлите приватный ключ» | Ballast никогда не просит seed-фразу и ключи. Так говорят мошенники. |
| ru | «!» | Спокойный тон: восклицания звучат как паника или реклама. |
| ru | эмодзи | Статус передаём словом и формой, а не картинкой. |
| en | “guaranteed”, “we guarantee” | Ballast lowers risk but guarantees nothing. |
| en | “risk-free”, “no risk” | There is always risk: venues, prices, the network. |
| en | “liquidation-proof”, “can’t be liquidated” | The autopilot lowers the risk of liquidation but doesn’t rule it out. |
| en | “enter your seed phrase”, “send your private key” | Ballast never asks for a seed phrase or keys. Scammers do. |
| en | “!” | A calm tone: exclamation marks read as panic or an ad. |
| en | emoji | Status is told by words and shapes, not pictures. |

## Типографика

| Язык | Не пишем | Почему |
|---|---|---|
| ru | `" '` | Кавычки — «ёлочки»; апостроф в ICU — служебный. |
| ru | `“ ”` | Кавычки в русском тексте — «ёлочки». |
| ru | `...` | Многоточие — один знак «…». |
| ru | два пробела | Лишний пробел. |
| ru | пробел у знака | Пробел перед знаком препинания. |
| ru | ` - ` | Между словами — тире « — », а не дефис. |
| ru | `100%` | Перед знаком процента — неразрывный пробел, как в числах из форматтера: «71 %». |
| ru | еще, ее | Пишем «ещё», «её». |
| ru | счет | Пишем «счёт». |
| en | `" '` | Curly quotes and the ’ apostrophe; ' is ICU’s escape. |
| en | `« »` | English text uses “curly quotes”. |
| en | `...` | An ellipsis is one character: … |
| en | double space | A stray space. |
| en | space at punctuation | Space before punctuation. |
| en | ` - ` | Between words, a dash —, not a hyphen. |
| en | `100 %` | No space before the percent sign: 71%. |
| en | Cyrillic | Cyrillic letters in English text. |
