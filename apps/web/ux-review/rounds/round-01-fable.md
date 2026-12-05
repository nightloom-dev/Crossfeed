# Раунд 01 — fable
Оценка: 6/10

## Вердикт

Основа сильная: честный тон, «было → станет» перед каждой подписью, продуманная клавиатура и фокус, чистый axe, аккуратная тёмная тема, единая система компонентов. Но в ключевых местах про деньги и риск экран говорит не то, что происходит: оценка «Close everything» прячет, что владельцу придётся довнести USDC; результат проверки кошелька показывает две разные цифры «Kamino alone»; доходность на реальном счёте посчитана по вшитым ставкам и подписана как прошлый заработок; crash test не даёт вывода. К этому добавляются дефект сборки (полупрозрачные липкие панели без размытия в Chrome и Firefox: текст страницы просвечивает сквозь шапку счёта) и дыры в навигации (нет пути к своему счёту, нет подключения кошелька с телефона). Пока эти Major не закрыты, продукт пригоден к использованию, но с заметным трением и потерей доверия.

Не оценивал, потому что нет ни на снимках, ни в живой сборке: ход «Close everything» после старта, шаги 2–3 создания счёта, шаги открытия стратегии после первой подписи, ошибки транзакций, отложенное изменение настроек.

## Проблемы

### [Major] Липкие панели полупрозрачны без размытия: текст страницы просвечивает сквозь шапку счёта и нижнюю панель
- Где: все экраны, desktop и phone, обе темы; `.site-header`, `.nav-bottom` — `packages/ui/src/app.css:471-473`, `:685-687`. Видно на `07-history-example--phone.2.png`, `32-close-owner--phone.2.png`, `21-owner-overview-acting--desktop-dark.2.png`.
- Проблема: в собранном CSS (`/assets/index-*.css`) осталось только `-webkit-backdrop-filter`, свойство без префикса вырезано минификатором. В Chromium `getComputedStyle(...).backdropFilter === "none"`, а фон — 80–86% непрозрачности. При прокрутке строки страницы читаются сквозь «Healthy», «Headroom: …», «Close everything» и подписи нижней навигации. Самая важная строка экрана — статус риска — становится кашей, на телефоне это видно постоянно.
- Исправить: базовый фон панелей сделать непрозрачным (`background: var(--color-bg-page)`), а полупрозрачность и размытие включать только внутри `@supports (backdrop-filter: blur(1px))`. В исходнике поставить `-webkit-backdrop-filter` перед `backdrop-filter` (или задать цели сборки), чтобы стандартное свойство доживало до бандла. Добавить e2e-проверку вычисленного стиля.

### [Major] «Close everything»: крупная цифра «Back to your wallet» скрывает, что сначала нужно довнести USDC с кошелька
- Где: `/account/{id}/close`, `32-close-owner--desktop.1.png`, `08-close-example--desktop.1.png`; `apps/web/src/screens/Close.tsx:63-84`, текст `closeAll.topUp.body` (`packages/copy/src/messages/operations.ts:485`).
- Проблема: заголовок «Back to your wallet: $11,251» и шаг 4 «3,214.64 JLP · $11,251» посчитаны «as if that part of the collateral were sold», а предупреждение ниже говорит «Closing sells no collateral: the tool asks whether to send the missing USDC from your wallet». Сколько USDC нужно (≈ $2,749 у владельца, ≈ $20,000 в примере), есть ли они на кошельке и что будет при ответе «нет», не сказано. Это главный поток выхода (T4), и человек узнаёт о довнесении посреди процесса.
- Исправить: показывать то, что произойдёт на самом деле. В карточке «Estimate» три строки: «You send first: 2,749 USDC from your wallet», «You get back: 4,000 JLP (≈ $14,000)», «Net: ≈ $11,251 after $48.76 of fees and slippage». В шагах добавить явный шаг «Send 2,749 USDC from your wallet to repay the rest of the loan», а в последнем шаге писать весь залог: «4,000 JLP · $14,000». Под шагами — проверка баланса (числа баланса условные): «Your wallet holds 3,100 USDC: enough to finish.» или, блокируя старт, «Your wallet holds 120 USDC. Closing needs 2,749 USDC: add USDC to the wallet, or repay part of the loan first.»

