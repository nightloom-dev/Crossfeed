# Solana Hackathon: Perps and Prediction Markets — сводка

Источник: https://hackathons.solana.com/hackathons/perps-and-prediction-markets
Собрано: 2026-12-02. Только факты со страницы хакатона и страниц, на которые она ссылается. Ничего не добавлено от себя.

---

## 1. Основное

- **Название:** Perps and Prediction Markets
- **Слоган:** "Long the future. $50K in prizes. One week to build perpetuals and prediction markets on Solana."
- **Статус:** LIVE (старт 1 декабря 2026, анонс в X от @solana)
- **Призовой фонд:** $51,000 = $50,000 main track + $1,000 bounties
- **Зарегистрировано:** 1,276 (на 2026-12-02)
- **Сабмитов:** 50 (на 2026-12-02)
- **Дедлайн сабмитов:** вторник, 8 декабря 2026, 4:00pm ET
- **Судейство:** до 15 декабря 2026. Победители объявляются на странице хакатона.
- **Организатор main track:** Solana Foundation

## 2. Main track — $50,000

Выдаёт Solana Foundation, судят все сабмиты.

| Место | Приз |
|---|---|
| 1st | $9,900 |
| 2nd | $9,000 |
| 3rd | $8,500 |
| 4th | $8,000 |
| 5th | $7,500 |
| 6th | $7,100 |

### Судьи / партнёры main track ("Judging the main track")

| Партнёр | Сайт | Что это (по их сайту) |
|---|---|---|
| Phoenix | https://phoenix.trade/ | Fully on-chain perpetuals exchange на Solana. Перпы на крипту, акции, золото и pre-IPO, 24/7, до 40x плеча. Order book, Cross margin, TWAP. Комиссия 0.035%. |
| World | https://world.xyz/ | "World - Trade Everything". Prediction markets: Yes/No позиции, 24/7, рынки по спорту, крипте, финансам, политике. Разделы Trending / Live / Upcoming / Sports / Crypto, "Up & Down" рынки. |
| Solflare | https://solflare.com/ | Self-custody кошелёк Solana (extension + mobile). Есть Perps (long/short с плечом), Swap, Staking, Magic AI (AI для on-chain действий), Card, Borrow, Private Mode. |

Анонс (X, @solana, 1 Dec 2026): "The Solana perps and prediction markets hackathon is now live. With participation and judging from @PhoenixTrade, @world_xyz, @solflare, and more."
Launch video: https://x.com/solana/status/2127781103926952198 (видео не транскрибировано).

## 3. Что строить (дословно со страницы)

> Perpetuals and prediction markets already trade on Solana. Build what makes them better, easier or more useful:
>
> - **Perpetuals:** perp DEXs and order books, margin and risk engines, liquidations and keepers
> - **Prediction markets:** new market designs, AMMs and market makers, resolution and oracles, tools for creating markets
> - **Trading:** terminals, aggregators and routers, bots and agents, mobile trading
> - **Infrastructure:** price feeds, data and analytics, risk dashboards, settlement
> - **Consumer:** social and copy trading, markets inside the apps people already use
>
> Pick one wedge and make it excellent.

How to win:
> Build a perpetuals or prediction markets product on Solana that people would actually use. Start something new, or add a feature to a project you already have: judges score what you build during the hackathon.

## 4. Критерии судейства (дословно)

> One question: could this be a real product that people will actually use? Judges look for a real user and problem, a working end-to-end demo, a reason it belongs on Solana, and quality of execution. If you're extending an existing project, judges score what you built during the hackathon, so make it clear what's new.

Итого 4 критерия:
1. Реальный пользователь и реальная проблема
2. Рабочее end-to-end демо
3. Причина, почему это на Solana
4. Качество исполнения

Из общего гайда платформы (/how-it-works): судьи main track назначаются Solana Foundation, ставят оценки от 1 до 10.

Спонсорские баунти судит и выплачивает каждый спонсор сам. С победителями связываются через сайт.

## 5. Правила сабмита и eligibility

Сабмит:
- Зарегистрироваться, затем Submit Project до дедлайна
- Минимум одна ссылка: GitHub, live demo или видео
- Тиммейтов приглашают из формы сабмита
- Редактировать можно до закрытия сабмитов
- Если строите на существующем проекте: в описании указать, что добавлено за хакатон

Eligibility:
- Индивидуально и командами, один сабмит на команду
- Новые проекты и новые фичи к существующим проектам. Засчитывается только работа, сделанная во время хакатона
- Open-source компоненты можно, если это указано

