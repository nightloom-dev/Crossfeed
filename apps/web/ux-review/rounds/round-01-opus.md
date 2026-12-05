# Раунд 01 — opus
Оценка: 6/10

## Вердикт
Визуально и системно приложение сделано заметно выше среднего: единая дизайн-система, аккуратная тёмная тема, превью «до → после» перед каждой подписью, свежесть данных в шапке счёта, честные оговорки «это модель», хорошая клавиатурная навигация и фокус. Но там, где пользователь решает судьбу денег, интерфейс местами вводит в заблуждение. «Закрыть всё» не говорит, сколько USDC нужно принести с кошелька, и его главная цифра посчитана по сценарию, которого не будет. «Last 30 days» показывает прогноз по фиксированным примерным ставкам как прошлый доход. Стратегия «без ставки на BTC» открывается без шорта BTC. Кроме того, проверка кошелька и crash test местами сами себе противоречат (два разных «Kamino alone», «простой» счёт в финале богаче), шкалы здоровья площадок читаются с трудом, а на телефоне шапка счёта крупная и полупрозрачная. Пока всё это не исправлено, продукт не дотягивает до уровня, на котором ему доверят хедж на десятки тысяч долларов.

## Проблемы

### [Critical] «Закрыть всё» скрывает недостачу USDC, а главная цифра посчитана для сценария, которого не будет
- Где: 32-close-owner и 08-close-example, `/account/{id}/close`, desktop и phone, карточка «Estimate» и предупреждение под шагами; `packages/copy/src/messages/operations.ts:485` (`closeAll.topUp.body`), `apps/web/src/screens/Close.tsx`.
- Проблема: крупно написано «Back to your wallet: $19,774», ниже серое предупреждение: «Closing sells no collateral: the tool asks whether to send the missing USDC from your wallet… The estimate above counts as if that part of the collateral were sold». Это прямое противоречие: заголовок построен на продаже залога, а инструмент залог не продаёт. Главное, сумма, которую нужно принести, нигде не названа. На примере это около $20,000 (долг $24,238 минус маржа $4,114), а шаг 4 возвращает только 5,695 JLP из 11,520. Строка «Cancel orders and close Phoenix positions — $24,920» выглядит как деньги, хотя это номинал позиций. «Закрыть всё» — аварийный выход. Пользователь, который откроет его в панике и не найдёт у себя $20k USDC, узнает об этом только посреди процесса.
- Исправить: сделать недостачу первой строкой карточки, тоном warning, до кнопки:
  «To repay the loan, you need **$20,124 USDC** in your wallet. Your wallet has $X.»
  Дать два явных сценария вместо одной оценки:
  «If you send $20,124 USDC: back to your wallet — 11,520.74 JLP (≈ $40,000).»
  «If you don’t: closing stops after step 2. Your collateral stays on Kamino and the debt stays open.»
  (Если продажа залога всё же возможна, показать её третьим вариантом с суммой проскальзывания.) У шага 1 вместо номинала писать результат: «Closes 3 short positions ($24,920 notional). PnL: +$0.00». Пока в кошельке не хватает USDC, кнопку подписывать «Start closing (needs $20,124 USDC)».

### [Critical] «Last 30 days» — прогноз по примерным ставкам, показанный как прошлый доход
- Где: карточка NET YIELD на 05, 20, 21 и 30 (обзор и превью стратегии); `packages/ui/src/account/Cards.tsx:31`, `packages/sdk/src/risk/state.ts:398` (`last30 = total * 30 / 365`), `packages/copy/src/messages/account.ts:152`.
- Проблема: «24.7% a year» и «Last 30 days: +$405.74» выглядят как факт о счёте, но это годовая оценка при «fixed example rates: JLP yield 15%, loan interest 8.5%, funding 4%». Оговорка спрятана внутри раскрывашки «Where the yield comes from». На превью ещё не открытой стратегии «Last 30 days: +$18.67» описывает прошлое у позиции, которой нет. В 21 видно, что ставка меняется (18.1% → 19.0%), а «Last 30 days» остаётся тем же $167.67. Внимательный пользователь это заметит и перестанет доверять остальным цифрам.
- Исправить: убрать прошедшее время. Писать «Estimated: ≈ +$406 a month», а под крупной цифрой видимой строкой, не в раскрывашке: «Estimate at example rates, not your account’s actual income.» Значение «Last 30 days» показывать, только когда оно посчитано из реальной истории счёта.