### [Major] Результат проверки кошелька: две разные «Kamino alone», хедж, которого у посетителя нет, и новый риск роста без пояснения
- Где: `/check/example` и любой `/check/{wallet}`, `03-check-example--desktop.1.png`, `.2.png`; `apps/web/src/screens/Check.tsx:291-320` и `:368-437`, текст `headroom.compare` (`packages/copy/src/messages/account.ts:40`).
- Проблема: карточка «Kamino, JLP market» говорит «Kamino alone: Liquidation at −19%», а график ниже под той же подписью «Kamino alone» показывает −24%, потому что это уже другой, уменьшенный портфель. Фраза «Without Crossfeed, Phoenix would liquidate the hedge if crypto rose 14%, and Kamino the loan if it fell 24%» описывает хедж, которого у человека нет. Герой «+15% / beyond −90%» не объясняет, что +15% — новый риск: сегодня рост его позиции не угрожает. В примере стоит «your position», хотя выше сказано «not anyone’s wallet».
- Исправить: сравнивать то, что есть, с тем, что будет. Строки графика: «Your position today» (−19%, справа без предела) и «With a hedge and Crossfeed» (+15% / beyond −90%); строки «The same hedge without the autopilot: Kamino −24%, Phoenix +14%» убрать под раскрытие. Текст: «Today Kamino would liquidate your loan if crypto fell 19%. With a hedge and Crossfeed the portfolio holds through a fall of more than 90%. The price of that: a rise of more than 15% puts it at risk, because the hedge needs more margin as prices rise.» В примере: «this position» вместо «your position».

### [Major] Доходность на счёте подана как факт, хотя это оценка по вшитым ставкам; «Last 30 days» не является историей
- Где: обзор счёта и превью стратегии, карточка «Net yield»: `20-owner-overview--desktop.1.png`, `30-strategy-preview--desktop.2.png`; `packages/ui/src/account/Cards.tsx:27-50`, тексты `account.yield.last30`, `yield.estimate.note` (`packages/copy/src/messages/account.ts:152`, `:187`).
- Проблема: «18.1% a year» и «Last 30 days: +$167.67» выглядят как измеренный результат счёта. Признание «An estimate at fixed example rates: JLP yield 15%, loan interest 8.5%, funding 4% a year. The site does not read live rates yet» спрятано внутри раскрытия «Where the yield comes from». В превью стратегии, которая ещё не открыта, тоже стоит «Last 30 days: +$18.67». Рядом в рисках написано, что медиана 2026 года — 6.6%. Это прямо против принципа «честные цифры» и бьёт по доверию, когда человек сверит с Kamino.
- Исправить: пока ставки не читаются с цепочки, показывать «≈ 18.1% a year» с подписью на первом уровне: «Estimate at example rates, not this account’s earnings.» Строку «Last 30 days» убрать или заменить на «≈ $167.67 a month at these rates». Заголовок карточки: «Net yield, estimate». В превью стратегии рядом с оценкой поставить «Past years: 6.6% (2026), 16.8% (2025), 42.3% (2024), median».

### [Major] Crash test не даёт вывода: в сценарии по умолчанию счета заканчивают одинаково, в выдуманном «простой» счёт богаче
- Где: `/crash-test`, `09-crash-test--desktop.*.png`, `10-crash-test-liquidated--desktop.2.png`; `apps/web/src/screens/CrashTest.tsx`.
- Проблема: «5–6 February 2026», доигранный до конца: Net value $20,000 у обоих, «Liquidations: None / None», у простого счёта маржа даже выше (1,206% против 986%). Экран, который должен доказывать пользу, показывает, что автопилот сделал пять переводов и ничего не изменил. В «An invented 25% rise» простой счёт после ликвидации имеет $22,383 против $20,000, и единственное объяснение — мелкая сноска. Итога словами нет. График — линия цены SOL без осей и значений, подписи дорожек «PLAIN ACCOUNT» и «ACCOUNT WITH CROSSFEED» стоят далеко от своих меток, до нажатия Play линия почти невидима (особенно в тёмной теме).
- Исправить: над таблицей — блок итога, обновляемый по положению бегунка: «Plain account: Phoenix liquidated the hedge 7 hr 8 min in. That cost $143.12, and the account is now unhedged: from here its value follows crypto’s price.» / «Account with Crossfeed: no liquidation. The autopilot moved $6,438 in 4 transfers.» Для сценария без ликвидаций честно: «Neither account was liquidated here. Closest call for the plain account: Phoenix margin level 132% (liquidation at 100%).» (132% — условное число) и добавить строку таблицы «Closest to liquidation». Сценарий по умолчанию — тот, где разница видна. Открывать экран в конечном состоянии (бегунок справа), Play проигрывает с начала. Графику дать ось времени, подпись изменения цены и метки дорожек у самих рядов меток.

