/**
 * The field of streamlines on the home page (docs/ux/design-system.md, «Поле линий»): a
 * drawing of how money moves between the venues. An even flow crosses the stage. A price
 * move opens a source at the venue that has room and a sink at the venue that runs short, as
 * strong as the move is large: the lines that leave the source all end in the sink, inside an
 * oval the even flow passes around. Those lines carry money and are drawn in the blue; no
 * other line is.
 *
 * Nothing here is random: every line starts from the same place whatever the move, so a move
 * of the slider bends the same lines instead of drawing new ones.
 */

export type Venue = "kamino" | "phoenix";

interface Point {
  readonly x: number;
  readonly y: number;
}

/** Where the venues stand, in shares of the stage's width and height; their marks stand there too. */
export const POLES: Readonly<Record<Venue, Point>> = {
  kamino: { x: 0.22, y: 0.5 },
  phoenix: { x: 0.78, y: 0.5 },
};

/** The lines of a field, packed: a field is built again on every frame of a price's move. */
export interface Field {
  /** How many lines there are. */
  readonly lines: number;
  /** Every line's points one line after another, x and y in turn, in the stage's pixels. */
  readonly points: Float32Array;
  /** The index in `points` of each line's first point, and after the last line, of the end. */
  readonly starts: Uint32Array;
  /**
   * For each line, 1 when it carries money: it leaves the venue that has room and ends at
   * the venue that runs short. Drawn in the blue, thicker toward its end.
   */
  readonly carries: Uint8Array;
  /** For each line, how fully it is drawn, from 0 to 1: a growing move brings a line in by degrees. */
  readonly weight: Float32Array;
  /** The venue money flows to, or `null` while prices stand still. */
  readonly short: Venue | null;
}

/**
 * The length of one step along a line, in pixels: every two points of a line are this far
 * apart. The tightest turn a line takes is around a venue, 17 pixels away, and there a step
 * of 6 leaves the true curve by a quarter of a pixel.
 */
export const STEP = 6;
/** How close to a venue a line that carries money starts and ends, in pixels: under the venue's mark. */
const REACH = 17;
/** How far past the stage's sides a line runs before it is cut, in pixels. */
const MARGIN = 30;
/** How far above the stage and below it the gray lines start: the oval pushes them into view. */
const OVER = 60;
/** The stage width the measures below are for. A narrower stage scales them down, to this share at least. */
const FULL_WIDTH = 1344;
const SMALLEST = 0.42;
/** How far apart the gray lines enter a full stage, in pixels. */
const GAP = 7;
/**
 * The source's strength at the largest move on a full stage: the oval then stands about 150
 * pixels above the venues and below them. On a low stage the strength is this share of the
 * height at most, so the oval keeps inside it.
 */
const STRENGTH = 63;
const STRENGTH_TO_HEIGHT = 0.14;
/** How far the even flow's two waves carry a line off its straight course on a full stage, in pixels. */
const SWELL = 26;
const RIPPLE = 14;
/** Where the flow splits around the oval it slows to a stop. Below this share of its speed a line ends. */
const STILL = 0.22;
/** The golden angle, in radians: the lines that carry money leave the source this far apart in turn. */
const TURN = 2.399_963;
/** The even flow is kept on a grid this fine, in pixels; its waves are hundreds long. */
const CELL = 8;
/** How far past the stage the grid reaches: as far as a line may run, and a step more. */
const PAST_X = MARGIN + STEP;
const PAST_Y = MARGIN + OVER + STEP;

interface Flow {
  readonly width: number;
  readonly height: number;
  readonly columns: number;
  /** The flow at each node of the grid, x and y in turn. */
  readonly nodes: Float32Array;
}

/**
 * The even flow over a stage, left to right, on a grid. It is the slope of one height map
 * (y, and two waves on it), so its lines neither bunch nor part: what enters evenly spaced
 * stays so. It doesn't depend on the price move, so it is worked out once a stage's size: a
 * line asks for it twice a step, and its sines would cost most of a field.
 */
