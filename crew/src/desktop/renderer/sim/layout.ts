// Where everything stands on the table. A laptop grows with its crew, every worker has a place of
// its own, and the laptops are arranged so that no two of them touch in the picture, for any
// number of people and any shape of the window. Only numbers in here, so tests can check it.

export type Side = 'r' | 'l';
type Point = [number, number];

/** Table units to picture units: x runs right and down, y left and down, z up. */
export const COS = 0.866;
const flat = (x: number, y: number, z = 0): Point => [(x - y) * COS, (x + y) * 0.5 - z];

/** Thickness of a laptop and height of its lid. */
export const T = 0.34;
export const H = 4.1;
/** More than this many workers stand in rows, each with a small desk. */
export const LINE = 4;
const CELL = { u: 1.55, v: 1.5, top: 1.25 };

export interface Deck {
  cols: number;
  rows: number;
  /** Along the hinge. */
  W: number;
  /** From the hinge to the front edge. */
  D: number;
}

export function deckFor(crew: number): Deck {
  const cols = crew > 12 ? 5 : 4;
  const rows = Math.max(1, Math.ceil(crew / cols));
  return { cols, rows, W: cols * CELL.u + 0.4, D: Math.max(4.6, CELL.top + rows * CELL.v + 0.35) };
}

/** The place of worker i of n: u along the hinge, v towards the front. */
export function station(i: number, crew: number): { u: number; v: number } {
  const { W, D, cols } = deckFor(crew);
  if (crew <= LINE) return { u: (W * (i + 0.5)) / Math.max(1, crew), v: D - 0.95 };
  const row = Math.floor(i / cols);
  const inRow = Math.min(cols, crew - row * cols);
  return { u: W / 2 + ((i % cols) - (inRow - 1) / 2) * CELL.u, v: CELL.top + (row + 0.5) * CELL.v };
}

/* ------------------------------------------------------------------ shapes */

export interface Crew {
  size: number;
  /** The main laptop has a flag behind its lid. */
  flag?: boolean;
}