### [Major] У подключённого владельца нет пути к своему счёту вне экранов счёта
- Где: шапка и нижняя панель на `/help`, `/crash-test`, `/check/*`, `/new` (`33-create--desktop.1.png`); `apps/web/src/shell.tsx:84-108`, `apps/web/src/screens/Connect.tsx:123-141`.
- Проблема: глобальная навигация — «Wallet check, Crash test, Example account, Help», угол кошелька — адрес и «Disconnect wallet». Владелец, ушедший из счёта в Help через подвал или нажавший логотип, не имеет ни одной ссылки назад: есть только «Example account». Обратно: на экранах счёта нет Help. «Disconnect wallet» при этом — самая заметная синяя ссылка шапки.
- Исправить: при подключённом кошельке с найденным счётом первым пунктом глобальной навигации и нижней панели ставить «My account» (вместо или перед «Example account»). Угол кошелька сделать кнопкой-меню с адресом: «My account», «Copy address», «Disconnect». В навигацию счёта на desktop добавить «Help».

### [Major] С телефона кошелёк подключить нельзя, а страница советует «Install one and reload the page»
- Где: `/connect`, phone (`11-connect--phone.1.png`); `apps/web/src/screens/Connect.tsx:14-18`, `:45-70`, текст `wallet.none.body` (`packages/copy/src/messages/entry.ts:175`).
- Проблема: в мобильном браузере нет расширений, поэтому человек всегда видит «No Solana wallet was found in this browser. Install one and reload the page.» и три ссылки на страницы загрузки. Про встроенный браузер кошелька ничего нет, как и поля, чтобы открыть свой счёт по адресу только для чтения. Персона «настраивает с компьютера, следит с телефона» упирается в стену.
- Исправить: на сенсорных устройствах показывать: «On a phone, open Crossfeed inside your wallet app.» и кнопки «Open in Phantom», «Open in Solflare» (deep link с текущим адресом страницы), ниже ссылки установки. Отдельным блоком: «Just want to look? Paste an account or wallet address.» с полем и кнопкой «View». После подключения возвращать на экран, с которого пришли.

### [Major] Когда автопилот действует, ответ на вопрос «нужно ли мне что-то делать» лежит ниже первого экрана
- Где: обзор счёта в состоянии «Watch», `21-owner-overview-acting--phone.1.png` … `.3.png`, `--desktop.1.png`.
- Проблема: в шапке только «Watch» и «Autopilot acting». Что именно происходит («The autopilot is borrowing $560.00 on Kamino and adding it to Phoenix», причина, результат), написано в карточке «Autopilot»: на телефоне это третий экран прокрутки после графика, Net value и Net yield, на desktop 1280×800 карточка обрезана сгибом. «Watch» читается как глагол без объекта. Текст «A venue is outside its settings. The autopilot is fixing it or has warned you.» не говорит, какое из двух. Это самый нервный момент продукта (T9).
- Исправить: когда `acting` не пуст или здоровье не «Healthy», первым блоком под заголовком «Overview» ставить баннер: «The autopilot is adding $560.00 to Phoenix margin. Margin level fell to 500%, below your 600% minimum. You don’t need to do anything.» На телефоне карточку «Autopilot» в этом состоянии поднимать над графиком. Описание здоровья развести по режимам: «Phoenix is below its minimum. The autopilot is topping it up now.» (Protect) и «Phoenix is below its minimum. The autopilot has warned you: add margin yourself.» (Warn only).

### [Major] То, что программа не в mainnet, сказано только в Help
- Где: вся оболочка; Help → «What’s real»: «The Crossfeed program isn’t on Solana’s mainnet yet, so there are no real accounts so far.»; CTA «Create an account» на `/check/*`, `/connect`, `/new`.
- Проблема: посетитель проходит проверку кошелька, нажимает «Create an account», подключает кошелёк с настоящими деньгами и нигде не видит, что продукт ещё не работает в основной сети и нет аудита. Он узнаёт об этом из ошибки либо не узнаёт вовсе. Для финансового продукта это прямой удар по доверию.
- Исправить: постоянная плашка в шапке, пока программа не развёрнута: «Preview» с подсказкой «The program isn’t on Solana mainnet yet. Nothing here moves real money.» На `/connect` и `/new` та же фраза строкой над действиями, а кнопку «Create account» заменить на недоступную с причиной «Available when the program is live on mainnet».

