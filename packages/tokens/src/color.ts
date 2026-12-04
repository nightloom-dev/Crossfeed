/**
 * The color math the design system is checked with: WCAG 2 contrast, OKLab, and
 * simulated color vision deficiency.
 *
 * Distances follow the data-visualization method the palette was built with: Euclidean
 * distance in OKLab × 100, with protanopia, deuteranopia and tritanopia simulated by
 * Machado, Oliveira and Fernandes (2009) at severity 1.0.
 */

/** A color as `#rrggbb`. */
export type Hex = `#${string}`;

/** Red, green and blue, each in [0, 1]. */
export type Rgb = readonly [number, number, number];

/** OKLab lightness `L` in [0, 1] and the opponent axes `a` (green–red) and `b` (blue–yellow). */
export type Oklab = readonly [number, number, number];

/** A color vision deficiency, simulated at full severity. */
export type Deficiency = "protanopia" | "deuteranopia" | "tritanopia";

const HEX = /^#[0-9a-f]{6}$/u;

/** Whether `value` is a lowercase `#rrggbb` color. */
export function isHex(value: string): value is Hex {
  return HEX.test(value);
}

/**
 * The sRGB channels of a `#rrggbb` color.
 * @throws {RangeError} if `hex` is not lowercase `#rrggbb`.
 */
export function parseHex(hex: string): Rgb {
  if (!isHex(hex)) {
    throw new RangeError(`expected a lowercase #rrggbb color, got ${JSON.stringify(hex)}`);
  }
  const channel = (start: number) => Number.parseInt(hex.slice(start, start + 2), 16) / 255;
  return [channel(1), channel(3), channel(5)];
}

/** Undoes the sRGB transfer curve: an encoded channel to linear light. */
export function toLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function linear(hex: string): Rgb {
  const [r, g, b] = parseHex(hex);
  return [toLinear(r), toLinear(g), toLinear(b)];
}

/** WCAG 2 relative luminance: 0 for black, 1 for white. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = linear(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio between two colors, from 1 (none) to 21 (black on white). */
export function contrastRatio(first: string, second: string): number {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function oklabFromLinear([r, g, b]: Rgb): Oklab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** The color in OKLab (Ottosson, 2020). */
export function oklab(hex: string): Oklab {
  return oklabFromLinear(linear(hex));
}

/** OKLCH lightness and chroma: how light the color is and how far it is from gray. */
export function oklch(hex: string): { readonly lightness: number; readonly chroma: number } {
  const [lightness, a, b] = oklab(hex);
  return { lightness, chroma: Math.hypot(a, b) };
}

type Matrix = readonly [Rgb, Rgb, Rgb];

/** Machado, Oliveira and Fernandes (2009), severity 1.0, applied to linear RGB. */
const MACHADO: Readonly<Record<Deficiency, Matrix>> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** How a person with `deficiency` sees the color, as linear RGB. */
export function simulate(hex: string, deficiency: Deficiency): Rgb {
  const [r, g, b] = linear(hex);
  const [x, y, z] = MACHADO[deficiency];
  const row = ([p, q, s]: Rgb) => clamp(p * r + q * g + s * b);
  return [row(x), row(y), row(z)];
}

/**
 * How different two colors look: Euclidean distance in OKLab × 100. With a
 * `deficiency`, both colors are first simulated as a person with it sees them.
 */
export function deltaE(first: string, second: string, deficiency?: Deficiency): number {
  const seen = (hex: string) =>
    deficiency === undefined ? oklab(hex) : oklabFromLinear(simulate(hex, deficiency));
  const [l1, a1, b1] = seen(first);
  const [l2, a2, b2] = seen(second);
  return 100 * Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}