let kept: Flow | null = null;
function evenFlow(width: number, height: number, wave: number): Flow {
  if (kept !== null && kept.width === width && kept.height === height) {
    return kept;
  }
  const columns = Math.ceil((width + 2 * PAST_X) / CELL) + 2;
  const rows = Math.ceil((height + 2 * PAST_Y) / CELL) + 2;
  const nodes = new Float32Array(columns * rows * 2);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const x = column * CELL - PAST_X;
      const y = row * CELL - PAST_Y;
      const a = x / (210 * wave) + 0.8;
      const b = y / (170 * wave) + 0.3;
      const c = x / (120 * wave) - y / (260 * wave) + 2;
      const at = (row * columns + column) * 2;
      nodes[at] = 1 - (SWELL / 170) * Math.sin(a) * Math.sin(b) - (RIPPLE / 260) * Math.cos(c);
      nodes[at + 1] = -((SWELL / 210) * Math.cos(a) * Math.cos(b) + (RIPPLE / 120) * Math.cos(c));
    }
  }
  kept = { width, height, columns, nodes };
  return kept;
}

/**
 * The lines of a stage `width` by `height` pixels for a price move of `stress`: from −1, the
 * largest fall the page shows, to 1, the largest rise. On a fall Kamino runs short and money
 * flows to it from Phoenix; on a rise the other way.
 */