### [Minor] Запись запаса хода «+62% / beyond −90%» трудно читать
- Где: герой карточки «Headroom», шапка счёта, строки «было → станет»; `packages/ui/src/app.css:1563`.
- Проблема: два числа через косую черту без подписей; порядок «рост / падение» обратен оси графика и столбцам таблицы («Crypto falls | Crypto rises»). «beyond −90%» — не число, а у здорового счёта герой превращается в «beyond +90% / beyond −90%» кеглем 48px и на телефоне рвётся на две строки. В таблице превью «beyond +90% / beyond −90%» переносится в три строки.
- Исправить: две подписанные цифры в порядке оси: «Fall» — «over 90%», «Rise» — «62%»; под ними прежняя фраза. В шапке и превью короткая форма: «Headroom: −90%+ … +62%».

### [Minor] Шапка счёта на телефоне занимает до четверти экрана
- Где: phone, экраны владельца (`23-deposit-filled--phone.2.png`, `28-loan-filled--phone.2.png`); `packages/ui/src/app.css:580-590`.
- Проблема: липкая часть — четыре строки (Account + адрес, Healthy, Headroom, Updated + «Close everything»), около 150px, плюс нижняя панель 57px: на 390×844 это четверть высоты, на 320×568 — больше трети. Формы с превью читаются через узкую щель.
- Исправить: при прокрутке сворачивать шапку в одну строку: значок здоровья, «−90%+ … +62%», справа «Close everything». Адрес и «Updated now» оставить в развёрнутом состоянии наверху страницы.

### [Minor] Экран автопилота дважды показывает одни и те же шесть параметров
- Где: `/account/{id}/autopilot`, `29-autopilot-owner--desktop--unfolded.2.png`, `.3.png`.
- Проблема: «Advanced settings» (значения только для чтения) и сразу под ним «Change the settings» (те же поля с теми же пояснениями). Непонятно, где менять, страница вдвое длиннее. В примере карточки режимов выглядят как выбираемые, хотя это список.
- Исправить: одно раскрытие «Settings» со значениями и кнопкой «Edit» в заголовке; по «Edit» строки превращаются в поля на месте, внизу «What changes» и «Sign». В примере неактивным режимам дать приглушённый вид без рамки-кнопки.

### [Minor] Экран успеха после подписи не закрывает операцию
- Где: `27-withdraw-done--desktop.1.png`; `apps/web/src/screens/Withdraw.tsx:115`, тексты `funds.withdraw.done.*`.
- Проблема: «Funds withdrawn. 100 USDC was sent to your wallet.» без ссылки на транзакцию (подпись есть в состоянии), без итоговых чисел, которые обещало превью, без знака успеха. Вторая кнопка «Withdraw» двусмысленна.
- Исправить: значок успеха в заголовке; строка «Phoenix margin level is now 829%. Headroom is unchanged.»; ссылка «View transaction» (Solscan); кнопки «Back to overview» и «Withdraw more». То же для пополнения, займа, настроек.

### [Minor] Форма займа не говорит, куда придут деньги и сколько они стоят
- Где: `/account/{id}/loan`, `28-loan-filled--desktop.1.png`.
- Проблема: «Borrow USDC against collateral», «Available: 3,000 USDC». Не сказано, что USDC останутся свободным остатком счёта (это есть только в тексте успеха), нет ставки (8.5% видна лишь в раскрытии на обзоре), нет объяснения, чем ограничено «Available».
- Исправить: под выбором действия: «Borrowed USDC stays in the account as free USDC. Interest: 8.5% a year, about $3.54 a month on $500.» Под полем: «Available: 3,000 USDC, up to your 50% borrow cap».

### [Minor] Превью стратегии: непонятное предупреждение, размытая кнопка, противоречие с глоссарием
- Где: `/account/{id}/strategy`, `30-strategy-preview--desktop.3.png`; тексты `packages/copy/src/messages/operations.ts:122`, `:89`, `glossary.ts:121`.
- Проблема: «The account does not pin Phoenix’s BTC market, so the template cannot open this short.» — жаргон, стоит в самом низу и не говорит ни последствия (доля BTC останется без хеджа), ни что делать. Кнопка «Open» без объекта. Глоссарий: стратегия «opens with one signature», экран: «it needs 5 signatures». «the worst 41.7% a year» без минуса читается как доход.
- Исправить: предупреждение поднять к карточке «What’s inside»: «The BTC short can’t be opened: this account isn’t connected to Phoenix’s BTC market. About 10% of your JLP’s crypto stays unhedged. Connect the market first, or open without it.» (долю подставлять из расчёта) с кнопкой «Connect BTC market». Кнопка: «Open Hedged JLP · 5 signatures». Глоссарий: «…that opens in a few signatures.» В рисках: «the worst lost 41.7% a year».

