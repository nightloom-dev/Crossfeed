/**
 * Draws a field of streamlines (`flowField.ts`) on a canvas.
 *
 * The graphics card draws the lines (WebGL 2). A stage holds tens of thousands of steps, and
 * the 2D canvas takes about a tenth of a second to stroke them on a dense screen, whatever
 * the card: no way to follow a price that moves. The card draws them every frame, so the
 * field bends with the price, comets run along the lines that carry money, and the gray
 * lines sway.
 *
 * Where the card can't be used (no WebGL 2, or only a software one, which is slower still),
 * the 2D canvas draws the field once a move, and the drawing stands still.
 */
import { type Field, STEP } from "./flowField.js";

/** Where a moving drawing is in its motion. */
export interface Motion {
  /** How long the drawing has been moving, in seconds: the gray lines sway and glimmer by it. */
  readonly clock: number;
  /** How far the comets have run, in pixels. */
  readonly run: number;
  /** How far the haze on the gray lines has drifted the way money flows, in pixels. */
  readonly drift: number;
}

export interface Painter {
  /** Whether the drawing can move: a field a frame, comets along its lines, a sway of the rest. */
  readonly live: boolean;
  /** Fits the drawing to its canvas: the stage's size in pixels, and device pixels a pixel. */
  resize(width: number, height: number, ratio: number): void;
  /** Draws a field: where its motion is, or with `null` standing still, with no comets. */
  paint(field: Field, motion: Motion | null): void;
  /** Lets go of the canvas. */
  dispose(): void;
}

/** A gray line: its width in pixels, and its opacity where its haze is thickest. */
const GRAY = { width: 0.8, alpha: 0.68 };
/** A line that carries money grows wider and darker the way money goes: at its start, and at its end. */
const BLUE = { thin: 0.9, wide: 1.45, light: 0.36, dark: 0.92 };
/** A comet: how much wider than its line its head is, how long it is, how far apart two are on a line, in pixels. */
const COMET = { width: 1.1, length: 60, gap: 210 };
/** How far the gray lines sway up and down, in pixels: a slow wave, and a shorter one against it. */
const SWAY = { slow: 2.2, quick: 1.1 };
/** Half the width of the strip a step is drawn in: room for a comet's head and its soft edge. */
const HALF = 2.5;

/** What the card is told of each point: x, y, its distance along its line, the line's length, kind, phase and weight. */
const RECORD = 7;
/** A line's kind: 1 carries money. The last point of a line has none. */
const LAST = -1;

/*
 * The shaders carry no comments of their own: they travel to the visitor as they are written.
 *
 * One instance is one step of a line, from point `a` to the next, `b`, drawn as a strip.
 * No step starts at a line's last point: its strip is sent off the stage. A point of a gray
 * line is lifted by two waves that cross the stage, the same for both steps that share it.
 */
const VERTEX = `#version 300 es
in vec2 corner;
in vec4 a;
in vec3 tag;
in vec3 b;
uniform vec2 stage;
uniform float clock;
out float across;
out float along;
flat out float span;
flat out float kind;
flat out float phase;
flat out float weight;
vec2 swayed(vec2 p) {
  return p + vec2(0.0, (1.0 - tag.x) * (${SWAY.slow.toFixed(2)} * sin(p.x / 90.0 + p.y / 140.0 - clock * 0.7) + ${SWAY.quick.toFixed(2)} * sin(p.x / 37.0 - p.y / 60.0 + clock * 1.1)));
}
void main() {
  if (tag.x < 0.0) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }
  vec2 from = swayed(a.xy);
  vec2 to = swayed(b.xy);
  vec2 ahead = to - from;
  vec2 side = normalize(vec2(-ahead.y, ahead.x));
  vec2 at = mix(from, to, corner.x) + side * corner.y * ${HALF.toFixed(2)};
  across = corner.y * ${HALF.toFixed(2)};
  along = mix(a.z, b.z, corner.x);
  span = a.w;
  kind = tag.x;
  phase = tag.y;
  weight = tag.z;
  gl_Position = vec4(at.x / stage.x * 2.0 - 1.0, 1.0 - at.y / stage.y * 2.0, 0.0, 1.0);
}`;

/*
 * A gray line is a haze: lighter and darker along its length, drifting the way money flows,
 * and each line glimmers a little in its own time. A line that carries money grows wider and
 * darker toward its end, and fades at both, under the venues' marks. A comet is faint at its
 * tail and solid at its head, which leads down the line; `lap` is where a point stands
 * between two comets. The strip's edge is softened over one device pixel.
 */