### [Critical] Стратегия обещает «without a bet on … BTC», но открывается без шорта BTC
- Где: 30-strategy-preview, `/account/{id}/strategy`, строка над кнопкой «Open»; `packages/copy/src/messages/operations.ts:122`.
- Проблема: подзаголовок: «JLP yield without a bet on SOL, ETH and BTC prices». «What’s inside» показывает шорты только SOL и ETH. Внизу написано: «The account does not pin Phoenix’s BTC market, so the template cannot open this short.» Слово «pin» — внутренний жаргон. Не сказано, какая доля позиции остаётся без хеджа, учтено ли это в «beyond +90% / beyond −90%» и что с этим делать. При этом «Open» активна, и пользователь подписывает 5 транзакций под ложным обещанием.
- Исправить: показать это в карточке «What’s inside» как отсутствующую позицию: «BTC short — can’t open on this account. About {share} of your JLP ({amount}) stays exposed to BTC’s price.» Пересчитать headroom с учётом открытой BTC-экспозиции. Перед «Open» добавить чекбокс «I understand BTC in JLP stays unhedged». Если исправить можно (пересоздать счёт с этим рынком), дать ссылку на это; если нет, так и написать: «This account can’t hedge BTC. New accounts can.»

### [Major] Проверка кошелька: два разных «Kamino alone» и необъяснённая новая угроза при росте
- Где: 03-check-example, `/check/example`, desktop и phone; карточка «Kamino, JLP market» и график «Portfolio with Crossfeed»; `apps/web/src/screens/Check.tsx:283,436`.
- Проблема: сверху написано «Kamino alone: Liquidation at −19%», в графике ниже «Kamino alone −24%» и «Kamino the loan if it fell 24%». Это разные позиции (ваши $20,000 JLP и предложенные Crossfeed $13,000), но подписаны одинаково. Пользователь видит две цифры риска для «своего» Kamino. Крупная строка «+15% / beyond −90%» к тому же вводит риск при росте (+15%), которого у текущей позиции нет вовсе. Без объяснения это выглядит так, будто Crossfeed делает хуже.
- Исправить: подписи в графике и таблице: «Your position today», «Crossfeed: Kamino part», «Crossfeed: Phoenix part». Сразу под большой цифрой поставить сравнение «сейчас → с Crossfeed»: «Today: liquidated if crypto falls 19%. With Crossfeed: safe until it falls more than 90%; the hedge adds one limit — a 15% rise.» Ссылки на несуществующие «Details» убрать (см. ниже).

### [Major] Crash test: в сценарии роста «простой» счёт в финале богаче, а итога нет
- Где: 10-crash-test-liquidated, `/crash-test`, таблица «Both accounts at this moment»; `apps/web/src/screens/CrashTest.tsx`.
- Проблема: в конце «An invented 25% rise» таблица показывает Net value $22,383 у простого счёта против $20,000 у Crossfeed. Объяснение («left without a hedge…») набрано мелким серым. Демонстрация защиты читается как демонстрация проигрыша. Итогового вывода сценария нет. График тоже трудно читать: подписи «PLAIN ACCOUNT» сверху и «ACCOUNT WITH CROSSFEED» снизу выглядят как заголовки двух графиков, хотя это одна линия цены с метками; у оси цены нет значений.
- Исправить: над таблицей, после проигрывания, — итоговая карточка: «Plain account: liquidated at 7 h 8 min — lost its hedge and paid $143. From here it gains and loses with crypto. Account with Crossfeed: no liquidations, still hedged.» Строку Net value у простого счёта пометить «$22,383 (unhedged — at risk if crypto falls)». Метки вынести в две отдельные дорожки с подписями слева («Plain», «Crossfeed»), на ось цены добавить 2–3 значения SOL.