### [Minor] В истории у действий автопилота нет причины и цены
- Где: `/account/*/history`, `07-history-example--desktop.1.png`; `packages/ui/src/view/history.ts:59-80`.
- Проблема: запись показывает «что» и «до → после», но не «почему» (тексты `autopilot.action.*.why` есть и используются только в живой карточке) и не «сколько стоило», хотя это принцип 3. Зато в каждой записи повторяется «Triggered by Cros…1111. Anyone can trigger protection; the program decides what to do.»
- Исправить: вторая строка записи: «Why: Phoenix margin level fell to 595%, below the 600% minimum.» Третья: «Cost to you: $0.00. The bot paid the network fee.» Пояснение про ботов вынести один раз под заголовок экрана, в записи оставить «Triggered by Cros…1111».

### [Minor] Пустой счёт: главное действие не то, которое советует экран
- Где: `31-empty-account--desktop.1.png`, `--phone.1.png`; `apps/web/src/screens/Account.tsx:172`.
- Проблема: чёрная основная кнопка — «Add funds», рядом «Withdraw» (выводить нечего), а рекомендованный шаг «Open a strategy» — серая вторичная кнопка в узкой карточке.
- Исправить: в пустом счёте «Open a strategy» сделать основной, «Add funds» вторичной, «Withdraw» скрыть. Текст: «Your account is empty. Open the Hedged JLP strategy, or add funds and set positions up yourself.»

### [Minor] Неверный адрес в ссылке молча показывает главную страницу
- Где: `/account/abc`, `/check/abc`, `/account/example/deposit`; `apps/web/src/App.tsx:108-131`, `apps/web/src/route.ts`.
- Проблема: по `/account/abc` рисуется лендинг с заголовком вкладки «Overview — Crossfeed» и навигацией счёта, ведущей в никуда. По `/account/example/deposit` — обзор с заголовком «Add funds». Опечатка в адресе не объясняется.
- Исправить: отдельное состояние: «This isn’t a Solana address. Check the link, or paste the address again.» с полем и кнопкой «Check»; заголовок вкладки «Not found — Crossfeed»; навигация глобальная.

### [Minor] Формы: один и тот же выбор оформлен по-разному, мелкие сбои состояния
- Где: `22`–`28`, desktop и phone.
- Проблема: «Where to» в пополнении — сегментный переключатель, «From» в выводе и «What to do» в займе — стопка радиокарточек. На одном экране два вида сегментов: «Add funds | Withdraw» без галочки и «Kamino collateral | Phoenix margin» с галочкой. При ошибке «More than is available. The maximum is 500 JLP.» карточка справа всё ещё просит «Enter an amount to see what changes.» Сумма в JLP без долларового эквивалента. Комиссия то «$0.002», то «0.000005266 SOL». Заголовок «Add funds», вкладка «Add funds», кнопка «Add funds».
- Исправить: для выбора площадки везде радиокарточки с остатком в строке («Phoenix margin · 420 USDC available»); вкладки «Add funds | Withdraw» оформить как вкладки (подчёркивание), а не как сегмент. При ошибке суммы: «Fix the amount to see what changes.» Под полем: «≈ $422». Комиссию показывать одинаково: «$0.002 (0.000005 SOL)».

### [Minor] Раскрытые детали обзора: шкалы площадок и строки денег читаются с трудом
- Где: `05-account-example--desktop--unfolded.2.png`, `.3.png`.
- Проблема: шкала Phoenix идёт справа налево (1,500% → 600%), шкала Kamino — слева направо; засечки «70%», «85%», «900%», «600%» без подписей. «Earning: 200% of net value» непонятно без объяснения плеча. В позициях «101.2889 SOL$18,232» слиплось. Заголовок «Details» из фразы «Details show each coin separately» на экране не существует.
- Исправить: подписать засечки («target 70%», «repay above 85%», «top up below 600%») и добавить на обеих шкалах отметку «liquidation» у опасного края. Текст: «$40,000 is earning yield: 2× your net value, because of the loan.» Размер позиции: «101.2889 SOL · $18,232». Фразу про монеты убрать, пока раздельного расчёта нет.