const FRAGMENT = `#version 300 es
precision highp float;
in float across;
in float along;
flat in float span;
flat in float kind;
flat in float phase;
flat in float weight;
uniform float ratio;
uniform float clock;
uniform float run;
uniform float drift;
uniform float comets;
uniform vec3 gray;
uniform vec3 blue;
out vec4 color;
void main() {
  float share = clamp(along / max(span, 1.0), 0.0, 1.0);
  float rest = span - along;
  float lap = fract((along - run) / ${COMET.gap.toFixed(1)} + phase);
  float comet = kind * comets * smoothstep(${(1 - COMET.length / COMET.gap).toFixed(4)}, 1.0, lap) * smoothstep(0.0, 24.0, rest);
  float haze = 0.62 + 0.26 * sin((along - drift) / 61.0 + phase * 40.0) + 0.12 * sin((along - drift * 1.6) / 19.0 + phase * 91.0);
  float glimmer = 1.0 + 0.16 * sin(clock * 1.1 + phase * 53.0 + along / 140.0);
  float faint = ${GRAY.alpha.toFixed(2)} * haze * glimmer * smoothstep(0.0, 36.0, min(along, rest));
  float dark = mix(${BLUE.light.toFixed(2)}, ${BLUE.dark.toFixed(2)}, share) * smoothstep(0.0, 18.0, along) * smoothstep(0.0, 30.0, rest);
  float width = mix(${GRAY.width.toFixed(2)}, mix(${BLUE.thin.toFixed(2)}, ${BLUE.wide.toFixed(2)}, share), kind) + comet * ${COMET.width.toFixed(2)};
  float cover = clamp((width * 0.5 - abs(across)) * ratio + 0.5, 0.0, 1.0);
  float alpha = max(mix(faint, dark, kind), comet) * cover * weight;
  color = vec4(mix(gray, blue, kind) * alpha, alpha);
}`;

/** The field's two colors as the page gives them (`web.css`), a contrast theme's included. */
function inks(canvas: HTMLCanvasElement): { gray: string; blue: string } {
  const style = getComputedStyle(canvas);
  return {
    gray: style.getPropertyValue("--flow-line").trim(),
    blue: style.getPropertyValue("--flow-move").trim(),
  };
}

/**
 * Whether a graphics card draws WebGL here. A software WebGL takes half a second a frame,
 * and the browser doesn't always own up to it, so its name is read too. Asked of a canvas
 * nothing else needs: one that gave a WebGL context can't draw in 2D afterwards.
 */
function hasCard(): boolean {
  const gl = document
    .createElement("canvas")
    .getContext("webgl2", { failIfMajorPerformanceCaveat: true });
  if (gl === null) {
    return false;
  }
  let renderer = String(gl.getParameter(gl.RENDERER));
  // Chromium hides the name behind this one; elsewhere the extension is not needed.
  if (renderer === "WebKit WebGL") {
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    renderer = info === null ? renderer : String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  }
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return !/swiftshader|llvmpipe|softpipe|software/iu.test(renderer);
}