### [Major] Шкалы здоровья площадок не показывают, где ликвидация, а у Phoenix ось перевёрнута
- Где: карточка VENUE HEALTH (05 unfolded, 21, desktop/phone/dark); `packages/ui/src/charts/VenueMeter.tsx:23`.
- Проблема: у Kamino шкала идёт 0 → 100% слева направо, у Phoenix — 1,500% → 600% → … без подписи конца. Обе заливаются зелёным слева, и это читается как прогресс-бар («больше = лучше»), хотя у Kamino больше — хуже. Ликвидация (100%) на шкалах не отмечена, она есть только в тексте под ними. Kamino 71% при цели 70% выглядит почти полной зелёной полосой.
- Исправить: обе шкалы строить как «расстояние до ликвидации» в одном направлении: правый край подписан «Liquidation (100%)» и окрашен в critical; цель, триггер и минимум — подписанные засечки; текущее значение — маркер, а не заливка от края. Для Phoenix подписать оба конца («1,500% · safer» … «100% · liquidation»). Вместо фона-заливки использовать тонированные зоны: safe / band / danger.

### [Major] Состояние «Watch / Autopilot acting» не объясняется там, где его видно
- Где: 21-owner-overview-acting, шапка счёта и обзор; desktop и phone.
- Проблема: в шапке «Watch», «Autopilot acting» и тут же широкий запас «+82% / beyond −90%». Причина («Phoenix margin level fell to 500%, below the 600% minimum») лежит в третьей карточке правой колонки, на телефоне это третий экран. Пользователь видит жёлтый статус и большие безопасные цифры, а связи между ними нет.
- Исправить: при health ≠ Healthy или при действии автопилота показывать первой строкой обзора, над headroom, баннер: «Phoenix margin fell to 500% (minimum 600%). The autopilot is borrowing $560 on Kamino to bring it back to 900%. Nothing for you to do.» с ссылкой «See venue health». В шапке рядом с «Watch» коротко: «Phoenix margin low».

### [Major] Заём: до подписи не сказано, куда пойдут деньги и сколько это стоит
- Где: 28-loan-filled, `/account/{id}/loan`; `packages/copy/src/messages/operations.ts:245,263`.
- Проблема: «Borrow USDC against collateral». Куда попадут $500, пользователь узнаёт только после подписи: «is now in the account as free USDC». Это «Free balance — Not earning», то есть долг, который ничего не приносит. Ставка займа (8.5% a year) и годовая стоимость в форме не показаны. «Available: 3,000 USDC» не объясняет, почему именно 3,000. У «Withdraw», напротив, адресат указан («To your wallet 4vJ9…kLKi»).
- Исправить: под полем: «Goes to the account’s free USDC (not earning). Interest: 8.5% a year ≈ $43 a year on $500.» и «You can borrow up to $3,000 — your borrow cap of 50% of collateral.» В таблицу превью добавить строку «Free USDC: $420 → $920». Предложить следующий шаг прямо в форме: «Borrow and add to Phoenix margin» — отдельной опцией.

### [Major] Настройки автопилота: два набора процентов с разной базой и дублирующиеся блоки
- Где: 29-autopilot-owner (unfolded), 06-autopilot-example; `packages/copy/src/messages/autopilot.ts:64–70`; `apps/web/src/screens/Autopilot.tsx` (SettingsCard + SettingsEditor).
- Проблема: «Kamino debt band: Target 60% · Trigger 75%» — проценты от долга, при котором Kamino ликвидирует. Сразу под ним «Borrow cap 50%» — процент от стоимости залога. Два соседних числа про долг Kamino с разными знаменателями: пользователь неизбежно сравнит «cap 50%» с «trigger 75%» и решит, что cap ниже триггера. Кроме того, те же параметры показаны дважды: «Advanced settings» (только чтение) и «Change the settings» (поля). Это две раскрывашки с одинаковым содержимым.
- Исправить: один блок «Settings» со значениями в force и кнопкой «Edit», которая превращает их в поля, без второй раскрывашки. Переименовать и указать базу явно: «Borrow cap — loan-to-value, % of collateral value» с подсказкой «50% LTV ≈ {debtLoad} debt load on this market» (значение подставлять из рынка). У debt band подписать единицу: «Target 60% · Trigger 75% of the liquidation limit».