Что можно приложить (из /how-it-works, всё опционально):
- GitHub repo (open-source код)
- Live demo (devnet или mainnet)
- Pitch video (максимум 3 мин)
- Technical video (5 мин, разбор кода)
- Team members (инвайт по username)
- Sponsor tracks (до 3 треков)

Проекты приватные до конца судейства. Публичный список сабмитов (/projects) сейчас пуст: "Projects become visible after the submission period ends."

## 6. Sponsor bounties

### 6.1 Best use of the pm-AMM by PREDICT — $1,000 (спонсор: Spark)

> Build a product that uses the $PREDICT pm-AMM as a core part of how it works. The pm-AMM is an automated market maker built for outcome tokens on Solana.

**Eligibility:**
- pm-AMM должен быть core частью продукта, не побочной фичей и не моком
- Рабочий код, публичный репо и короткое демо

**Критерии (порядок со страницы):**
1. **Traction (самый большой вес):** сколько реальных пользователей привели. Судят реальные on-chain результаты, не планы: число пользователей, трейдов, объём и fees на pm-AMM. "Show us the numbers."
2. **Why the pm-AMM:** показать понимание технологии; объяснить, почему pm-AMM лучше для продукта, чем альтернативы (order book, LMSR, constant-product AMM, parimutuel…), и что он даёт, чего они не дают.
3. **Narrative:** почему продукт важен, почему сейчас, почему людям будет не всё равно.
4. **Depth of pm-AMM integration:** насколько интеграция центральная и качественная.
5. **Product today:** что работает сейчас, end to end.
6. **Standalone potential:** может ли стать реальным проектом после хакатона.

**Приз:** $1,000 как инвестиция в проект (не грант) + поддержка команды Spark для рейза до $25,000 на Backable. Если никто не пройдёт eligibility, победителя не будет. Финансируется из treasury $PREDICT через futarchy proposal #002 (MetaDAO, https://metadao.fi/decisions/predict-002, статус Passed, создан 25 Sep 2026).

**Ссылки:** pm-AMM https://predict-pm-amm.dev/ · X @Predict_PM_AMM · Telegram (вопросы) https://t.me/sparkdotfun/4496 · Spark https://justspark.fun/ · X @JustSparkIdeas

Spark о себе: "We're funding (bold) ideas - and look for builders to bring them to life."

### 6.2 Free RPC — OrbitFlare (инфраструктура, не судится)

