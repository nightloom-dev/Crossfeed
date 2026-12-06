/** Generates `docs/ux/colors.md`: every color role, its values and its measured checks. */
import { describe, it } from "vitest";
import {
  COLOR_ROLES,
  CONTRAST_MINIMUM,
  CONTRAST_RULES,
  type ColorRole,
  type ContrastKind,
  color,
  colorProperty,
  contrastResults,
  DISTINCT_MINIMUM,
  distinctResults,
  THEMES,
  type ThemeName,
  themes,
} from "../src/index.js";
import { expectGenerated } from "./generated.js";

/** What each role is for, in the words of the UX documents. */
const PURPOSE: Readonly<Record<ColorRole, string>> = {
  "bg.page": "Фон страницы",
  "bg.surface": "Поверхности над страницей; в светлой теме — та же бумага",
  "bg.raised": "Диалоги, меню, всплывающие подсказки",
  "bg.sunken": "Фон недоступной кнопки и заглушек загрузки",
  "bg.hover": "Строка списка или кнопка-значок под курсором",
  "ink.primary": "Основной текст",
  "ink.secondary": "Подписи, пояснения, время обновления",
  "ink.disabled": "Текст недоступного действия",
  "border.subtle": "Линии между строками и панелями",
  "border.control": "Контуры переключателей, тегов и отметок выбора, штриховка шкалы здоровья",
  "accent.fill": "Фон главной кнопки, выбранного сегмента и ручки ползунка",
  "accent.fillHover": "Фон главной кнопки под курсором",
  "accent.fillPressed": "Фон нажатой главной кнопки",
  "accent.onFill": "Текст на главной кнопке",
  "accent.fg": "Ссылки и тихие кнопки",
  "accent.tint": "Фон выбранного варианта в списке",
  "focus.ring": "Рамка фокуса при работе с клавиатуры",
  "status.good.mark": "Отметка «В норме» на графике",
  "status.good.fg": "Значок «В норме», сообщение об успехе",
  "status.good.tint": "Фон баннера «В норме»",
  "status.warning.mark": "Зона риска на шкале здоровья, отметка «Внимание» на графике",
  "status.warning.fg": "Значок «Внимание»",
  "status.warning.tint": "Фон баннера «Внимание»",
  "status.serious.mark": "Отметка «Опасно» на графике",
  "status.serious.fg": "Значок «Опасно»",
  "status.serious.tint": "Фон баннера «Опасно»",
  "status.critical.mark": "Край ликвидации на шкале здоровья, ликвидация на графике",
  "status.critical.fg": "Значок «Ликвидация», значок и текст ошибки",
  "status.critical.tint": "Фон баннера «Ликвидация», фон ошибки",
  "status.info.mark": "Отметка сообщения без риска",
  "status.info.fg": "Значок сообщения без риска",
  "status.info.tint": "Фон баннера без риска: сеть, отложенное изменение, незавершённая операция",
  "chart.subject":
    "Главное на графике: портфель с Ballast, деньги, которые приносят доход или идут между площадками, действия автопилота",
  "chart.context": "Остальное на графике: площадки без Ballast, деньги без дохода",
  "chart.reference": "Пороги и линия «Сейчас»",
  "chart.grid": "Линии сетки",
  "chart.axis": "Оси",
  "chart.band": "Коридор автопилота на графике",
};

const KIND: Readonly<Record<ContrastKind, string>> = {
  text: "текст",
  nonText: "не текст",
  disabledText: "неактивный текст",
};

const THEME_NAME: Readonly<Record<ThemeName, string>> = { light: "светлая", dark: "тёмная" };

const decimal = (value: number) => value.toFixed(2).replace(".", ",");
const code = (value: string) => `\`${value}\``;

function rolesTable(): string {
  const rows = COLOR_ROLES.map((role) => {
    const value = (theme: ThemeName) => `${code(color(theme, role))} ${themes[theme][role]}`;
    return `| ${code(role)} | ${PURPOSE[role]} | ${value("light")} | ${value("dark")} | ${code(colorProperty(role))} |`;
  });
  return ["| Роль | Для чего | Светлая | Тёмная | CSS |", "|---|---|---|---|---|", ...rows].join(
    "\n",
  );
}