### [Major] Шапка счёта на телефоне: высокая и полупрозрачная, из-под неё просвечивает текст
- Где: все экраны счёта на phone (05, 21, 23, 34 и др.), desktop при скролле; `packages/ui/src/app.css:466–475, 681–689`.
- Проблема: в собранном CSS нет `backdrop-filter`: в живой сборке `getComputedStyle(.site-header).backdropFilter === "none"`, правила в CSSOM без него. Остаётся фон с 80% непрозрачности, и под статусом здоровья и headroom читаются цифры контента («The autopilot is borrowing $560.00 on…» под «Watch»). На телефоне липкая шапка владельца занимает ~150 px из 844, плюс 57 px нижней панели: четверть экрана — хром. «Close everything» сидит в липкой зоне постоянно.
- Исправить: сделать фон липких панелей сплошным (`--color-bg-page`, 100%) или проверить, что сборка сохраняет `backdrop-filter`, и дать сплошной фолбэк через `@supports not (backdrop-filter: blur(1px))`. На phone при скролле сворачивать шапку в одну строку высотой ≤ 48 px: «● Watch · +82% / >−90% · 2s», адрес и «Close everything» убрать в меню «⋯» (или оставить «Close everything» только на обзоре).

### [Major] Навигация: из счёта пропадает сайт, с сайта нельзя вернуться в свой счёт
- Где: шапка и нижняя панель, все экраны; `apps/web/src/shell.tsx:80–140`.
- Проблема: внутри счёта (и в примере) верхнее меню и нижняя панель целиком заменяются разделами счёта: «Crash test», «Help» и «Wallet check» доступны только через ссылку «Help» в футере или логотип. Обратная проблема тоже есть: владелец, ушедший в «Help» или «Crash test», не видит пункта «My account». Подключённый кошелёк в шапке («4vJ9…kLKi») никуда не ведёт. Посетитель с чужим кошельком (34) видит разделы владельца «Funds» и «Loan» и кнопку «Close everything», хотя ничего из этого сделать не может.
- Исправить: при подключённом кошельке со счётом добавить в верхнюю панель постоянный пункт «My account» (или сделать чип кошелька меню: «My account», «Copy address», «Disconnect»). «Help» оставить в верхней панели на всех экранах (на телефоне — иконкой справа в шапке). В режиме view-only скрыть «Funds», «Loan» и «Close everything», а в шапке показать «View only — this isn’t your account».

### [Major] После подписи нет ссылки на транзакцию и нет итога
- Где: 27-withdraw-done и остальные состояния «done» (loan, deposit, autopilot); `apps/web/src/screens/fundsParts.tsx`, `packages/ui/src/components/TxStatus.tsx`. Ссылка на эксплорер есть только в History (`History.tsx:138`).
- Проблема: «Funds withdrawn. 100 USDC was sent to your wallet.» — ни подписи транзакции, ни ссылки на Solscan, ни новых значений (маржа, headroom). Для DeFi-пользователя ссылка на транзакцию — базовый сигнал доверия. Без неё «sent» остаётся словом сайта.
- Исправить: в каждой карточке успеха: «View transaction on Solscan ↗» и короткая строка нового состояния: «Phoenix margin level is now 829%. Headroom: beyond +90% / beyond −90%.» Кнопки: «Back to overview» (primary) и «Withdraw more» вместо двусмысленной «Withdraw».

### [Minor] Withdraw помечает любую мелочь как «Risk goes up» с жёлтой подсветкой
- Где: 25/26-withdraw, 28-loan; `Preview` в `packages/ui`.
- Проблема: вывод $100 с маржей 900% → 829% (минимум 600%) и неизменным headroom получает ⚠ «Risk goes up» и жёлтую строку, как настоящая опасность. Это приучает игнорировать предупреждения.
- Исправить: градация. Если headroom и health не меняются: нейтрально «Slightly less margin — still within the autopilot’s band.» Warning — только при выходе за порог полосы или падении headroom. Critical — когда «After» попадает в Watch / At risk.

### [Minor] Разные контролы для одного и того же выбора в формах
- Где: 22–24 deposit («Where to» — сегментированный переключатель с галочкой), 25 withdraw и 28 loan («From» / «What to do» — радио-карточки); ещё «Show as», «Scenario», «What to reduce first».
- Проблема: выбор источника или назначения денег выглядит то вкладками, то радио. На телефоне сегменты переносятся неаккуратно («Scenario» в 10-phone ломается в две строки). Галочка в сегменте вдобавок похожа на иконку «Wallet check» в нижней панели.
- Исправить: для выбора, влияющего на деньги, везде использовать радио-карточки с короткой подписью баланса («Kamino collateral · 3,214 JLP», «Phoenix margin · $1,225»). Сегменты оставить только для переключения вида (Chart/Table) и без галочки.