/** The card's painter, or `null` where the card can't be used. */
function cardPainter(canvas: HTMLCanvasElement, redraw: () => void): Painter | null {
  if (!hasCard()) {
    return null;
  }
  const gl = canvas.getContext("webgl2", { antialias: false });
  // Any CSS color as the card wants it: red, green and blue from 0 to 1.
  const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (gl === null || probe === null) {
    return null;
  }
  const parts = (css: string): [number, number, number] => {
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = css;
    probe.fillRect(0, 0, 1, 1);
    const [red = 0, green = 0, blue = 0] = probe.getImageData(0, 0, 1, 1).data;
    return [red / 255, green / 255, blue / 255];
  };

  let program: WebGLProgram | null = null;
  let shapes: WebGLVertexArrayObject | null = null;
  let points: WebGLBuffer | null = null;
  let records = new Float32Array(0);
  let steps = 0;
  let loaded: Field | null = null;
  /** Sent to the card with the next frame: the stage's size and the colors. */
  let fitted = false;
  let size = { width: 0, height: 0, ratio: 1 };

  /** Builds what the card keeps: the program and the buffers. Again after the card lost them. */
  const prepare = (): boolean => {
    const built = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
      const shader = gl.createShader(type);
      if (shader === null) {
        return false;
      }
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(built, shader);
    }
    gl.linkProgram(built);
    if (!gl.getProgramParameter(built, gl.LINK_STATUS)) {
      return false;
    }
    program = built;
    shapes = gl.createVertexArray();
    gl.bindVertexArray(shapes);
    // The strip's four corners: along the step from 0 to 1, across it from −1 to 1.
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(built, "corner");
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    // A step reads its own point and the next one from the same row of records.
    points = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, points);
    const stride = RECORD * 4;
    for (const [name, count, offset] of [
      ["a", 4, 0],
      ["tag", 3, 16],
      ["b", 3, stride],
    ] as const) {
      const at = gl.getAttribLocation(built, name);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, count, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(at, 1);
    }
    // Where lines cross, the darker one shows, as on paper: ink doesn't add up.
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.MAX);
    loaded = null;
    fitted = false;
    return true;
  };
  if (!prepare()) {
    return null;
  }

  const lost = (event: Event) => event.preventDefault();
  const restored = () => {
    if (prepare()) {
      redraw();
    }
  };
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", restored);

  const load = (field: Field): void => {
    const count = field.points.length / 2;
    if (records.length < count * RECORD) {
      records = new Float32Array(count * RECORD);
    }
    let at = 0;
    for (let line = 0; line < field.lines; line++) {
      const first = field.starts[line] ?? 0;
      const end = field.starts[line + 1] ?? first;
      const span = (end - first - 1) * STEP;
      // Lines next to each other get phases far apart, so their comets never run in step.
      const phase = (line * 0.754_877_666_2) % 1;
      for (let point = first; point < end; point++) {
        records[at] = field.points[point * 2] ?? 0;
        records[at + 1] = field.points[point * 2 + 1] ?? 0;
        records[at + 2] = (point - first) * STEP;
        records[at + 3] = span;
        records[at + 4] = point === end - 1 ? LAST : (field.carries[line] ?? 0);
        records[at + 5] = phase;
        records[at + 6] = field.weight[line] ?? 0;
        at += RECORD;
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, points);
    gl.bufferData(gl.ARRAY_BUFFER, records, gl.DYNAMIC_DRAW, 0, count * RECORD);
    steps = Math.max(0, count - 1);
    loaded = field;
  };

  return {
    live: true,
    resize(width, height, ratio) {
      size = { width, height, ratio };
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      fitted = false;
    },
    paint(field, motion) {
      const drawing = program;
      if (drawing === null || gl.isContextLost()) {
        return;
      }
      // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's own method, not a React hook.
      gl.useProgram(drawing);
      gl.bindVertexArray(shapes);
      if (field !== loaded) {
        load(field);
      }
      const set = (name: string, value: number) =>
        gl.uniform1f(gl.getUniformLocation(drawing, name), value);
      if (!fitted) {
        const colors = inks(canvas);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.uniform2f(gl.getUniformLocation(drawing, "stage"), size.width, size.height);
        set("ratio", size.ratio);
        gl.uniform3f(gl.getUniformLocation(drawing, "gray"), ...parts(colors.gray));
        gl.uniform3f(gl.getUniformLocation(drawing, "blue"), ...parts(colors.blue));
        fitted = true;
      }
      set("clock", motion?.clock ?? 0);
      // Whole gaps between comets change nothing, and a small number keeps its precision.
      set("run", (motion?.run ?? 0) % COMET.gap);
      set("drift", motion?.drift ?? 0);
      set("comets", motion === null ? 0 : 1);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, steps);
    },
    dispose() {
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", restored);
    },
  };
}

/** The 2D canvas's painter: the same lines, drawn once a field, even along their length. */
function plainPainter(canvas: HTMLCanvasElement): Painter {
  const context = canvas.getContext("2d");
  let drawn: Field | null = null;
  let size = { width: 0, height: 0, ratio: 1 };
  return {
    live: false,
    resize(width, height, ratio) {
      size = { width, height, ratio };
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      drawn = null;
    },
    paint(field) {
      if (context === null || field === drawn) {
        return;
      }
      drawn = field;
      const colors = inks(canvas);
      context.setTransform(size.ratio, 0, 0, size.ratio, 0, 0);
      context.clearRect(0, 0, size.width, size.height);
      for (const money of [0, 1]) {
        context.beginPath();
        for (let line = 0; line < field.lines; line++) {
          // A line that is only coming in would stand out at full strength: left out.
          if (field.carries[line] !== money || (field.weight[line] ?? 0) < 0.5) {
            continue;
          }
          const first = field.starts[line] ?? 0;
          const end = field.starts[line + 1] ?? first;
          context.moveTo(field.points[first * 2] ?? 0, field.points[first * 2 + 1] ?? 0);
          for (let point = first + 1; point < end; point++) {
            context.lineTo(field.points[point * 2] ?? 0, field.points[point * 2 + 1] ?? 0);
          }
        }
        context.strokeStyle = money === 1 ? colors.blue : colors.gray;
        // Even along its length: between a line's lightest and its darkest.
        context.globalAlpha = money === 1 ? (BLUE.light + BLUE.dark) / 2 + 0.16 : GRAY.alpha * 0.74;
        context.lineWidth = money === 1 ? (BLUE.thin + BLUE.wide) / 2 : GRAY.width;
        context.stroke();
      }
    },
    dispose() {},
  };
}

/**
 * A painter for a canvas: the card's where it can be used, the 2D canvas's elsewhere.
 * `redraw` is called when the card has lost the drawing and it has to be painted again.
 */
export function createPainter(canvas: HTMLCanvasElement, redraw: () => void): Painter {
  return cardPainter(canvas, redraw) ?? plainPainter(canvas);
}
