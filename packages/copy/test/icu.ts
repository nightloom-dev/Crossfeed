/**
 * A message's ICU MessageFormat source, read: the values it takes, what is wrong with it,
 * and every text a reader can see.
 */
import { type MessageFormatElement, parse, TYPE } from "@formatjs/icu-messageformat-parser";
import type { Locale } from "../src/locale.js";

/** The value an argument takes. */
export type Arg =
  /** `{name}`: text the interface has already formatted (see `format.ts`). */
  | { readonly kind: "text" }
  /** `{name, plural, …}` or `{name, selectordinal, …}`: a number that picks the form. */
  | { readonly kind: "plural" }
  /** `{name, select, …}`: one of the keywords, sorted, without `other`. */
  | { readonly kind: "select"; readonly options: readonly string[] };

/** A message's source, read. */
export interface Reading {
  /** The arguments by name, in the order they first appear. */
  readonly args: ReadonlyMap<string, Arg>;
  /** What is wrong with the source, in words; empty when nothing is. */
  readonly problems: readonly string[];
  /** The parsed source; empty if it does not parse. */
  readonly elements: readonly MessageFormatElement[];
}

const ARG_NAME = /^[a-z][A-Za-z0-9]*$/u;

/** Two argument kinds are the same when a value of one is a value of the other. */
export function sameArg(a: Arg, b: Arg): boolean {
  if (a.kind === "select" && b.kind === "select") {
    return a.options.join() === b.options.join();
  }
  return a.kind === b.kind;
}

/** A short description of an argument kind, for problem reports. */
export function describeArg(arg: Arg): string {
  return arg.kind === "select" ? `select (${arg.options.join(", ")})` : arg.kind;
}

/**
 * Reads `source` as a message of `locale`: tags are parsed so that markup can be
 * reported, and every plural and select must have an `other` form.
 */
export function read(source: string, locale: Locale): Reading {
  let elements: MessageFormatElement[];
  try {
    elements = parse(source, { ignoreTag: false, requiresOtherClause: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { args: new Map(), problems: [`does not parse: ${reason}`], elements: [] };
  }
  const args = new Map<string, Arg>();
  const problems: string[] = [];
  const note = (name: string, arg: Arg): void => {
    if (!ARG_NAME.test(name)) {
      problems.push(`{${name}} is not a camelCase name`);
    }
    const seen = args.get(name);
    if (seen === undefined) {
      args.set(name, arg);
    } else if (!sameArg(seen, arg)) {
      problems.push(`{${name}} is both ${describeArg(seen)} and ${describeArg(arg)}`);
    }
  };
  const walk = (list: readonly MessageFormatElement[]): void => {
    for (const element of list) {
      switch (element.type) {
        case TYPE.literal:
        case TYPE.pound:
          break;
        case TYPE.argument:
          note(element.value, { kind: "text" });
          break;
        case TYPE.number:
        case TYPE.date:
        case TYPE.time:
          problems.push(
            `{${element.value}, ${TYPE[element.type]}} formats inside the message: pass text from format.ts`,
          );
          break;
        case TYPE.tag:
          problems.push(`<${element.value}> is markup: structure belongs to the component`);
          walk(element.children);
          break;
        case TYPE.select: {
          const options = Object.keys(element.options)
            .filter((option) => option !== "other")
            .sort();
          if (options.length === 0) {
            problems.push(`{${element.value}} is a select with nothing to choose`);
          }
          note(element.value, { kind: "select", options });
          for (const option of Object.values(element.options)) {
            walk(option.value);
          }
          break;
        }
        case TYPE.plural: {
          note(element.value, { kind: "plural" });
          if (element.offset !== 0) {
            problems.push(`{${element.value}} has an offset: say the number instead`);
          }
          const rules = new Intl.PluralRules(locale, { type: element.pluralType ?? "cardinal" });
          const needed = new Set<string>(rules.resolvedOptions().pluralCategories);
          const given = Object.keys(element.options).filter((option) => !option.startsWith("="));
          for (const category of needed) {
            if (!given.includes(category)) {
              problems.push(`{${element.value}} lacks the “${category}” form ${locale} needs`);
            }
          }
          for (const category of given) {
            if (!needed.has(category)) {
              problems.push(`{${element.value}} has a “${category}” form ${locale} never uses`);
            }
          }
          for (const option of Object.values(element.options)) {
            walk(option.value);
          }
          break;
        }
      }
    }
  };
  walk(elements);
  return { args, problems, elements };
}

/**
 * Every text a reader can see: one for each choice of plural form and select option,
 * with each argument shown as `fill(name)` and each `#` as `1`. Duplicates removed.
 */
export function variants(
  elements: readonly MessageFormatElement[],
  fill: (name: string) => string,
): string[] {
  const render = (list: readonly MessageFormatElement[]): string[] => {
    let texts = [""];
    for (const element of list) {
      let pieces: string[];
      switch (element.type) {
        case TYPE.literal:
          pieces = [element.value];
          break;
        case TYPE.pound:
          pieces = ["1"];
          break;
        case TYPE.argument:
        case TYPE.number:
        case TYPE.date:
        case TYPE.time:
          pieces = [fill(element.value)];
          break;
        case TYPE.tag:
          pieces = render(element.children);
          break;
        case TYPE.select:
        case TYPE.plural:
          pieces = Object.values(element.options).flatMap((option) => render(option.value));
          break;
      }
      texts = texts.flatMap((text) => pieces.map((piece) => text + piece));
    }
    return texts;
  };
  return [...new Set(render(elements))];
}
