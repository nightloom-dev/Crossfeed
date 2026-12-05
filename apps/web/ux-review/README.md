# Цикл UX-ревью web-приложения

Цель: довести UX и UI `apps/web` до оценки 9/10. По кругу:

1. **Ревью.** Два независимых агента-ревьюера, параллельно: `opus` (effort `high`) и `fable` (effort `high`). Каждый критически проверяет UX и UI, ставит оценку от 1 до 10 и пишет, что плохо и что поменять.
2. **Правки.** Основная сессия разбирает оба отчёта и исправляет. Что не исправлено — записано с причиной.
3. Следующий раунд.

**Раунд пройден**, если обе оценки ≥ 9. **Цикл закончен**, когда пройдены два раунда подряд, или после 20-го раунда (тогда — стоп, что бы ни было).

Состояние — в `state.json`; отчёты и списки правок — в `rounds/`. Если сессия упёрлась в лимиты, её продолжают таймеры (00:40 и 06:00 по Киеву): они читают этот файл и `state.json` и идут дальше с того места, где остановились.

## Вне скоупа

**Лендинг, домашняя страница `/`**: его потом полностью переделают отдельно. Его не снимаем, не оцениваем и не правим: `Home`, `Proof`, `ExampleFigure` в `src/screens/Check.tsx`, `src/screens/Flow.tsx`, стили `.landing*`, `.home-section`, `.proof` и схемы потока в `src/web.css`, тексты главной в `@ballast/copy`. Общие части (шапка, навигация, подвал, компоненты `@ballast/ui`) в скоупе, хотя видны и на лендинге.

Результат проверки кошелька `/check/{wallet}` — отдельный экран, он в скоупе.

## Подготовка раунда NN

```bash
apps/web/ux-review/run.sh round-NN
```

Собирает WebAssembly (если нет), приложение, снимает все экраны (`capture.e2e.ts`) в `ux-review/shots/round-NN/` (не в git) и пишет там `INDEX.md`: список экранов, файлы тайлов, текст страницы, axe, проблемы раскладки, ошибки консоли. В конце поднимает `vite preview` свежей сборки на `http://127.0.0.1:4182` для живой проверки.

Экраны: результат проверки кошелька (пример и ошибка RPC), пример счёта (обзор, автопилот, история, закрытие), crash test (как открыт и с ликвидацией), подключение кошелька, помощь; как владелец на тестовой цепочке (`e2e/chain.ts`, `e2e/owner.ts`): обзор (спокойно и когда автопилот действует), пустой счёт, пополнение (пусто, заполнено, больше доступного), вывод (превью, ожидание подписи, успех), заём, автопилот владельца, превью стратегии, закрытие, создание счёта, чужой кошелёк. Десктоп 1280×800 и телефон 390×844 в светлой теме, часть — в тёмной на десктопе; где есть свёрнутое — ещё и развёрнутым.

## Запуск ревьюеров

Два вызова `Agent` в одном сообщении, `subagent_type: general-purpose`, `effort: high`, `model: opus` и `model: fable`. Промпт — ниже, с подставленными `NN`, `<reviewer>` (`opus` или `fable`) и путём к списку правок прошлого раунда (в первом раунде его нет).

## Правки

- Разобрать оба отчёта, слить дубли. Critical и Major — исправить. Minor и Nit — исправить, где это не спорит с остальным. Отклонять только с причиной (безопасность, правильность на цепочке, принципы `docs/ux/`, противоречие между ревьюерами).
- Лендинг не трогать (см. выше).
- Проверить: `pnpm run lint` в корне, `typecheck` и `test` в `apps/web` (и в `packages/ui`, `packages/copy`, `apps/prototype`, если менялись общие пакеты), браузерные тесты `pnpm exec playwright test` в `apps/web`. Тесты, которые проверяют намеренно изменённый текст, обновить.
- Записать `rounds/round-NN-changes.md`: что исправлено, что отклонено и почему.
- Обновить `state.json`, закоммитить `ux(web): UX review round NN — …`, запушить в `claude/dreamy-volta-8im0bx`.

## Промпт ревьюера

