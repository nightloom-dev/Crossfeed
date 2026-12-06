/**
 * Numbers as users read and type them. Russian groups digits and separates `%` and `$`
 * with a no-break space, written here as `NB` so the expectations can be read.
 */
import { describe, expect, it } from "vitest";
import {
  formatAgo,
  formatBps,
  formatDateTime,
  formatDay,
  formatDuration,
  formatMove,
  formatPeriod,
  formatRate,
  formatTime,
  formatToken,
  formatUsd,
  MINUS,
  parseAmount,
  shortAddress,
} from "../src/format.js";

const NB = " ";

describe("formatUsd", () => {
  it.each([
    [0n, "$0", `0${NB}$`],
    [12_340_000n, "$12.34", `12,34${NB}$`],
    [560_000_000n, "$560", `560${NB}$`],
    [-12_340_000n, "−$12.34", `−12,34${NB}$`],
    [1_000_000_000n, "$1,000", `1${NB}000${NB}$`],
    [-10_000_505_000n, "−$10,001", `−10${NB}001${NB}$`],
    [1_234_567_890_000n, "$1,234,568", `1${NB}234${NB}568${NB}$`],
  ])("%s micro-dollars read as %s and %s", (micros, en, ru) => {
    expect(formatUsd(micros, "en")).toBe(en);
    expect(formatUsd(micros, "ru")).toBe(ru);
  });

  it("writes the typographic minus, never a hyphen", () => {
    expect(formatUsd(-1n, "en")).toBe(`${MINUS}$0.000001`);
    expect(formatUsd(-12_340_000n, "ru")).not.toContain("-");
  });

  it("never shows a non-zero amount as zero", () => {
    expect(formatUsd(4_000n, "en")).toBe("$0.004");
    expect(formatUsd(400n, "en")).toBe("$0.0004");
    expect(formatUsd(9_999n, "en")).toBe("$0.01");
    expect(formatUsd(-400n, "ru")).toBe(`−0,0004${NB}$`);
  });

  it("drops cents from $100 up, deciding on the amount as shown, and from zero", () => {
    expect(formatUsd(99_994_999n, "en")).toBe("$99.99");
    expect(formatUsd(99_995_000n, "en")).toBe("$100");
    expect(formatUsd(99_999_999n, "en", { rounding: "towardZero" })).toBe("$99.99");
    expect(formatUsd(1_234_560_000n, "en", { precision: "cents" })).toBe("$1,234.56");
    expect(formatUsd(0n, "en")).toBe("$0");
    expect(formatUsd(0n, "en", { precision: "cents" })).toBe("$0.00");
  });

  it("rounds as asked: limits down, costs up", () => {
    expect(formatUsd(12_345_000n, "en")).toBe("$12.35");
    expect(formatUsd(12_349_000n, "en", { rounding: "towardZero" })).toBe("$12.34");
    expect(formatUsd(12_341_000n, "en", { rounding: "awayFromZero" })).toBe("$12.35");
    expect(formatUsd(-12_341_000n, "en", { rounding: "awayFromZero" })).toBe("−$12.35");
  });

  it("signs a change when asked, but not zero", () => {
    expect(formatUsd(12_345_000n, "en", { sign: "always" })).toBe("+$12.35");
    expect(formatUsd(-12_345_000n, "en", { sign: "always" })).toBe("−$12.35");
    expect(formatUsd(0n, "en", { sign: "always" })).toBe("$0");
  });

  it("keeps every digit of amounts beyond a double’s precision", () => {
    expect(formatUsd(123_456_789_012_345_678_901n, "en")).toBe("$123,456,789,012,346");
  });
});

describe("formatBps", () => {
  it.each([
    [0, "0%", `0${NB}%`],
    [450, "4.5%", `4,5${NB}%`],
    [500, "5%", `5${NB}%`],
    [999, "10%", `10${NB}%`],
    [4_500, "45%", `45${NB}%`],
    [7_150, "72%", `72${NB}%`],
    [90_000, "900%", `900${NB}%`],
    [-120, "−1.2%", `−1,2${NB}%`],
  ])("%s basis points read as %s and %s", (bps, en, ru) => {
    expect(formatBps(bps, "en")).toBe(en);
    expect(formatBps(bps, "ru")).toBe(ru);
  });

  it("never shows a non-zero share as 0%", () => {
    expect(formatBps(1, "en")).toBe("0.01%");
    expect(formatBps(9, "en")).toBe("0.09%");
    expect(formatBps(10, "en")).toBe("0.1%");
    expect(formatBps(-3, "ru")).toBe(`−0,03${NB}%`);
    expect(formatBps(50, "en", { fractionDigits: 0 })).toBe("0.5%");
  });

  it("takes fixed digits and a sign when asked", () => {
    expect(formatBps(7_150, "en", { fractionDigits: 1 })).toBe("71.5%");
    expect(formatBps(7_100, "en", { fractionDigits: 1 })).toBe("71.0%");
    expect(formatBps(450, "en", { sign: "always" })).toBe("+4.5%");
  });

  it("rejects anything but whole basis points", () => {
    expect(() => formatBps(1.5, "en")).toThrow(RangeError);
    expect(() => formatBps(Number.NaN, "en")).toThrow(RangeError);
    expect(() => formatBps(2 ** 53, "en")).toThrow(RangeError);
  });
});

