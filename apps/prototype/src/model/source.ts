/**
 * Values as TypeScript source, for the generated data file: objects, arrays, strings,
 * numbers, booleans, `null` and `bigint` literals, formatted the way the repository's
 * formatter would, so the file reads like code and diffs line by line.
 */

/** The longest line the formatter allows (`biome.json`). */
const WIDTH = 100;

/**
 * `value` as a TypeScript expression for a line indented by `indent` spaces, where
 * `lead` characters (such as `name: `) come before it and a comma or semicolon after.
 */
export function toSource(value: unknown, indent = 0, lead = 0): string {
  const inline = flat(value);
  if (inline !== undefined && indent + lead + inline.length + 1 <= WIDTH) {
    return inline;
  }
  const inner = " ".repeat(indent + 2);
  const close = " ".repeat(indent);
  if (Array.isArray(value)) {
    const items = value.map((item) => `${inner}${toSource(item, indent + 2)},`);
    return `[\n${items.join("\n")}\n${close}]`;
  }
  if (isRecord(value)) {
    const lines = Object.entries(value).map(([key, item]) => {
      const name = `${property(key)}: `;
      return `${inner}${name}${toSource(item, indent + 2, name.length)},`;
    });
    return `{\n${lines.join("\n")}\n${close}}`;
  }
  return scalar(value);
}

/** `value` on one line, or `undefined` if it can't be one. */
function flat(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    const items = value.map(flat);
    return items.every((item) => item !== undefined) ? `[${items.join(", ")}]` : undefined;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).map(([key, item]) => {
      const inline = flat(item);
      return inline === undefined ? undefined : `${property(key)}: ${inline}`;
    });
    if (!entries.every((entry) => entry !== undefined)) {
      return undefined;
    }
    return entries.length === 0 ? "{}" : `{ ${entries.join(", ")} }`;
  }
  return scalar(value);
}

function scalar(value: unknown): string {
  switch (typeof value) {
    case "bigint":
      return `${value}n`;
    case "number":
      if (!Number.isFinite(value)) {
        throw new RangeError(`can't write ${value} as source`);
      }
      return String(value);
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return String(value);
    default:
      if (value === null) {
        return "null";
      }
      throw new TypeError(`can't write a ${typeof value} as source`);
  }
}

function property(key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key) ? key : JSON.stringify(key);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