```text
You are a senior product designer reviewing a web app's UX and UI, round NN of an iterative
review. Be critical, concrete and calibrated. Another reviewer works independently in parallel.

THE PRODUCT. Crossfeed (code name Ballast): one Solana program account that holds a position
on two venues — JLP collateral with a USDC loan on Kamino, and hedging shorts on Phoenix — and an
autopilot that moves USDC between them so neither venue liquidates a portfolio that is healthy as
a whole. Users are DeFi users running such a hedge; they care about safety, clarity and trust.
Context, if you need it: /home/user/Crossfeed/README.md, docs/ux/users.md, docs/ux/principles.md,
docs/ux/glossary.md (the docs/ux files are in Russian). The app speaks English.

SCOPE. The web app apps/web: every screen EXCEPT the landing page "/" — it will be redesigned
separately, so do not review it, do not score it, do not suggest changes to it. In scope: the
shell (header, navigation, account header, phone bottom bar, footer), the wallet check result,
an account's overview, autopilot, history, close-everything, the crash test, wallet connection,
help, the owner's forms (add funds, withdraw, loan, autopilot settings, opening the strategy,
creating an account), and their states (loading, errors, empty, validation, waiting for a
signature, success, view-only), on desktop and phone, light and dark themes. Judge: clarity and
comprehension of risk and money, information architecture and navigation, visual hierarchy,
layout and spacing, typography, consistency, copy/UX writing, feedback and states, error
prevention, trust signals, mobile ergonomics, accessibility (keyboard, focus, contrast,
semantics), dark theme.

INPUTS.
- Screenshots: apps/web/ux-review/shots/round-NN/. Start with INDEX.md there: every screen,
  its URL and state, its tile files (the page a screen at a time as a user scrolls it, .1.png is
  the top), the page's text, axe results, layout problems and console errors. Look at every
  screen at least on desktop and phone (tile 1, more where it matters); open dark-theme and
  unfolded variants too. Use the Read tool on the PNG files.
- A live build: http://127.0.0.1:4182 — the public screens work there (/check/example,
  /account/example, /account/example/autopilot, /account/example/history,
  /account/example/close, /crash-test, /connect, /help). To try keyboard, focus, hover,
  interactions or other widths, write a throwaway Playwright script in your own scratch
  directory (require('playwright') works from any directory; chromium.launch() needs no
  options). The owner's screens need the test chain and wallet: see them in the screenshots, or
  reuse apps/web/ux-review/capture.e2e.ts and apps/web/e2e/owner.ts if you must.
- The source: apps/web/src (screens in src/screens, styles in src/web.css),
  packages/ui/src (components, app.css), packages/copy/src/messages (all UI text),
  packages/tokens (design tokens). Cite file:line where you can.
- PREVIOUS_ROUND_NOTE

RULES. Do not modify any file in the repository except your report. Do not build the app, do not
run git commands that change anything, do not stop the server on port 4182.

SCORE the whole in-scope UX/UI as it is now, on 1–10:
- 10: exemplary, best-in-class financial product polish; nothing meaningful left to improve.
- 9: excellent and ready for demanding users; only minor nits remain; nothing that confuses,
  misleads, causes an error or costs trust.
- 7–8: good, with noticeable issues in clarity, hierarchy, consistency, states or mobile.
- 5–6: usable with significant friction.
- 1–4: major problems.
A 9 or 10 is impossible while any Critical or Major issue remains. Score what you see, not the
progress since an earlier round.

REPORT. Write it to apps/web/ux-review/rounds/round-NN-<reviewer>.md, in Russian, quoting UI text
and proposing new UI text in English, exactly as it should appear:

  # Раунд NN — <reviewer>
  Оценка: X/10
  ## Вердикт
  (3–5 sentences)
  ## Проблемы
  ### [Critical|Major|Minor|Nit] short title
  - Где: screen id / route, viewport, element; file:line if known
  - Проблема: what is wrong and why it matters to the user
  - Исправить: a concrete change (layout, behaviour, exact copy)
  ## Что хорошо
  (brief)

Order issues by severity; at most about 25, the ones that matter most. Each must be
actionable and specific to this app.

FINAL MESSAGE (what you return): first line exactly "SCORE: X/10", then one line per issue:
"[Severity] title". The details belong in the file.
```

`PREVIOUS_ROUND_NOTE` в раунде 1: `There is no earlier round.` Начиная с раунда 2: `What the previous round changed and what it declined, with reasons: apps/web/ux-review/rounds/round-(NN-1)-changes.md. Judge independently: if a declined item still matters to you, raise it with your reasoning.`
