/**
 * `SettingsData`: the 38 bytes in which accounts, events and instructions store settings
 * (`docs/reference/accounts.md`).
 */
import type { DeleverageOrder, Mode, Settings } from "@ballast/math";
import type { ByteReader, ByteWriter } from "./core.js";

/** Size of `SettingsData` in bytes. */
export const SETTINGS_SIZE = 38;

/** Stored values of `Mode` and `DeleverageOrder`, by index. They are only ever appended. */
const MODES: readonly Mode[] = ["off", "warnOnly", "protect"];
const ORDERS: readonly DeleverageOrder[] = ["tradingFirst", "lendingFirst"];

/**
 * Settings as stored. A mode or deleverage order this SDK does not know, written by a newer
 * program, stays a number; {@link isKnownSettings} tells whether the decision rule can take
 * them.
 */
export interface StoredSettings extends Omit<Settings, "mode" | "deleverageOrder"> {
  readonly mode: Mode | number;
  readonly deleverageOrder: DeleverageOrder | number;
}

/** Whether every value of `settings` is one this SDK and `@ballast/math` know. */
export function isKnownSettings(settings: StoredSettings): settings is Settings {
  return typeof settings.mode === "string" && typeof settings.deleverageOrder === "string";
}

export function readSettings(reader: ByteReader, at: number): StoredSettings {
  const mode = reader.u8(at);
  const order = reader.u8(at + 1);
  return {
    mode: MODES[mode] ?? mode,
    trading: { min: reader.u32(at + 2), target: reader.u32(at + 6), max: reader.u32(at + 10) },
    lending: {
      target: reader.u32(at + 14),
      trigger: reader.u32(at + 18),
      borrowCapLtv: reader.u32(at + 22),
    },
    maxSlippage: reader.u32(at + 26),
    returnThreshold: reader.i64(at + 30),
    deleverageOrder: ORDERS[order] ?? order,
  };
}

/**
 * Writes `settings` as the program reads them. Values are only range-checked: whether they
 * make sense is the program's decision (and `@ballast/math`'s `validate` for a preview).
 */
export function writeSettings(writer: ByteWriter, settings: Settings): void {
  writer
    .u8(index(MODES, settings.mode, "settings.mode"), "settings.mode")
    .u8(index(ORDERS, settings.deleverageOrder, "settings.deleverageOrder"), "deleverageOrder")
    .u32(settings.trading.min, "settings.trading.min")
    .u32(settings.trading.target, "settings.trading.target")
    .u32(settings.trading.max, "settings.trading.max")
    .u32(settings.lending.target, "settings.lending.target")
    .u32(settings.lending.trigger, "settings.lending.trigger")
    .u32(settings.lending.borrowCapLtv, "settings.lending.borrowCapLtv")
    .u32(settings.maxSlippage, "settings.maxSlippage")
    .i64(settings.returnThreshold, "settings.returnThreshold");
}

function index<T>(table: readonly T[], value: T, field: string): number {
  const at = table.indexOf(value);
  if (at < 0) {
    throw new TypeError(`${field} must be one of ${table.join(", ")}, got ${String(value)}`);
  }
  return at;
}