export function buildField(width: number, height: number, stress: number): Field {
  const move = Math.min(1, Math.abs(stress));
  const rise = stress > 0;
  const short: Venue | null = rise ? "phoenix" : stress < 0 ? "kamino" : null;
  const from = POLES[rise ? "kamino" : "phoenix"];
  const to = POLES[rise ? "phoenix" : "kamino"];
  const fromX = from.x * width;
  const fromY = from.y * height;
  const toX = to.x * width;
  const toY = to.y * height;
  // The even flow runs from the source's side to the sink's.
  const sense = rise ? 1 : -1;
  const scale = Math.max(SMALLEST, Math.min(1, width / FULL_WIDTH));
  const strength = Math.min(STRENGTH * scale, STRENGTH_TO_HEIGHT * height) * move;
  const gap = GAP * (0.8 + 0.2 * scale);
  const { columns, nodes } = evenFlow(width, height, 0.55 + 0.45 * scale);

  // The flow at a point: its direction as a unit vector, and its speed. The even flow
  // between its grid's nodes, and on it the source and the sink.
  let ux = 0;
  let uy = 0;
  let speed = 1;
  const direct = (x: number, y: number): void => {
    const gx = (x + PAST_X) / CELL;
    const gy = (y + PAST_Y) / CELL;
    const column = Math.floor(gx);
    const row = Math.floor(gy);
    const right = gx - column;
    const down = gy - row;
    const at = (row * columns + column) * 2;
    const below = at + columns * 2;
    const topX = (nodes[at] ?? 0) * (1 - right) + (nodes[at + 2] ?? 0) * right;
    const topY = (nodes[at + 1] ?? 0) * (1 - right) + (nodes[at + 3] ?? 0) * right;
    const lowX = (nodes[below] ?? 0) * (1 - right) + (nodes[below + 2] ?? 0) * right;
    const lowY = (nodes[below + 1] ?? 0) * (1 - right) + (nodes[below + 3] ?? 0) * right;
    let fx = sense * (topX * (1 - down) + lowX * down);
    let fy = sense * (topY * (1 - down) + lowY * down);
    if (strength > 0) {
      const sx = x - fromX;
      const sy = y - fromY;
      const tx = x - toX;
      const ty = y - toY;
      // The 36 keeps the flow finite at the venues themselves.
      const away = sx * sx + sy * sy + 36;
      const toward = tx * tx + ty * ty + 36;
      fx += strength * (sx / away - tx / toward);
      fy += strength * (sy / away - ty / toward);
    }
    speed = Math.sqrt(fx * fx + fy * fy);
    ux = fx / (speed || 1);
    uy = fy / (speed || 1);
  };

  const grays = Math.ceil((height + 2 * OVER) / gap);
  const rays = (2 * Math.PI * strength) / gap;
  // A gray line crosses the stage and wanders on the way; a line that carries money rounds the oval at most.
  const mostGray = Math.ceil(((width + 2 * MARGIN) / STEP) * 1.6);
  const mostRay = Math.ceil(((width + height) * 1.5) / STEP);
  const count = grays + Math.ceil(rays);
  const points = new Float32Array((grays * (mostGray + 1) + Math.ceil(rays) * (mostRay + 1)) * 2);
  const starts = new Uint32Array(count + 1);
  const carries = new Uint8Array(count);
  const weight = new Float32Array(count);
  let lines = 0;
  let used = 0;

  // Follows a line from a point, with the flow (`way` 1) or against it (−1), a midpoint step
  // at a time, and says whether it ended at the venue that runs short.
  const trace = (startX: number, startY: number, way: number, most: number): boolean => {
    let x = startX;
    let y = startY;
    points[used * 2] = x;
    points[used * 2 + 1] = y;
    used += 1;
    for (let step = 0; step < most; step++) {
      direct(x, y);
      if (speed < STILL) {
        return false;
      }
      const half = (way * STEP) / 2;
      direct(x + ux * half, y + uy * half);
      x += ux * way * STEP;
      y += uy * way * STEP;
      if (x < -MARGIN || x > width + MARGIN || y < -MARGIN - OVER || y > height + MARGIN + OVER) {
        return false;
      }
      if (strength > 0) {
        if ((x - toX) ** 2 + (y - toY) ** 2 < REACH ** 2) {
          return true;
        }
        if ((x - fromX) ** 2 + (y - fromY) ** 2 < REACH ** 2) {
          return false;
        }
      }
      points[used * 2] = x;
      points[used * 2 + 1] = y;
      used += 1;
    }
    return false;
  };
  // Keeps the line traced from `first`, or drops one too short to read as a line.
  const keep = (first: number, money: boolean, share: number): void => {
    if (used - first < 5) {
      used = first;
      return;
    }
    starts[lines] = first;
    carries[lines] = money ? 1 : 0;
    weight[lines] = share;
    lines += 1;
  };

  // The gray lines enter at the left edge, evenly spaced, whichever way the flow runs.
  for (let index = 0; index < grays; index++) {
    const first = used;
    trace(-MARGIN, -OVER + (index + 0.5) * gap, sense, mostGray);
    keep(first, false, 1);
  }
  // As many lines leave the source as carry its flow at the gray lines' own spacing. The
  // newest comes in by degrees, so a growing move adds no line at once; one that leaves the
  // stage instead of reaching the sink is gray and faint.
  for (let ray = 0; ray < rays; ray++) {
    const first = used;
    const angle = 0.37 + ray * TURN;
    const arrived = trace(
      fromX + REACH * Math.cos(angle),
      fromY + REACH * Math.sin(angle),
      1,
      mostRay,
    );
    keep(first, arrived, Math.min(1, rays - ray) * (arrived ? 1 : 0.6));
  }
  starts[lines] = used;
  return {
    lines,
    points: points.subarray(0, used * 2),
    starts: starts.subarray(0, lines + 1),
    carries: carries.subarray(0, lines),
    weight: weight.subarray(0, lines),
    short,
  };
}

/** How long the price rests at the end of a fall or a rise when it moves by itself, and how long it takes from one to the other, in seconds. */
const REST = 3.5;
const CROSSING = 7.5;

/**
 * The price moving by itself, `seconds` after it started: from −1, the end of a fall, to 1,
 * the end of a rise, and back. It rests at each end, where the drawing shows the most, and
 * eases through the middle.
 */
export function swing(seconds: number): number {
  const half = REST + CROSSING;
  const into = seconds % half;
  const side = seconds % (2 * half) < half ? -1 : 1;
  return side * (into < REST ? 1 : Math.cos(((into - REST) / CROSSING) * Math.PI));
}

/**
 * When in its own motion the price stands at `value` (−1 to 1) on its way up, in seconds:
 * where `swing` takes up a price a visitor has left. Past an end, that end's rest.
 */
export function swingFrom(value: number): number {
  if (value <= -1) {
    return 0;
  }
  return REST + (value >= 1 ? 1 : Math.acos(-value) / Math.PI) * CROSSING;
}