describe("formatMove and formatRate", () => {
  it("sign every move but none", () => {
    expect(formatMove(1_700, "en")).toBe("+17%");
    expect(formatMove(-6_200, "en")).toBe("−62%");
    expect(formatMove(-50, "ru")).toBe(`−0,5${NB}%`);
    expect(formatMove(0, "en")).toBe("0%");
  });

  it("show rates with one decimal", () => {
    expect(formatRate(1_240, "en")).toBe("12.4%");
    expect(formatRate(1_200, "en")).toBe("12.0%");
    expect(formatRate(-120, "ru")).toBe(`−1,2${NB}%`);
    expect(formatRate(0, "en")).toBe("0.0%");
  });
});

describe("formatToken", () => {
  it("shows up to four digits and the symbol", () => {
    expect(formatToken(40_000_000_000n, 9, "en", { symbol: "JitoSOL" })).toBe(`40${NB}JitoSOL`);
    expect(formatToken(1_234_567_890n, 9, "en", { symbol: "SOL" })).toBe(`1.2346${NB}SOL`);
    expect(formatToken(1_234_500_000n, 6, "ru", { symbol: "USDC" })).toBe(`1${NB}234,5${NB}USDC`);
    expect(formatToken(42n, 0, "en")).toBe("42");
    expect(formatToken(-5_000_000n, 6, "en")).toBe("−5");
  });

  it("never shows a non-zero amount as zero", () => {
    expect(formatToken(12n, 9, "en", { symbol: "SOL" })).toBe(`0.000000012${NB}SOL`);
    expect(formatToken(0n, 6, "en")).toBe("0");
  });

  it("takes fewer digits and a rounding when asked", () => {
    expect(formatToken(1_239_000n, 6, "en", { maxFractionDigits: 2 })).toBe("1.24");
    expect(formatToken(1_239_999n, 6, "en", { maxFractionDigits: 2, rounding: "towardZero" })).toBe(
      "1.23",
    );
  });

  it("rejects impossible decimals", () => {
    expect(() => formatToken(1n, 31, "en")).toThrow(RangeError);
    expect(() => formatToken(1n, -1, "en")).toThrow(RangeError);
    expect(() => formatToken(1n, 1.5, "en")).toThrow(RangeError);
  });
});

describe("formatAgo", () => {
  const now = Date.UTC(2026, 11, 4, 12, 0, 0);
  it.each([
    [0, "now", "сейчас"],
    [3_000, "3 seconds ago", "3 секунды назад"],
    [59_400, "59 seconds ago", "59 секунд назад"],
    [59_600, "1 minute ago", "1 минуту назад"],
    [45 * 60_000, "45 minutes ago", "45 минут назад"],
    [3_570_000, "1 hour ago", "1 час назад"],
    [2 * 3_600_000, "2 hours ago", "2 часа назад"],
    [86_400_000, "yesterday", "вчера"],
    [3 * 86_400_000, "3 days ago", "3 дня назад"],
    [-5 * 60_000, "in 5 minutes", "через 5 минут"],
  ])("%s ms before now reads as %s and %s", (elapsed, en, ru) => {
    expect(formatAgo(now - elapsed, now, "en")).toBe(en);
    expect(formatAgo(now - elapsed, now, "ru")).toBe(ru);
  });
});

describe("formatDuration", () => {
  it.each([
    [0, "0 sec", "0 с"],
    [45_000, "45 sec", "45 с"],
    [3_930_000, "1 hr 5 min", "1 ч 5 мин"],
    [93_600_000, "1 day 2 hr", "1 дн. 2 ч"],
    [86_400_000, "1 day", "1 дн."],
  ])("%s ms reads as %s and %s", (ms, en, ru) => {
    expect(formatDuration(ms, "en")).toBe(en);
    expect(formatDuration(ms, "ru")).toBe(ru);
  });

  it("shows the two largest units and rounds down, so a countdown never overstates", () => {
    expect(formatDuration(2 * 86_400_000 + 300_000, "en")).toBe("2 days");
    expect(formatDuration(59_999, "en")).toBe("59 sec");
    expect(formatDuration(999, "en")).toBe("0 sec");
    expect(formatDuration(-5_000, "en")).toBe("0 sec");
  });
});