/** One row per foreground of each rule: its weakest background in each theme. */
function contrastTable(): string {
  const results = Object.fromEntries(
    THEMES.map((theme) => [theme, contrastResults(theme)]),
  ) as Record<ThemeName, ReturnType<typeof contrastResults>>;
  const rows = CONTRAST_RULES.flatMap(({ kind, foregrounds, backgrounds }) =>
    foregrounds.map((foreground) => {
      const weakest = (theme: ThemeName) => {
        const [worst] = results[theme]
          .filter(
            (r) =>
              r.kind === kind && r.foreground === foreground && backgrounds.includes(r.background),
          )
          .toSorted((a, b) => a.ratio - b.ratio);
        return worst === undefined ? "—" : `${decimal(worst.ratio)} на ${code(worst.background)}`;
      };
      const minimum = `${String(CONTRAST_MINIMUM[kind]).replace(".", ",")}:1`;
      return `| ${code(foreground)} | ${backgrounds.map(code).join(", ")} | ${KIND[kind]}, ${minimum} | ${weakest("light")} | ${weakest("dark")} |`;
    }),
  );
  return [
    "| Цвет | На фонах | Требование | Светлая: худший фон | Тёмная: худший фон |",
    "|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}

function distinctTable(): string {
  const rows = THEMES.flatMap((theme) =>
    distinctResults(theme).map(
      (r) =>
        `| ${code(r.first)} и ${code(r.second)} | ${THEME_NAME[theme]} | ${decimal(r.normal)} | ${decimal(r.protanopia)} | ${decimal(r.deuteranopia)} | ${decimal(r.tritanopia)} |`,
    ),
  );
  return [
    "| Пара | Тема | Обычное зрение | Протанопия | Дейтеранопия | Тританопия |",
    "|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}

function colorsPage(): string {
  return `${[
    "# Цвета",
    "<!-- Generated by `make tokens` from packages/tokens. Do not edit by hand. -->",
    "Создаётся командой `make tokens` из пакета [`@ballast/tokens`](../../packages/tokens): палитра и роли правятся там, а не здесь. Где какая роль применяется — [design-system.md](design-system.md).",
    "Интерфейс использует роли, а не цвета: `var(--color-ink-secondary)`, а не `#666666`. Каждая роль ссылается на запись палитры, поэтому случайный цвет в интерфейсе появиться не может. Тёмная тема подобрана отдельно, а не получена инверсией: чем выше поверхность, тем она светлее, главная кнопка светлая с тёмным текстом, цвета отметок статусов те же, что в светлой.",
    "## Роли",
    rolesTable(),
    "## Контраст",
    "Тесты пакета проверяют каждую пару «цвет на фоне» из правил `CONTRAST_RULES`. Требования WCAG 2.2 AA: текст — 4,5:1 (критерий 1.4.3), контуры элементов управления, рамка фокуса и отметки графиков — 3:1 (1.4.11). Текст недоступного действия WCAG не проверяет, но у нас он не ниже 3:1: рядом всегда написано, почему действие недоступно, и подпись должна читаться.",
    "Отметки статусов (`status.*.mark`) в таблице не участвуют: они никогда не передают смысл одни, рядом всегда значок и слово. Их проверка — различимость, следующий раздел.",
    "В таблице — самый низкий контраст цвета среди всех его фонов.",
    contrastTable(),
    "## Различимость",
    `Цвета статусов и пары цветов на графиках должны различаться и у людей с нарушением цветового зрения. Расстояние — ΔE: евклидово расстояние в OKLab × 100. Протанопия, дейтеранопия и тританопия моделируются по Machado, Oliveira и Fernandes (2009) с полной выраженностью. Минимум для каждой пары, а не только соседних: ${DISTINCT_MINIMUM.normal} при обычном зрении, ${DISTINCT_MINIMUM.deficiency} при протанопии и дейтеранопии. Тританопия встречается редко и приведена для справки.`,
    "Статус, кроме того, всегда передаётся значком своей формы и словом (принцип 11 в [principles.md](principles.md)), поэтому даже неразличимые цвета не скрыли бы его.",
    distinctTable(),
  ].join("\n\n")}\n`;
}

describe("docs/ux/colors.md", () => {
  it("is generated from the tokens", () => {
    expectGenerated(new URL("../../../docs/ux/colors.md", import.meta.url), colorsPage());
  });
});