### [Minor] Комиссии: разные единицы и сомнительные значения
- Где: превью (23, 25, 28: «Fees for this operation $0.002»), ожидание подписи (26: «0.000005266 SOL»), создание (33: «Network fees: 0.000005 SOL», «3 signatures needed»).
- Проблема: одна и та же комиссия показана то в $, то в SOL. На экране создания три подписи стоят 0.000005 SOL, то есть одну. «Solana rent: 0.03 SOL» без $ и без пометки, что рента возвращается.
- Исправить: везде «$0.002 (0.0000053 SOL)». На создании: «Network fees: 0.000015 SOL for 3 signatures (< $0.01)» и «Solana rent: 0.03 SOL (≈ {usd}) — returned when you close the account».

### [Minor] Ошибка проверки: заголовок «What we found» и тупик
- Где: 04-check-chain-down, `/check/{address}`, desktop и phone.
- Проблема: при ошибке заголовок остаётся «What we found», хотя ничего не найдено. Поменять адрес нельзя, есть только «Retry». В тексте жаргон «the RPC».
- Исправить: заголовок «Wallet check», карточка «Couldn’t reach Solana» / «The network didn’t answer. Your funds aren’t affected.» и кнопки «Try again» и «Check another wallet» (ведёт к полю адреса).

### [Minor] Висячие ссылки и сноски после CTA на проверке и в headroom
- Где: 03, 05, 20, 30: «Here SOL, ETH and BTC move together. Details show each coin separately.» (`account.ts:71`); на 03 две сноски стоят после кнопок «Create an account» / «See an example account».
- Проблема: никаких «Details» с разбивкой по монетам на экране нет. Оговорки о модели оказываются ниже CTA, когда решение уже принято. В «What if» при −30% два пункта почти об одном: «Withdraws from Phoenix and repays Kamino debt 6 times» и «Returns excess from Phoenix and repays debt 2 times».
- Исправить: либо добавить «By coin» в таблицу headroom, либо написать «Assumes SOL, ETH and BTC move together.» Сноски перенести над CTA. В «What if» свести действия в одну строку: «The autopilot moves $2,653 from Phoenix to repay Kamino debt, in 8 steps.»

### [Minor] Термины и обещания расходятся между экранами
- Где: глоссарий в Help («Strategy — … opens with one signature», `glossary.ts:123`) против «it needs 5 signatures» на 30; «template» (`operations.ts:77,93,122`) против «strategy»; «Debt load» и «Margin level» на экранах без пояснений и ссылок.
- Проблема: противоречие в Help подрывает доверие к Help. Термины глоссария не привязаны к экранам, где их впервые встречают.
- Исправить: глоссарий: «A ready-made set of positions and autopilot settings, opened in one go — one or several signatures.» Везде «strategy». Ключевые термины (Headroom, Debt load, Margin level, Borrow cap) сделать пунктирными подсказками со ссылкой «In glossary».

### [Minor] Пустой счёт: главный путь оформлен второстепенно
- Где: 31-empty-account, desktop и phone.
- Проблема: «Your account is empty. Open a strategy or add funds.» — рекомендуемый путь «Open a strategy» дан серой кнопкой, а primary — «Add funds» в углу. «Withdraw» активна, хотя выводить нечего.
- Исправить: «Open a strategy» — primary внутри карточки, с одной строкой о стратегии: «Hedged JLP — JLP yield, hedged on Phoenix, autopilot on.» Вторым идёт «Add funds instead». «Withdraw» на пустом счёте скрыть.

### [Minor] Широкий экран используется неравномерно
- Где: Autopilot (06, 29), Strategy (30), Create (33), Close (32), Help (12) на 1280 px; Overview (05) после раскрытия.
- Проблема: контент — колонка ~700 px у левого края, справа 40% пустоты. На Strategy превью и кнопка «Open» уходят на третий экран прокрутки. На обзоре левая колонка кончается рано, правая тянется вниз.
- Исправить: на Strategy и Autopilot — две колонки, как в формах средств: слева ввод, справа липкое «What changes / What’s inside» с кнопкой. Help — с липким оглавлением слева. На Overview «Venue health» поднять в левую колонку под headroom.

