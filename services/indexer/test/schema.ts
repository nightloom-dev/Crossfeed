/**
 * A JSON Schema check for the contract tests: the subset of JSON Schema 2020-12 that
 * `openapi.json` uses, and no more. No validator is a dependency (ADR 0017, "API"): this one
 * is small enough to read, and the contract test refuses a keyword it does not check, so the
 * spec cannot quietly rely on one.
 */

/** The keywords this check enforces. */
export const CHECKED = new Set([
  "$ref",
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "pattern",
  "minimum",
  "maximum",
  "oneOf",
]);

/** Keywords that only describe: they never make a value wrong. */
export const ANNOTATIONS = new Set(["description", "examples", "default", "title"]);

export type Schema = Readonly<Record<string, unknown>>;

/** `schema[key]`: strict index access needs brackets, and the linter dot access. */
export const field = (schema: Schema, key: string): unknown => schema[key];

/** Where a value breaks its schema, and how; empty if it does not. */
export function check(value: unknown, schema: Schema, root: Schema, path = "$"): string[] {
  const ref = field(schema, "$ref");
  if (typeof ref === "string") {
    return check(value, resolve(root, ref), root, path);
  }
  const problems: string[] = [];
  const type = field(schema, "type");
  if (type !== undefined) {
    const types = Array.isArray(type) ? type : [type];
    if (!types.some((one) => isType(value, one))) {
      return [`${path}: ${describe(value)} is not ${types.join(" or ")}`];
    }
  }
  if ("const" in schema && value !== field(schema, "const")) {
    problems.push(`${path}: ${describe(value)} is not ${JSON.stringify(field(schema, "const"))}`);
  }
  const allowed = field(schema, "enum");
  if (Array.isArray(allowed) && !allowed.includes(value)) {
    problems.push(`${path}: ${describe(value)} is not one of ${JSON.stringify(allowed)}`);
  }
  const pattern = field(schema, "pattern");
  if (
    typeof pattern === "string" &&
    typeof value === "string" &&
    !new RegExp(pattern, "u").test(value)
  ) {
    problems.push(`${path}: "${value}" does not match ${pattern}`);
  }
  const minimum = field(schema, "minimum");
  if (typeof minimum === "number" && typeof value === "number" && value < minimum) {
    problems.push(`${path}: ${value} is below ${minimum}`);
  }
  const maximum = field(schema, "maximum");
  if (typeof maximum === "number" && typeof value === "number" && value > maximum) {
    problems.push(`${path}: ${value} is above ${maximum}`);
  }
  const oneOf = field(schema, "oneOf");
  if (Array.isArray(oneOf)) {
    const matching = (oneOf as Schema[]).filter(
      (option) => check(value, option, root, path).length === 0,
    ).length;
    if (matching !== 1) {
      problems.push(`${path}: ${describe(value)} matches ${matching} of oneOf, not exactly one`);
    }
  }
  if (isObject(value)) {
    problems.push(...checkObject(value, schema, root, path));
  }
  const items = field(schema, "items");
  if (Array.isArray(value) && isObject(items)) {
    for (const [i, item] of value.entries()) {
      problems.push(...check(item, items, root, `${path}[${i}]`));
    }
  }
  return problems;
}

function checkObject(
  value: Readonly<Record<string, unknown>>,
  schema: Schema,
  root: Schema,
  path: string,
): string[] {
  const problems: string[] = [];
  const declared = field(schema, "properties");
  const properties: Readonly<Record<string, unknown>> = isObject(declared) ? declared : {};
  const listed = field(schema, "required");
  const required: readonly unknown[] = Array.isArray(listed) ? listed : [];
  for (const key of required) {
    if (typeof key === "string" && !(key in value)) {
      problems.push(`${path}: "${key}" is missing`);
    }
  }
  const extra = field(schema, "additionalProperties");
  for (const [key, item] of Object.entries(value)) {
    const property = properties[key];
    if (isObject(property)) {
      problems.push(...check(item, property, root, `${path}.${key}`));
    } else if (extra === false) {
      problems.push(`${path}: "${key}" is not in the schema`);
    } else if (isObject(extra)) {
      problems.push(...check(item, extra, root, `${path}.${key}`));
    }
  }
  return problems;
}

/** The schema `ref` points to: only this document's own components. */
export function resolve(root: Schema, ref: string): Schema {
  if (!ref.startsWith("#/")) {
    throw new Error(`only local references are checked, not ${ref}`);
  }
  let at: unknown = root;
  for (const part of ref.slice(2).split("/")) {
    at = isObject(at) ? at[part] : undefined;
  }
  if (!isObject(at)) {
    throw new Error(`${ref} points to nothing`);
  }
  return at;
}

/** Every keyword in `schema` and below that this check neither enforces nor ignores. */
export function unchecked(schema: unknown, path = "$"): string[] {
  if (Array.isArray(schema)) {
    return schema.flatMap((one, i) => unchecked(one, `${path}[${i}]`));
  }
  if (!isObject(schema)) {
    return [];
  }
  const found: string[] = [];
  for (const [key, value] of Object.entries(schema)) {
    if (!CHECKED.has(key) && !ANNOTATIONS.has(key)) {
      found.push(`${path}.${key}`);
    }
    if (key === "properties" && isObject(value)) {
      for (const [name, property] of Object.entries(value)) {
        found.push(...unchecked(property, `${path}.properties.${name}`));
      }
    } else if (key === "items" || key === "additionalProperties" || key === "oneOf") {
      found.push(...unchecked(value, `${path}.${key}`));
    }
  }
  return found;
}

function isType(value: unknown, type: unknown): boolean {
  switch (type) {
    case "null":
      return value === null;
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return isObject(value);
    default:
      throw new Error(`unknown type ${String(type)}`);
  }
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}