interface Shape {
  hull: Point[];
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Smallest shape without dents around some points. */
function hullOf(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = out.slice(-2);
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

function shapeOf(points: Point[]): Shape {
  const hull = hullOf(points);
  const xs = hull.map((p) => p[0]);
  const ys = hull.map((p) => p[1]);
  return { hull, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

const shapes = new Map<string, Shape>();
/** An open laptop with its workers, seen in the picture, around the middle of its deck. */
export function outline(crew: Crew, side: Side): Shape {
  const { W, D } = deckFor(crew.size);
  const key = `${W}/${D}/${side}/${crew.flag ? 1 : 0}`;
  let s = shapes.get(key);
  if (!s) {
    const at = (u: number, v: number, z: number) => (side === 'r' ? flat(v - D / 2, W / 2 - u, z) : flat(u - W / 2, v - D / 2, z));
    const points = [at(-0.2, -1.3, H + 0.5), at(W + 0.2, -1.3, H + 0.5), at(W + 0.4, D + 0.4, 0), at(-0.2, D + 0.4, 0), at(-0.2, -0.2, 0), at(W + 0.4, -0.2, 0), at(-0.2, D, 1.6), at(W + 0.2, D, 1.6)];
    if (crew.flag) {
      const [x, y] = at(0.6, -1.3, 0);
      points.push([x, y - 6.2], [x - 1.6, y - 6.1], [x - 1.6, y - 5]);
    }
    s = shapeOf(points);
    shapes.set(key, s);
  }
  return s;
}

/** The plate in the middle, with the Captain, failed bricks and a brick on its way down. */
const CENTER = shapeOf([[-7.9, 2.9], [-7.9, 0], [-4, -6], [4, -6], [6.9, 0.6], [5.4, 1.9], [1, 4.4], [-4, 4.4]]);

/** Is there a line between two shapes? */
function apart(a: Shape, b: Shape, ax: number, ay: number, bx: number, by: number): boolean {
  if (a.x1 + ax < b.x0 + bx || b.x1 + bx < a.x0 + ax || a.y1 + ay < b.y0 + by || b.y1 + by < a.y0 + ay) return true;
  for (const { hull } of [a, b])
    for (let i = 0; i < hull.length; i++) {
      const [x1, y1] = hull[i];
      const [x2, y2] = hull[(i + 1) % hull.length];
      const nx = y2 - y1;
      const ny = x1 - x2;
      let [a0, a1, b0, b1] = [Infinity, -Infinity, Infinity, -Infinity];
      for (const [x, y] of a.hull) {
        const d = (x + ax) * nx + (y + ay) * ny;
        a0 = Math.min(a0, d);
        a1 = Math.max(a1, d);
      }
      for (const [x, y] of b.hull) {
        const d = (x + bx) * nx + (y + by) * ny;
        b0 = Math.min(b0, d);
        b1 = Math.max(b1, d);
      }
      if (a1 < b0 || b1 < a0) return true;
    }
  return false;
}

/* ------------------------------------------------------------------ seats */

export interface Seat {
  side: Side;
  /** Middle of the deck, in picture units. */
  x: number;
  y: number;
}

export interface Seating {
  seats: Seat[];
  /** Picture box around everything. */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

type Placed = Seat & { shape: Shape };
const GAP = 0.9;

/** `perSide` laptops in each of `lines` lines left and right of the plate, the rest in rows of `perRow` behind and in front of it. */
function arrange(crews: Crew[], perSide: number, lines: number, perRow: number): Placed[] {
  const n = crews.length;
  const at: Placed[] = Array(n);
  const beside = Math.min(n, 2 * perSide * lines);
  let up = CENTER.y0;
  let down = CENTER.y1;

  for (const side of ['r', 'l'] as const) {
    const mine = crews.map((_, i) => i).filter((i) => i < beside && i % 2 === (side === 'r' ? 0 : 1));
    const each = Math.ceil(mine.length / lines) || 1;
    const groups: number[][] = [];
    for (let i = 0; i < mine.length; i += each) groups.push(mine.slice(i, i + each));
    const heights = groups.map((g) => Math.max(...g.map((i) => outline(crews[i], side).y1 - outline(crews[i], side).y0)) + GAP);
    const all = heights.reduce((a, b) => a + b, 0);
    let y = (CENTER.y0 + CENTER.y1 - all) / 2;
    up = Math.min(up, y);
    down = Math.max(down, y + all);
    groups.forEach((g, row) => {
      let x = side === 'r' ? CENTER.x0 - GAP : CENTER.x1 + GAP;
      for (const i of g) {
        const shape = outline(crews[i], side);
        const w = shape.x1 - shape.x0 + GAP;
        at[i] = { side, shape, x: side === 'r' ? x - shape.x1 : x - shape.x0, y: y + heights[row] / 2 - (shape.y0 + shape.y1) / 2 };
        x += side === 'r' ? -w : w;
      }
      y += heights[row];
    });
  }

  up -= GAP;
  down += GAP;
  const rows = Math.ceil((n - beside) / perRow);
  for (let row = 0, i = beside; row < rows; row++) {
    const line = Array.from({ length: Math.ceil((n - i) / (rows - row)) }, (_, k) => i + k);
    const widths = line.map((q) => outline(crews[q], 'r').x1 - outline(crews[q], 'r').x0);
    let x = -(widths.reduce((a, b) => a + b, 0) + GAP * (line.length - 1)) / 2;
    const placed = line.map((q, k) => {
      const side: Side = x + widths[k] / 2 <= 0.01 ? 'r' : 'l'; // everybody looks at the plate
      const shape = outline(crews[q], side);
      const p: Placed = { side, shape, x: x - shape.x0, y: 0 };
      x += widths[k] + GAP;
      return p;
    });
    const height = Math.max(...placed.map(({ shape }) => shape.y1 - shape.y0));
    placed.forEach((p, k) => (at[line[k]] = { ...p, y: (row % 2 ? down + height / 2 : up - height / 2) - (p.shape.y0 + p.shape.y1) / 2 }));
    if (row % 2) down += height + GAP;
    else up -= height + GAP;
    i += line.length;
  }
  return at;
}

const free = (at: Placed[], fx: number, fy: number) =>
  at.every((a, i) => apart(a.shape, CENTER, a.x * fx, a.y * fy, 0, 0) && at.every((b, j) => j <= i || apart(a.shape, b.shape, a.x * fx, a.y * fy, b.x * fx, b.y * fy)));

/** Tries every arrangement, moves each one together, and keeps the one that can be shown largest. */
export function seatAll(crews: Crew[], width: number, height: number): Seating {
  const none: Seating = { seats: [], x0: CENTER.x0, x1: CENTER.x1, y0: CENTER.y0, y1: CENTER.y1 };
  const n = crews.length;
  if (!n) return none;
  let best: Seating | undefined;
  let bestK = 0;
  for (let perSide = 0; perSide <= 4; perSide++)
    for (let lines = 1; lines <= (perSide ? 4 : 1); lines++) {
      if (lines > 1 && n <= 2 * perSide * (lines - 1)) break;
      for (let perRow = 1; perRow <= 8; perRow++) {
        if (perRow > 1 && n <= 2 * perSide * lines) break;
        const at = arrange(crews, perSide, lines, perRow);
        // The shapes are slanted, so everything can come closer until two of them would touch.
        let [fx, fy] = [1, 1];
        for (let f = 0.95; f > 0.58 && free(at, fx, f); f -= 0.05) fy = f;
        for (let f = 0.95; f > 0.68 && free(at, f, fy); f -= 0.05) fx = f;
        const box = { x0: CENTER.x0, x1: CENTER.x1, y0: CENTER.y0, y1: CENTER.y1 };
        for (const { shape, x, y } of at) {
          box.x0 = Math.min(box.x0, x * fx + shape.x0);
          box.x1 = Math.max(box.x1, x * fx + shape.x1);
          box.y0 = Math.min(box.y0, y * fy + shape.y0);
          box.y1 = Math.max(box.y1, y * fy + shape.y1);
        }
        const k = scaleFor(box, width, height);
        if (k > bestK * 1.02) {
          bestK = k;
          best = { ...box, seats: at.map(({ side, x, y }) => ({ side, x: x * fx, y: y * fy })) };
        }
      }
    }
  return best ?? none;
}

/** Pixels per unit, so that a box fits, with a little air and room for the labels. */
export const scaleFor = (b: { x0: number; x1: number; y0: number; y1: number }, width: number, height: number) => Math.min(width / (b.x1 - b.x0 + 2), height / (b.y1 - b.y0 + 2.4));

/** For tests: do two laptops, or a laptop and the plate, touch? */
export function touching(crews: Crew[], s: Seating): string[] {
  const at = s.seats.map((x, i) => ({ ...x, shape: outline(crews[i], x.side) }));
  const out: string[] = [];
  at.forEach((a, i) => {
    if (!apart(a.shape, CENTER, a.x, a.y, 0, 0)) out.push(`${i} and the plate`);
    for (let j = i + 1; j < at.length; j++) if (!apart(a.shape, at[j].shape, a.x, a.y, at[j].x, at[j].y)) out.push(`${i} and ${j}`);
  });
  return out;
}