### [Minor] Чужой счёт: посетителю показаны действия владельца
- Где: `34-stranger-deposit--desktop.1.png`; `apps/web/src/shell.tsx:108-120`, `:197-206`.
- Проблема: не-владелец видит вкладки «Funds» и «Loan», ведущие в тупик «View only. This isn’t your account. Only the owner can act.», и кнопку «Close everything» в шапке. Пометка «View only» мелкая и серая.
- Исправить: для не-владельца навигация как у примера (Overview, Autopilot, History); «Close everything» скрыть; «View only» показать значком-плашкой рядом с адресом. В тупике дать выход: кнопка «Go to my account».

### [Minor] Ширина на desktop: то пустая правая половина, то строки по 150 знаков
- Где: 1280px: автопилот, «Close everything», стратегия (колонка ~700px, справа пусто); «Create your account», история (строки на всю ширину 1136px); раскрытый обзор (под левой карточкой пустота высотой в экран).
- Проблема: непоследовательная мера строки и неиспользованное место; длинные строки рисков читать тяжело.
- Исправить: текстовым карточкам ограничить меру ~70ch. На автопилоте и стратегии справа закрепить сводку («What changes», текущие значения, кнопку подписи). В обзоре «Where your money is» и «Venue health» при раскрытии переносить под карточку запаса хода.

### [Minor] Help: перевёрнутая иерархия заголовков, маркеры вылезают за колонку
- Где: `/help`, `12-help--desktop.1.png`, `--phone.1.png`; `apps/web/src/web.css:594-631`.
- Проблема: заголовки разделов (жирные 24px) тяжелее заголовка страницы «Help»; маркеры списков стоят левее края колонки и на телефоне прижаты к краю экрана; оглавление рвётся на строки с дырами. Главный факт для доверия («There has been no outside audit yet», один ключ обновления) утоплен в середине.
- Исправить: списки с внутренним отступом (`padding-inline-start: 1.25em`); h2 на ступень легче h1; оглавление — столбцом на телефоне и одной строкой-чипами на desktop; «What’s real» поставить первым разделом.

### [Nit] Мелочи текста и форматов
- Где: разные экраны.
- Проблема: даты в трёх форматах («5–6 February 2026», «February 5–6, 2026», «Feb 5, 2026»). Время в истории без часового пояса. Подпись нижней панели «Example account» в две строки. Значок «Wallet check» — галочка, читается как «выбрано». На формах владельца axe: heading-order («What changes» перескакивает уровень).
- Исправить: один формат дат («Feb 5–6, 2026»); «1:32 PM (your time)» в подзаголовке дня; подпись «Example»; значок лупы или кошелька; «What changes» сделать h2.

### [Nit] Мелкие цели касания и ползунки
- Где: phone; подвал, crash test, обзор.
- Проблема: ссылки подвала высотой 20px; бегунок crash test — 16px; заголовки раскрытий «WHERE YOUR MONEY IS» кликабельны полосой 28px, хотя вся карточка выглядит кнопкой; сегменты «Chart | Table» — 36px. Заливка ползунка «What if» идёт от левого края, а не от нуля, и читается как прогресс.
- Исправить: минимальная высота 44px для всех целей на телефоне; раскрывать карточку по нажатию на всю шапку карточки; заливку ползунка вести от отметки 0 к бегунку.

## Что хорошо

- «Было → станет» с выделением ухудшившихся строк и словами «Risk goes up / Risk goes down» перед каждой подписью; строка «To your wallet 4vJ9…kLKi. The account can’t send anywhere else.»
- Честный тон: риски перед созданием счёта, признание ключа обновления и отсутствия аудита, «It’s a model, not a promise».
- Риск передан не только цветом: значок, слово и форма; есть табличный вид графика; «What if» объясняет словами, что сделает автопилот.
- Доступность: чистый axe почти везде, заметное кольцо фокуса, skip link, фокус на заголовке после перехода, нет горизонтальной прокрутки от 320px.
- Тёмная тема ровная, контраст выдержан; состояния ожидания подписи и ошибки чтения сети написаны по-человечески («This doesn’t affect your funds»).
- «Close everything» есть в шапке каждого экрана счёта, включая телефон; режимы автопилота описаны одной фразой каждый, ослабление защиты отложено и объяснено.