- Developer plan ($49/мес) бесплатно на 1 неделю с начала хакатона. Low-latency Solana RPC и WebSocket на их нодах.
- Как получить: зарегистрироваться на orbitflare.com → Discord (https://discord.gg/orbitflare) → support ticket с email аккаунта и названием хакатона → апгрейд до Developer на 7 дней, без карты.
- "Nothing to judge here". Упомянуть их в сабмите, если помогли.
- SDK: Rust, TypeScript, Go. Docs: https://docs.orbitflare.com/
- О компании: ultra low latency RPC, real-time стриминг данных от raw shreds до decoded/enriched транзакций, dedicated nodes в 11 регионах. Также RPC для BNB Chain, Polygon, Robinhood Chain.

### 6.3 Free Helius RPC — Helius (инфраструктура, не судится)

- Developer plan ($49/мес) бесплатно на 1 месяц: 10M credits/мес, 50 RPS, staked connections.
- Как получить: бесплатный аккаунт на https://dashboard.helius.dev/signup → написать Brady в Telegram @bradyowen с email → апгрейд на месяц.
- "Nothing to judge here". Упомянуть их в сабмите, если помогли.
- Docs: https://www.helius.dev/docs

## 7. Ресурсы со страницы

- Launch video: https://x.com/solana/status/2127781103926952198
- Solana Playground: https://playground.solana.com/ — писать, билдить и деплоить Solana программы в браузере, встроенный AI ассистент, без установки.

## 8. pm-AMM (PREDICT) — техническая сводка

Источники: https://predict-pm-amm.dev/ и https://predict-pm-amm.dev/hackathon.md

### Суть
- Prediction markets сейчас почти полностью на order books, не на AMM. Причина: outcome токены (платят $1 или $0) становятся волатильнее около 50% и ближе к дедлайну. Constant-product и LMSR дают плохо подходящую ликвидность, LP почти гарантированно теряют всё к экспирации.
- pm-AMM: Moallemi & Robinson (Paradigm, Nov 2024), на основе LVR. "Uniform AMM": ожидаемые потери на арбитраж — постоянная доля стоимости пула при любой цене.
- Модель: исход решается тем, окажется ли underlying score (разница очков, отрыв в голосах, цена минус страйк) выше нуля (Gaussian score dynamics). Ликвидность сконцентрирована около 50%, убирается на краях.
- **Static pm-AMM:** uniform LVR по ценам, но потери ускоряются ближе к экспирации.
- **Dynamic pm-AMM:** ликвидность масштабируется как √(T − t). Потери постоянны во времени, стоимость пула падает линейно, LP в ожидании заканчивают с половиной начального капитала (а не с нулём). Выведенная ликвидность непрерывно возвращается LP.
- Ограничение модели: оптимален для рынков, которые ведут себя как random walk (счёт в баскетболе, отрыв в голосах), хуже для разовых сюрпризов (землетрясение до даты).

### Что задеплоено
| | |
|---|---|
| Program | Одна Anchor программа, 34 инструкции |
| Program ID (devnet и mainnet) | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` |
| Collateral | USDC (mainnet), mock USDC `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` с faucet (devnet), 6 decimals |
| Swap fee | 2% на USDC leg, 50% protocol / 50% создателю рынка. YES↔NO свопы бесплатны |
| Settlement | 1 winning token = 1 USDC без комиссии. YES + NO всегда можно погасить 1:1 в USDC |
| Solvency | Каждый своп проверяется on-chain: vault покрывает все winning токены |
| Tests | 266 (Rust unit, TS integration, Python reference oracle) |

### Примитивы (6)
| Примитив | SDK | Когда |
|---|---|---|
| Binary market | `send.createMarket` (`initialPriceBps` 100..9900, default 50%) | YES/NO вопрос с пулом с t=0 |
| Multi-outcome group | `flows.createGroup` (2..32 ног) | "кто победит?" с N ответами, каждая нога — бинарный рынок |
| Commitment vault | `send.createVault` → `vaultCommit` → `launchVaultMarket` | толпа сначала фондирует ликвидность, рынок запускается при достижении цели, коммиттеры становятся LP |
| Multi-outcome vault | `send.createVaultGroup` → … (2..8 ног) | то же для N исходов |
| Bet vault | `send.createBetVault` → `betCommit` → `launchBetVault` → `resolveBetVault` → `settleBetVault` → `claimBet` | ставки между друзьями / 1v1: ставки задают odds, победитель забирает банк, часть банка становится AMM для других (allowlist до 8 ключей) |
| Trading / LP | `send.swap`, `depositLiquidity`, `withdrawLiquidity`, `redeemPair`, `claimWinnings`, `claimLpResiduals` | всё, что торгует или даёт ликвидность |

Математика без chain dependency: `@pm-amm/sdk/math` (`priceFromReserves`, `estimateSwapOutput`, `poolValue`, `simulateLpDeposit`…).

### Известные ограничения (со страницы pm-AMM)
- **Централизованное разрешение:** resolution authority (создатель рынка) выбирает исход вручную после `endTs`. Нет оракула, timelock или dispute.
- **Single-key upgrade authority**, нет multisig.
- **Нет внешнего аудита.**
- **Multi-outcome drift:** сумма вероятностей = 1 только при seeding и resolution, между трейдами — на арбитраже.

### Чего не хватает (по словам самих PREDICT, "good places to start")
- Resolution: oracle adapters, dispute windows, permissionless fallback
- Multi-outcome coherence: off-chain keeper, держащий сумму вероятностей = 1
- Apps: рынки между друзьями, спорт, live события
- Tooling: индексеры, аналитика, LP дашборды, SDK на других языках

### Идеи из их hackathon.md (раздел "Ideas")
- Resolution: oracle adapter (Pyth / Switchboard для "SOL > $X by date"), dispute window, AI или multisig resolver
- Apps: рынки между друзьями (bet vault + Telegram / mini-app), live спорт/события, рынок на каждый GitHub issue или твит
- Agents: market-making / арбитраж бот, агент, создающий рынки из новостей, LLM, торгующая по своим прогнозам
- Multi-outcome coherence keeper
- Tooling: indexer, LP дашборды, Python / Rust клиент

### Builder kit (devnet)
- Faucet: `POST https://pm-amm-devnet.vercel.app/api/faucet` `{"wallet":"<pubkey>"}` → 1,000 mUSDC (+ devnet SOL если мало). 1 claim/кошелёк/час.
- Quickstart: `quickstart/index.cjs` — от нуля до live рынка за 5 минут.
- Burner wallet kit: каждый посетитель получает кошелёк в браузере, автоматически пополненный (1,000 mUSDC + 0.02 SOL), трейд в один тап без попапов. Нужно, потому что жюри не будет ставить кошелёк и переключать его на devnet.
- Полный цикл create → trade → resolve → claim ~5 минут. Рынок ≥ 300 сек, commit window vault ≥ 60 сек. Имя рынка 1..64 байт.
- На devnet ~46 просроченных тестовых рынков.
- Что сдавать (по hackathon.md): рабочее приложение, которое любой может открыть (deployed URL на devnet, желательно с burner wallets) + репо. Видео — бонус, не замена.
- Gotchas: `@anchor-lang/core` — CommonJS (проблемы с ESM); в браузере нужен `Buffer` polyfill; одна копия `@solana/web3.js`; `send.swap` и `send.redeemPair` принимают raw units (6 dp), остальные `send.*` — human units; для квотов использовать `pm-amm-helpers.ts` (иначе `SlippageExceeded (6007)`); публичный devnet RPC рейт-лимитит (429); `ix.swap` требует оба YES и NO token accounts.
- Поддержка: Telegram @mathis_btc, issues на GitHub.

### Ссылки pm-AMM
- GitHub: https://github.com/sparkfun-labs/pm-amm
- Builder kit для агентов: https://predict-pm-amm.dev/hackathon.md
- llms.txt: https://predict-pm-amm.dev/llms.txt
- SDK quickstart: https://github.com/sparkfun-labs/pm-amm/blob/main/packages/sdk/README.md
- API reference: https://github.com/sparkfun-labs/pm-amm/blob/main/doc/api-reference.md
- npm: https://www.npmjs.com/package/@pm-amm/sdk
- Reference app (devnet): https://pm-amm-devnet.vercel.app/
- Bet vault design: https://github.com/sparkfun-labs/pm-amm/blob/main/doc/bet-vault-v2.md
- Paper: https://www.paradigm.xyz/writing/pm-amm
- $PREDICT — governance токен, futarchy на Futard.io. DAO получает 50% всех swap fees.

## 9. Контекст платформы (hackathons.solana.com)

- Формат: темы предлагает и голосует комьюнити, спонсоры фондируют баунти (USDC в on-chain escrow), при ~$50k запускается хакатон. Одновременно live только один хакатон платформы.
- Победители main track получают выплату от Solana Foundation; спонсорские — из on-chain escrow на кошелёк победителя.
- После судейства проекты можно сделать публичными, победители показываются всегда.

### Предыдущий хакатон того же формата: Stocklana (completed, Oct 2026)

Тот же шаблон страницы и тот же вопрос судейства ("could this be a real app that people will actually use?"). $126,000 ($100k main + $26k bounties), 1,181 регистраций, 604 сабмита. Победители main track:

| Место | Проект | Описание (со страницы) |
|---|---|---|
| 1st · $35,000 | Roster Finance | Плечо на акции без маржинальной ликвидации. Полностью обеспеченные опционы на токенизированные акции, расчёт в самом stock token. Макс. убыток = премия. Oracle-free settlement. 14 рынков live, включая pre-IPO токены PreStocks. |
| 2nd · $20,000 | Draw | Тратить токенизированные акции, не продавая их. |
| 3rd · $15,000 | Neo | Personal finance app: доступ к US акциям для людей вне США. Spend, Save или портфель акций/ETF с ребалансировкой. |
| 3rd · $15,000 | CRESCO | Финансовая самостоятельность для молодёжи в рамках, заданных семьёй; Solana обеспечивает права там, где двигается демо-капитал. |
| 3rd · $15,000 | Xorr Finance | AI агенты торгуют токенизированными US акциями, каждый со своего кошелька, в рамках правил пользователя и on-chain разрешения, отзываемого одним тапом. Live на mainnet: xStocks и pre-IPO через Jupiter, с Pyth. |

Победители спонсорских треков Stocklana: AgarIPO.com, Precall IPO, Pretape (PreStocks); Tearsheet (Tessera); Afterhours (Clawpump); BubbleStocks, Juno, Continuity, Plinto, Gabox (Meteora DBC); Coupon (Pyth).

### Другие хакатоны на платформе сейчас
- LIVE: "Long Tail" (Coingecko API + Superteam), Dec 1–15, 2026, $25K USDC + API plans — trading tools, analytics, AI agents, consumer apps на данных Coingecko.
- Seeking sponsors: Consumer Apps on Solana Mobile; Tokenized Real-World Assets; Agentic Payments.