describe("formatPeriod", () => {
  const MINUTE = 60_000;
  it("says how long in one unit, in words", () => {
    expect(formatPeriod(120 * MINUTE, "ru")).toBe("2 часа");
    expect(formatPeriod(596 * MINUTE, "ru")).toBe("10 часов");
    expect(formatPeriod(3 * 1_440 * MINUTE, "ru")).toBe("3 дня");
    expect(formatPeriod(45 * MINUTE, "en")).toBe("45 minutes");
    expect(formatPeriod(1 * 1_440 * MINUTE, "en")).toBe("1 day");
  });

  it("rounds to the nearest and never says zero", () => {
    expect(formatPeriod(89 * MINUTE, "en")).toBe("1 hour");
    expect(formatPeriod(90 * MINUTE, "en")).toBe("2 hours");
    expect(formatPeriod(20 * 1_000, "en")).toBe("1 minute");
    expect(formatPeriod(0, "en")).toBe("1 minute");
  });
});

describe("dates and times", () => {
  const date = new Date(Date.UTC(2026, 11, 4, 14, 32));
  it("show in the given time zone", () => {
    expect(formatDateTime(date, "en", "UTC")).toBe("Dec 4, 2026, 2:32 PM");
    expect(formatDateTime(date, "ru", "UTC")).toBe("4 дек. 2026 г., 14:32");
    expect(formatDateTime(date, "ru", "Europe/Kyiv")).toBe("4 дек. 2026 г., 16:32");
    expect(formatTime(date, "en", "UTC")).toBe("2:32 PM");
    expect(formatTime(date, "ru", "UTC")).toBe("14:32");
  });

  it("name feed days: today, yesterday, then the date", () => {
    const at = (day: number, hour: number, year = 2026): Date =>
      new Date(Date.UTC(year, 11, day, hour));
    expect(formatDay(at(4, 1), date, "en", "UTC")).toBe("Today");
    expect(formatDay(at(3, 23), date, "en", "UTC")).toBe("Yesterday");
    expect(formatDay(at(2, 12), date, "en", "UTC")).toBe("December 2, 2026");
    expect(formatDay(at(4, 1), date, "ru", "UTC")).toBe("Сегодня");
    expect(formatDay(at(3, 23), date, "ru", "UTC")).toBe("Вчера");
    expect(formatDay(at(2, 12), date, "ru", "UTC")).toBe("2 декабря 2026 г.");
    expect(formatDay(at(31, 12, 2025), date, "en", "UTC")).toBe("December 31, 2025");
  });

  it("count days on the reader's calendar, not in hours", () => {
    // 23:30 UTC on December 3 is already December 4 in Kyiv: today, not yesterday.
    const lateEvening = new Date(Date.UTC(2026, 11, 3, 23, 30));
    expect(formatDay(lateEvening, date, "en", "UTC")).toBe("Yesterday");
    expect(formatDay(lateEvening, date, "en", "Europe/Kyiv")).toBe("Today");
    // Two minutes past midnight, a minute-old action happened yesterday.
    const midnight = new Date(Date.UTC(2026, 11, 4, 0, 1));
    expect(formatDay(new Date(Date.UTC(2026, 11, 3, 23, 59)), midnight, "en", "UTC")).toBe(
      "Yesterday",
    );
  });
});

describe("shortAddress", () => {
  it("keeps four characters at each end of a long address", () => {
    expect(shortAddress("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU")).toBe("7xKX…gAsU");
    expect(shortAddress("123456789012")).toBe("1234…9012");
  });

  it("leaves a short one whole", () => {
    expect(shortAddress("12345678901")).toBe("12345678901");
  });
});

describe("parseAmount", () => {
  it.each([
    ["1.5", 6, 1_500_000n],
    ["1,5", 6, 1_500_000n],
    [".5", 6, 500_000n],
    ["5.", 6, 5_000_000n],
    ["007", 6, 7_000_000n],
    ["1 000,25", 6, 1_000_250_000n],
    [`1${NB}234`, 6, 1_234_000_000n],
    ["1 234", 6, 1_234_000_000n],
    ["  12  ", 6, 12_000_000n],
    ["5.0", 0, 5n],
    ["5.10", 1, 51n],
    ["0.000001", 6, 1n],
  ])("reads %j with %i decimals as %s", (input, decimals, raw) => {
    expect(parseAmount(input, decimals)).toEqual({ ok: true, raw });
  });

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["-1", "negative"],
    ["−1", "negative"],
    ["0", "zero"],
    ["0.000", "zero"],
    [".", "notNumber"],
    ["1e5", "notNumber"],
    ["+1", "notNumber"],
    ["1,000.5", "notNumber"],
    ["1'000", "notNumber"],
    ["١٢", "notNumber"],
    ["abc", "notNumber"],
    ["1.1234567", "tooPrecise"],
  ] as const)("rejects %j as %s", (input, error) => {
    expect(parseAmount(input, 6)).toEqual({ ok: false, error });
  });

  it("reads back what it formats", () => {
    const raw = 1_234_567_890n;
    const shown = formatToken(raw, 6, "ru", { maxFractionDigits: 6 });
    expect(parseAmount(shown, 6)).toEqual({ ok: true, raw });
  });
});