### [Minor] «Where your money is»: позиции как стопка мини-таблиц и непонятная доля
- Где: 05 unfolded, desktop и phone; `account.ts:198`.
- Проблема: каждая позиция Phoenix — отдельная рамка с «Market / Side / Size / PnL»; на телефоне это три экрана. «Earning: 200% of net value» без пояснения похоже на ошибку.
- Исправить: компактная таблица — одна строка на позицию: «SOL · Short · 101.29 SOL ($18,232) · PnL $0.00». Вместо процента: «$40,000 earning yield — 2× your net value, because of the loan».

### [Minor] История: шум в каждой записи, записи не сходятся
- Где: 07-history-example.
- Проблема: под каждым действием автопилота повторяется «Triggered by Cros…1111. Anyone can trigger protection; the program decides what to do.» Владелец занял $24,238 и добавил $4,238 маржи — куда делись $20,000, не видно (обмен на JLP не записан). У действий нет знака и направления денег.
- Исправить: пояснение про триггер дать один раз над списком, в записи оставить «by Cros…1111». Писать каждую операцию со знаком и маршрутом: «−$1,436 Kamino → +$1,436 Phoenix». Показывать все шаги, включая своп: «Swapped {usdc} USDC → {jlp} JLP».

### [Minor] Мелкие цели касания и футер на телефоне
- Где: phone, заголовки раскрывашек «WHERE YOUR MONEY IS» / «VENUE HEALTH» (высота 28 px), ссылки футера «Help» (29×20) и «Code on GitHub» (102×20), радио «Chart/Table» (34 px).
- Проблема: меньше рекомендуемых 44 px. Футер на телефоне раскладывается рвано («Help» висит справа от текста).
- Исправить: минимальная высота интерактивной строки — 44 px. Футер на phone — столбиком: бренд, утверждение, затем ссылки по одной на строку.

### [Nit] Запись headroom «+62% / beyond −90%»
- Где: шапка счёта и большая цифра на 03, 05, 20, 30.
- Проблема: через слэш это читается как диапазон или дробь, «beyond +90%» звучит неуклюже. Без строки-расшифровки под ней формат непонятен, а в шапке её нет.
- Исправить: «Rise ↑ 62% · Fall ↓ >90%» (в шапке: «Headroom ↑62% ↓>90%» с `title` / visually-hidden расшифровкой).

### [Nit] Форматы денег непоследовательны
- Где: 21 («borrowing $560.00»), 06/29 («Return threshold $100.00»), история («$1,436»), превью («$11,300»).
- Проблема: целые доллары и центы смешаны без правила.
- Исправить: суммы ≥ $100 — без центов, меньше — с центами; в полях ввода — как ввёл пользователь.

### [Nit] «Disconnect wallet» на месте главного действия
- Где: верхняя панель при подключённом кошельке (20–34).
- Проблема: редкое действие набрано синей ссылкой в правом верхнем углу, на месте, где обычно стоит главное действие.
- Исправить: убрать в меню чипа кошелька (см. навигацию), рядом с «Copy address» и «My account».

## Что хорошо
- Превью «What changes» с Before/After, headroom и комиссией перед каждой подписью; на телефоне превью идёт перед кнопкой.
- Честные оговорки: «It’s a model, not a promise», «The past promises nothing», риски с ключом апгрейда программы на экране создания, «Crossfeed will never ask for your seed phrase».
- Свежесть данных («Updated 2 seconds ago»), бейдж здоровья с иконкой и словом, а не только цветом; «Venue health» сам раскрывается, когда площадке нужно внимание.
- Доступность: skip-link, видимый фокус 2 px на всех элементах, логичный порядок Tab, `aria-describedby` и `role="alert"` у ошибок суммы, axe чист почти везде, есть `forced-colors` и `prefers-reduced-motion`.
- Тёмная тема продумана и контрастна; единая типографика и сетка карточек.
- Таблица как альтернатива графику headroom, «What if» со слайдером и числовым полем.
