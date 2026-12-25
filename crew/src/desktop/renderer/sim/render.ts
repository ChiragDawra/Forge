// Draws the table from world.ts on a 2D canvas. Everything is made of shapes; there are no images.
import type { ProviderId } from '../../../core/protocol.js';
import { H, LINE, scaleFor, station, T } from './layout.js';
import { brickHeight, brickSize, CAPTAIN, DESK, isBusy, iso, plateSlot, PLATE, type Brick, type Laptop, type P3, type Robot, type World } from './world.js';
import type { Selection } from '../store.js';

export interface Camera {
  /** Middle of the picture, in picture units. */
  x: number;
  y: number;
  /** Pixels per unit. */
  k: number;
}

export interface Hit {
  x: number;
  y: number;
  w: number;
  h: number;
  sel: NonNullable<Selection>;
  label: string;
}

export const PROVIDER_COLORS: Record<ProviderId, string> = { claude: '#E8825A', codex: '#7BD88F', antigravity: '#6FA8FF', gemini: '#B39BFF', opencode: '#FFD35C', custom: '#D8D8D8', mock: '#7FE0DB' };

/** What is drawn depends on how large it is on the screen, in pixels per unit. */
const DETAIL = {
  /** Below this a robot is a simple figure and cannot be clicked on its own. */
  robots: 11,
  /** Below this every laptop has one label instead of labels for its robots. */
  labels: 17,
  /** From here on names fit on the floor of a full laptop, or below the robots of a small crew. */
  floor: 21,
  /** From here on there is room above a robot for what it does. The screen says it too. */
  words: 26,
};

const HEAD = '"Bricolage Grotesque Variable", system-ui, sans-serif';
const TEXT = '"Instrument Sans Variable", system-ui, sans-serif';
const MONO = '"Martian Mono Variable", ui-monospace, monospace';

interface Look {
  mat: string;
  fine: string;
  bold: string;
  print: string;
  shadow: string;
  deck: string;
  key: string;
  keyTop: string;
  lid: string;
  screen: string;
  plate: string;
  tag: string;
  tagInk: string;
}

const DAY: Look = { mat: '#1F6B5A', fine: 'rgba(255,255,255,.055)', bold: 'rgba(255,255,255,.13)', print: 'rgba(255,255,255,.26)', shadow: 'rgba(8,40,32,.32)', deck: '#D9DEDC', key: '#AEB7B4', keyTop: '#F1F4F2', lid: '#C3CBC8', screen: '#12211E', plate: '#E4E9E6', tag: '#F6F7F4', tagInk: '#16211E' };
const NIGHT: Look = { mat: '#12342E', fine: 'rgba(255,255,255,.04)', bold: 'rgba(255,255,255,.09)', print: 'rgba(255,255,255,.2)', shadow: 'rgba(0,0,0,.4)', deck: '#8F9A97', key: '#5D6865', keyTop: '#B4BDBA', lid: '#7B8683', screen: '#0A1412', plate: '#A9B3B0', tag: '#22302D', tagInk: '#F0F4F2' };

const shades = new Map<string, string>();
/** Lighter (k > 0) or darker (k < 0). */
export function shade(hex: string, k: number): string {
  const key = hex + k;
  const hit = shades.get(key);
  if (hit) return hit;
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) => Math.round(k < 0 ? c * (1 + k) : c + (255 - c) * k);
  const out = `#${((f(n >> 16) << 16) | (f((n >> 8) & 255) << 8) | f(n & 255)).toString(16).padStart(6, '0')}`;
  shades.set(key, out);
  return out;
}

const inks = new Map<string, string>();
/** Dark or white text, whichever reads better on a color. */
export function inkOn(hex: string): string {
  let ink = inks.get(hex);
  if (!ink) {
    const n = parseInt(hex.slice(1), 16);
    const f = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const light = 0.2126 * f(n >> 16) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255);
    ink = light > 0.3 ? '#16211E' : '#FFFFFF';
    inks.set(hex, ink);
  }
  return ink;
}

type Inset = { top: number; right: number; bottom: number; left: number };
/** The part of the window that no panel covers. */
export const freeArea = (width: number, height: number, inset: Inset) => ({ w: Math.max(160, width - inset.left - inset.right), h: Math.max(160, height - inset.top - inset.bottom) });

/** Camera that shows everything, or one laptop. */
export function fit(w: World, width: number, height: number, inset: Inset, focus?: string | null): Camera {
  const b = w.bounds(focus ?? undefined);
  const free = freeArea(width, height, inset);
  const k = Math.max(3, Math.min(focus ? 64 : 46, scaleFor(b, free.w, free.h)));
  return { k, x: (b.x0 + b.x1) / 2 - (inset.left - inset.right) / 2 / k, y: (b.y0 + b.y1) / 2 - (inset.top - inset.bottom) / 2 / k };
}

const cut = (text: string, max: number, tail = false) => (text.length <= max ? text : tail ? `…${text.slice(1 - max)}` : `${text.slice(0, max - 1)}…`);

export class Renderer {
  hits: Hit[] = [];
  private crews = new Map<string, Robot[]>();
  private carried = new Map<string, Brick[]>();
  private c!: CanvasRenderingContext2D;
  private cam!: Camera;
  private look!: Look;
  private w!: World;
  private ox = 0;
  private oy = 0;
  private dpr = 1;
  private tags: { x: number; y: number; w: number; h: number }[] = [];

  draw(c: CanvasRenderingContext2D, w: World, cam: Camera, o: { width: number; height: number; dpr: number; dark: boolean; selection: Selection; hover: Selection }): void {
    this.c = c;
    this.w = w;
    this.cam = cam;
    this.look = o.dark ? NIGHT : DAY;
    this.dpr = o.dpr;
    this.ox = o.width / 2 - cam.x * cam.k;
    this.oy = o.height / 2 - cam.y * cam.k;
    this.hits = [];
    this.tags = [];
    c.setTransform(o.dpr, 0, 0, o.dpr, 0, 0);
    c.lineJoin = 'round';
    c.lineCap = 'round';

    this.crews = new Map([...w.laptops.keys()].map((id) => [id, []]));
    for (const r of w.robots.values()) this.crews.get(r.member)?.push(r);
    this.carried.clear();
    for (const b of w.bricks.values()) {
      const at = b.place === 'robot' && b.t >= 1 ? w.robots.get(b.worker ?? '')?.member : undefined;
      if (at) this.carried.set(at, [...(this.carried.get(at) ?? []), b]);
    }

    this.mat(o.width, o.height);
    for (const l of w.laptops.values()) this.cable(l);

    // From the back of the table to the front.
    const items: { d: number; draw: () => void }[] = [...w.laptops.values()].map((l) => ({ d: l.mx + l.my, draw: () => this.laptop(l) }));
    items.push({ d: 0, draw: () => this.plate() });
    if (w.captain) items.push({ d: CAPTAIN.x + CAPTAIN.y, draw: () => this.captain() });
    items.sort((a, b) => a.d - b.d).forEach((i) => i.draw());

    for (const b of w.bricks.values()) if (b.t < 1 || b.place === 'gate' || b.place === 'pool') this.floating(b);
    for (const s of w.sparks) this.dot(s.at, 0.09, s.color, Math.min(1, s.life * 2));
    for (const p of w.planes) this.plane(p);

    this.marks(o.selection, o.hover);
  }

  /* ---------------------------------------------------------------- basics */

  private at(p: P3): [number, number] {
    const q = iso(p.x, p.y, p.z);
    return [this.ox + q.x * this.cam.k, this.oy + q.y * this.cam.k];
  }

  private poly(points: P3[], fill: string, stroke?: string, width = 1): void {
    const c = this.c;
    c.beginPath();
    points.forEach((p, i) => (i ? c.lineTo(...this.at(p)) : c.moveTo(...this.at(p))));
    c.closePath();
    if (fill) {
      c.fillStyle = fill;
      c.fill();
    }
    if (stroke) {
      c.strokeStyle = stroke;
      c.lineWidth = width;
      c.stroke();
    }
  }

  private box(x: number, y: number, z: number, w: number, d: number, h: number, color: string): void {
    const t = z + h;
    this.poly([{ x: x + w, y, z }, { x: x + w, y: y + d, z }, { x: x + w, y: y + d, z: t }, { x: x + w, y, z: t }], shade(color, -0.16));
    this.poly([{ x, y: y + d, z }, { x: x + w, y: y + d, z }, { x: x + w, y: y + d, z: t }, { x, y: y + d, z: t }], shade(color, -0.32));
    this.poly([{ x, y, z: t }, { x: x + w, y, z: t }, { x: x + w, y: y + d, z: t }, { x, y: y + d, z: t }], color);
  }

  /** Draw flat things on a tilted surface: `o` is its corner, one unit right is `r`, one down is `d`. */
  private onPlane(o: P3, r: P3, d: P3, fn: (c: CanvasRenderingContext2D) => void): void {
    const c = this.c;
    const [x, y] = this.at(o);
    const [rx, ry] = this.at({ x: o.x + r.x, y: o.y + r.y, z: o.z + r.z });
    const [dx, dy] = this.at({ x: o.x + d.x, y: o.y + d.y, z: o.z + d.z });
    c.save();
    c.setTransform((rx - x) * this.dpr, (ry - y) * this.dpr, (dx - x) * this.dpr, (dy - y) * this.dpr, x * this.dpr, y * this.dpr);
    fn(c);
    c.restore();
  }

  private dot(p: P3, r: number, color: string, alpha = 1): void {
    const c = this.c;
    c.globalAlpha = alpha;
    c.fillStyle = color;
    c.beginPath();
    c.arc(...this.at(p), r * this.cam.k, 0, 7);
    c.fill();
    c.globalAlpha = 1;
  }

  private shadow(p: P3, rx: number): void {
    const c = this.c;
    const [x, y] = this.at(p);
    c.fillStyle = this.look.shadow;
    c.beginPath();
    c.ellipse(x, y, rx * this.cam.k, rx * 0.5 * this.cam.k, 0, 0, 7);
    c.fill();
  }

  /* ---------------------------------------------------------------- the mat */

  private mat(width: number, height: number): void {
    const c = this.c;
    const { k } = this.cam;
    c.fillStyle = this.look.mat;
    c.fillRect(0, 0, width, height);
    // Lines of the cutting mat: every unit, and a bold one every five.
    const corner = (sx: number, sy: number) => {
      const px = (sx - this.ox) / k;
      const py = (sy - this.oy) / k;
      return { x: px / 0.866 / 2 + py, y: py - px / 0.866 / 2 };
    };
    const cs = [corner(0, 0), corner(width, 0), corner(0, height), corner(width, height)];
    const lo = (f: 'x' | 'y') => Math.floor(Math.min(...cs.map((p) => p[f])));
    const hi = (f: 'x' | 'y') => Math.ceil(Math.max(...cs.map((p) => p[f])));
    const [x0, x1, y0, y1] = [lo('x'), hi('x'), lo('y'), hi('y')];
    for (const bold of [false, true]) {
      if (!bold && k < 14) continue;
      c.beginPath();
      for (let x = x0; x <= x1; x++) {
        if ((x % 5 === 0) !== bold) continue;
        c.moveTo(...this.at({ x, y: y0, z: 0 }));
        c.lineTo(...this.at({ x, y: y1, z: 0 }));
      }
      for (let y = y0; y <= y1; y++) {
        if ((y % 5 === 0) !== bold) continue;
        c.moveTo(...this.at({ x: x0, y, z: 0 }));
        c.lineTo(...this.at({ x: x1, y, z: 0 }));
      }
      c.strokeStyle = bold ? this.look.bold : this.look.fine;
      c.lineWidth = bold ? 1.2 : 1;
      c.stroke();
    }
    // Numbers along two of the bold lines, as on a real mat.
    this.onPlane({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, (p) => {
      p.fillStyle = this.look.print;
      p.font = `500 0.42px ${MONO}`;
      for (let n = Math.ceil(x0 / 5) * 5; n <= x1; n += 5) p.fillText(String(Math.abs(n)), n + 0.12, 9.86);
      for (let n = Math.ceil(y0 / 5) * 5; n <= y1; n += 5) p.fillText(String(Math.abs(n)), -9.88, n - 0.14);
    });
  }

  private cable(l: Laptop): void {
    const c = this.c;
    const end = this.w.onDeck(l, l.W / 2, l.D, 0);
    const a = iso(end.x, end.y);
    const len = Math.hypot(a.x, a.y) || 1;
    const stop = { x: (a.x / len) * 5.2, y: (a.y / len) * 2.9 };
    const px = (p: { x: number; y: number }): [number, number] => [this.ox + p.x * this.cam.k, this.oy + p.y * this.cam.k];
    const bend = { x: (a.x + stop.x) / 2 + (a.y > 0 ? -0.8 : 0.8), y: (a.y + stop.y) / 2 + 1.7 };
    const path = () => {
      c.beginPath();
      c.moveTo(...px(a));
      c.quadraticCurveTo(...px(bend), ...px(stop));
    };
    c.globalAlpha = l.online ? 1 : 0.35;
    path();
    c.strokeStyle = this.look.shadow;
    c.lineWidth = 0.3 * this.cam.k;
    c.stroke();
    path();
    c.strokeStyle = l.online ? l.color : '#7d8b86';
    c.lineWidth = 0.15 * this.cam.k;
    c.stroke();
    if (l.online && l.energy > 0.03 && !this.w.calm) {
      // Small pulses while something is sent.
      path();
      c.setLineDash([0.01, 1.1 * this.cam.k]);
      c.lineDashOffset = -this.w.time * 5 * this.cam.k;
      c.strokeStyle = `rgba(255,255,255,${Math.min(0.9, l.energy * 1.6)})`;
      c.lineWidth = 0.2 * this.cam.k;
      c.stroke();
      c.setLineDash([]);
    }
    c.globalAlpha = 1;
  }

  /* ---------------------------------------------------------------- laptops */

  private laptop(l: Laptop): void {
    const { W, D } = l;
    const at = (u: number, v: number, z: number) => this.w.onDeck(l, u, v, z);
    const [w, d] = l.side === 'r' ? [D, W] : [W, D];
    const deck = l.lid < 0.02 ? shade(this.look.deck, -0.12) : this.look.deck;

    // Shadow on the mat.
    this.poly([at(-0.15, 0.1, 0), at(W + 0.35, 0.1, 0), at(W + 0.35, D + 0.45, 0), at(-0.15, D + 0.45, 0)], this.look.shadow);

    if (l.main) this.flag(this.w.flagAt(l));

    const a = (0.02 + l.lid * 1.83) as number; // angle of the lid, 0 is closed
    const lid = (u: number, r: number, off = 0) => at(u, r * Math.cos(a) - off * Math.sin(a), T + 0.02 + r * Math.sin(a) + off * Math.cos(a));
    const inside = Math.tan(a) > 0.82 || a > Math.PI / 2;
    const base = () => this.box(l.x, l.y, 0, w, d, T, deck);
    const top = () => (inside ? this.screen(l, lid) : this.closedLid(l, lid));

    if (inside) top();
    base();
    if (l.lid > 0.25) this.keys(l);
    if (inside) this.crowd(l);
    else {
      this.crowd(l);
      top();
    }

    const p = [at(0, 0, 0), at(W, D, 0), at(0, D, 0), at(W, 0, 0), lid(0, H), lid(W, H)].map((q) => this.at(q));
    const xs = p.map((q) => q[0]);
    const ys = p.map((q) => q[1]);
    this.hits.unshift({ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), sel: { kind: 'member', id: l.id }, label: `${l.name}'s laptop` });
  }

  /** Everybody who works here and what they do, as a list. */
  private screen(l: Laptop, lid: (u: number, r: number, off?: number) => P3): void {
    const { W } = l;
    const { k } = this.cam;
    const edge = shade(this.look.lid, -0.25);
    this.poly([lid(0, 0, -0.12), lid(W, 0, -0.12), lid(W, H, -0.12), lid(0, H, -0.12)], edge);
    this.poly([lid(0, H, -0.12), lid(W, H, -0.12), lid(W, H), lid(0, H)], shade(this.look.lid, 0.2));
    this.poly([lid(0, 0), lid(W, 0), lid(W, H), lid(0, H)], this.look.lid);
    const o = lid(0.18, H - 0.18);
    const r = lid(1.18, H - 0.18);
    const d = lid(0.18, H - 1.18);
    const v = (p: P3) => ({ x: p.x - o.x, y: p.y - o.y, z: p.z - o.z });
    this.onPlane(o, v(r), v(d), (c) => {
      const sw = W - 0.36;
      const sh = H - 0.4;
      c.beginPath();
      c.roundRect(0, 0, sw, sh, 0.12);
      c.fillStyle = this.look.screen;
      c.fill();
      c.clip();
      if (!l.online) {
        c.fillStyle = 'rgba(255,255,255,.5)';
        c.font = `600 .5px ${TEXT}`;
        c.fillText('Connection lost', 0.4, 1.9);
        return;
      }
      c.fillStyle = l.color;
      c.fillRect(0, 0, sw, 0.92);
      const crew = this.crews.get(l.id)!.filter((r) => !r.gone);
      const n = crew.length;
      if (k > 9) {
        c.fillStyle = inkOn(l.color);
        c.font = `700 .62px ${HEAD}`;
        c.fillText(cut(l.name, 12), 0.3, 0.67);
        c.font = `600 .4px ${TEXT}`;
        c.textAlign = 'right';
        c.fillText(`${l.me ? 'you  ' : ''}${crew.filter(isBusy).length}/${n}`, sw - 0.28, 0.62);
        c.textAlign = 'left';
      }
      if (!n) {
        c.fillStyle = 'rgba(255,255,255,.55)';
        c.font = `500 .4px ${TEXT}`;
        if (k > 11) c.fillText('No workers yet', 0.35, 1.7);
        return;
      }
      const cols = n > 10 ? 3 : n > 5 ? 2 : 1;
      const cw = (sw - 0.5) / cols;
      // Too small to read: a bar for each name says the same.
      const words = k > 14;
      crew.forEach((r, i) => {
        const x = 0.32 + (i % cols) * cw;
        const y = 1.32 + Math.floor(i / cols) * 0.5;
        const busy = isBusy(r);
        c.globalAlpha = busy && !this.w.calm ? 0.7 + 0.3 * Math.sin(this.w.time * 5 + i) : 1;
        c.fillStyle = r.mood === 'ask' ? '#F4C430' : busy ? '#7BE8A4' : '#5E716B';
        c.beginPath();
        c.arc(x + 0.1, y, 0.11, 0, 7);
        c.fill();
        c.globalAlpha = 1;
        c.fillStyle = busy || r.mood === 'ask' ? 'rgba(255,255,255,.92)' : 'rgba(255,255,255,.55)';
        if (!words) return c.fillRect(x + 0.34, y - 0.08, Math.min(cw - 0.6, 0.2 + r.name.length * 0.15), 0.16);
        c.font = `600 .32px ${TEXT}`;
        c.fillText(cut(r.name, cols > 1 ? Math.floor((cw - 0.4) / 0.18) : 10), x + 0.34, y + 0.11);
        if (cols > 1) return;
        c.fillStyle = 'rgba(255,255,255,.6)';
        c.font = `500 .28px ${TEXT}`;
        const what = r.mood === 'ask' ? 'asks to start' : r.mood === 'rest' ? 'rests' : busy ? (r.act?.text ?? 'starts') : 'free';
        c.fillText(cut(what, 24, !!r.act?.file), x + 2.25, y + 0.1);
      });
    });
  }

  private closedLid(l: Laptop, lid: (u: number, r: number, off?: number) => P3): void {
    const { W } = l;
    this.poly([lid(0, 0), lid(W, 0), lid(W, H), lid(0, H)], shade(this.look.lid, -0.3));
    const top = 0.14;
    this.poly([lid(0, H), lid(W, H), lid(W, H, top), lid(0, H, top)], shade(this.look.lid, -0.35));
    this.poly([lid(0, 0, top), lid(W, 0, top), lid(W, H, top), lid(0, H, top)], shade(this.look.lid, -0.12));
    const o = lid(0.4, 0.5, top);
    const r = lid(1.4, 0.5, top);
    const d = lid(0.4, 1.5, top);
    const v = (p: P3) => ({ x: p.x - o.x, y: p.y - o.y, z: p.z - o.z });
    this.onPlane(o, v(r), v(d), (c) => {
      c.fillStyle = l.color;
      c.beginPath();
      c.roundRect(0, 0, W - 0.8, 1, 0.14);
      c.fill();
      c.fillStyle = inkOn(l.color);
      c.font = `700 .64px ${HEAD}`;
      c.fillText(cut(l.name, 14), 0.3, 0.72);
      c.fillStyle = 'rgba(20,34,30,.7)';
      c.font = `600 .5px ${TEXT}`;
      c.fillText(l.away ? 'Connection lost' : 'Offline', 0.3, 1.75);
    });
  }

  /** The deck: a keyboard, and a colored place for every worker. */
  private keys(l: Laptop): void {
    const { W } = l;
    const { k } = this.cam;
    const at = (u: number, v: number) => this.w.onDeck(l, u, v, T + 0.005);
    const o = at(0, 0);
    const v = (p: P3) => ({ x: p.x - o.x, y: p.y - o.y, z: 0 });
    const many = l.crew > LINE;
    const crew = this.crews.get(l.id)!;
    this.onPlane(o, v(at(1, 0)), v(at(0, 1)), (c) => {
      c.fillStyle = this.look.key;
      c.beginPath();
      if (many) c.roundRect(0.3, 0.3, W - 0.6, 0.62, 0.12);
      else c.roundRect(1.3, 0.35, W - 2.6, 2.35, 0.12);
      c.fill();
      if (k > 9) {
        const [x, wide, rows, high, cols] = many ? [0.36, W - 0.72, 1, 0.5, 14] : [1.39, W - 2.78, 4, 0.55, 8];
        c.fillStyle = this.look.keyTop;
        c.beginPath();
        const kw = wide / cols;
        for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) c.roundRect(x + col * kw + 0.04, (many ? 0.36 : 0.44) + row * high, kw - 0.08, high - 0.09, 0.08);
        c.fill();
      }
      const floor = shade(l.color, this.look === NIGHT ? 0.35 : 0.72);
      for (let i = 0; i < l.crew; i++) {
        const s = station(i, l.crew);
        c.fillStyle = floor;
        c.beginPath();
        c.roundRect(s.u - 0.7, s.v - 0.64, 1.4, 1.3, 0.12);
        c.fill();
        const r = many && k > DETAIL.floor ? crew.find((x) => x.n === i && !x.gone) : undefined;
        if (!r) continue;
        c.fillStyle = '#16211E';
        c.font = `600 .27px ${TEXT}`;
        c.textAlign = 'center';
        c.fillText(cut(r.name, 9), s.u, s.v + 0.54);
        c.textAlign = 'left';
      }
    });
    // The bookshelf (reading) and the terminal block (commands).
    if (many || k < 7) return;
    this.shelf(l);
    this.terminal(l);
  }

  /** A small desk with a screen, for laptops with many workers. */
  private desk(l: Laptop, r: Robot): void {
    const s = station(r.n, l.crew);
    const [x, y, w, d] = this.local(l, s.u - 0.55, s.v - 0.6, 1.1, 0.36);
    this.box(x, y, T, w, d, DESK, '#A9794E');
    if (this.cam.k < DETAIL.robots) return;
    // The screen stands on the other side than the brick.
    const left = s.u + (l.side === 'r' ? 0.02 : -0.5);
    const at = (u: number, z: number) => this.w.onDeck(l, left + u, s.v - 0.44, T + DESK + z);
    const bar = (z: number, wide: number, color: string) => this.poly([at(0.05, z), at(0.05 + wide, z), at(0.05 + wide, z + 0.08), at(0.05, z + 0.08)], color);
    this.poly([at(0, 0.04), at(0.48, 0.04), at(0.48, 0.4), at(0, 0.4)], '#1B2A26');
    const busy = isBusy(r);
    bar(0.09, busy && !this.w.calm ? 0.12 + 0.24 * Math.abs(Math.sin(this.w.time * 3 + r.n)) : 0.12, busy ? '#7BE8A4' : '#4C7A66');
    if (busy) bar(0.23, 0.32, '#A8F5DC');
  }

  private local(l: Laptop, u: number, v: number, du: number, dv: number): [number, number, number, number] {
    // A box on the deck: world corner and size, whichever way the laptop looks.
    const a = this.w.onDeck(l, u, v);
    const b = this.w.onDeck(l, u + du, v + dv);
    return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y)];
  }

  private shelf(l: Laptop): void {
    const [x, y, w, d] = this.local(l, 0.18, 0.3, 0.85, 0.5);
    this.box(x, y, T, w, d, 0.95, '#A9794E');
    const face = (u: number, z: number) => this.w.onDeck(l, u, 0.805, z);
    ['#D7488E', '#F4C430', '#3D7BEA', '#F6F7F4', '#8A5FD6'].forEach((color, i) => {
      const u = 0.26 + i * 0.145;
      const h = 0.62 + (i % 3) * 0.08;
      this.poly([face(u, T + 0.12), face(u + 0.12, T + 0.12), face(u + 0.12, T + h), face(u, T + h)], color);
    });
  }

  private terminal(l: Laptop): void {
    const [x, y, w, d] = this.local(l, l.W - 1.05, 0.3, 0.87, 0.5);
    this.box(x, y, T, w, d, 0.85, '#4A5754');
    const o = this.w.onDeck(l, l.W - 0.98, 0.805, T + 0.78);
    const r = this.w.onDeck(l, l.W + 0.02, 0.805, T + 0.78);
    const busy = this.crews.get(l.id)!.some((b) => b.mood === 'run' && !b.walking);
    this.onPlane(o, { x: r.x - o.x, y: r.y - o.y, z: 0 }, { x: 0, y: 0, z: -1 }, (c) => {
      c.fillStyle = '#0F1B18';
      c.beginPath();
      c.roundRect(0, 0, 0.73, 0.62, 0.06);
      c.fill();
      c.fillStyle = busy ? '#7BE8A4' : '#4C7A66';
      c.font = `700 .34px ${MONO}`;
      c.fillText(busy && Math.floor(this.w.time * 3) % 2 ? '>' : '>_', 0.1, 0.42);
    });
  }

  private flag(p: P3): void {
    const c = this.c;
    const [x, y] = this.at(p);
    const { k } = this.cam;
    // It stands behind the lid and flies above it.
    const h = 6 * k;
    c.strokeStyle = '#EDE9DC';
    c.lineWidth = 0.12 * k;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x, y - h);
    c.stroke();
    const sway = this.w.calm ? 0 : Math.sin(this.w.time * 1.8) * 0.12 * k;
    c.fillStyle = '#F4C430';
    c.beginPath();
    c.moveTo(x, y - h);
    c.quadraticCurveTo(x - 0.7 * k, y - h - 0.12 * k + sway, x - 1.5 * k, y - h + 0.12 * k);
    c.lineTo(x - 1.5 * k, y - h + 0.98 * k);
    c.quadraticCurveTo(x - 0.7 * k, y - h + 0.72 * k + sway, x, y - h + 0.86 * k);
    c.fill();
    if (k > 15) {
      c.fillStyle = '#16211E';
      c.font = `800 ${0.44 * k}px ${HEAD}`;
      c.textAlign = 'center';
      c.fillText('MAIN', x - 0.76 * k, y - h + 0.62 * k);
      c.textAlign = 'left';
    }
  }

  /* ---------------------------------------------------------------- robots and bricks */

  private crowd(l: Laptop): void {
    if (l.lid < 0.3) return;
    const items: { d: number; draw: () => void }[] = [];
    for (const r of this.crews.get(l.id)!) {
      const p = this.w.robotAt(r);
      items.push({ d: p.x + p.y, draw: () => this.robot(r, l) });
      if (l.crew > LINE && !r.gone) items.push({ d: p.x + p.y - 0.42, draw: () => this.desk(l, r) });
    }
    // A brick on a desk comes right after the desk, one on the floor by its own place.
    for (const b of this.carried.get(l.id) ?? []) {
      const p = this.w.robotAt(this.w.robots.get(b.worker!)!);
      items.push({ d: l.crew > LINE ? p.x + p.y - 0.41 : b.at.x + b.at.y + b.size - 0.3, draw: () => this.brick(b) });
    }
    items.sort((a, b) => a.d - b.d).forEach((i) => i.draw());
  }

  private brick(b: Brick): void {
    const wob = b.bad && !this.w.calm ? Math.sin(this.w.time * 16) * 0.05 * b.size : 0;
    this.solid({ x: b.at.x + wob, y: b.at.y - wob, z: b.at.z }, b.size, brickHeight(b.size) * 1.15 * b.grow, b.bad ? '#D6412F' : b.color);
  }

  private solid(p: P3, s: number, h: number, color: string): void {
    this.box(p.x + s * 0.02, p.y + s * 0.02, p.z, s * 0.96, s * 0.96, h, color);
    const c = this.c;
    if (s * this.cam.k < 9) return;
    for (const [u, v] of [[0.27, 0.27], [0.73, 0.27], [0.27, 0.73], [0.73, 0.73]]) {
      const [x, y] = this.at({ x: p.x + u * s, y: p.y + v * s, z: p.z + h });
      const r = s * 0.17 * this.cam.k;
      c.fillStyle = shade(color, -0.2);
      c.beginPath();
      c.ellipse(x, y, r, r * 0.56, 0, 0, 7);
      c.fill();
      c.fillStyle = shade(color, 0.22);
      c.beginPath();
      c.ellipse(x, y - 0.09 * s * this.cam.k, r, r * 0.56, 0, 0, 7);
      c.fill();
    }
  }

  private floating(b: Brick): void {
    const ground = { ...b.at, z: 0 };
    this.shadow({ x: ground.x + 0.5, y: ground.y + 0.5, z: 0 }, 0.8);
    const bob = b.t >= 1 && !this.w.calm ? Math.sin(this.w.time * 2.4 + b.slot) * 0.12 : 0;
    const p = b.at;
    this.brick({ ...b, at: { x: p.x, y: p.y, z: p.z + bob } });
    if (b.place === 'gate' && b.t >= 1 && !b.slot) {
      const [x, y] = this.at({ x: p.x + 0.6, y: p.y + 0.6, z: p.z + 1.6 });
      this.tag(x, y, this.w.waiting > 1 ? `Merging, ${this.w.waiting - 1} waiting` : 'Merging', { strong: true });
    }
  }

  private plate(): void {
    const s = PLATE.size;
    const h = s / 2;
    this.poly([{ x: -h + 0.1, y: -h + 0.4, z: 0 }, { x: h + 0.4, y: -h + 0.4, z: 0 }, { x: h + 0.4, y: h + 0.4, z: 0 }, { x: -h + 0.1, y: h + 0.4, z: 0 }], this.look.shadow);
    this.box(-h, -h, 0, s, s, PLATE.h, this.look.plate);
    const c = this.c;
    c.fillStyle = shade('#ffffff', this.look === NIGHT ? -0.38 : -0.16);
    c.beginPath();
    const n = this.cam.k < 8 ? 0 : 12;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        const [x, y] = this.at({ x: -h + ((i + 0.5) * s) / n, y: -h + ((j + 0.5) * s) / n, z: 0.3 });
        const r = 0.15 * this.cam.k;
        c.moveTo(x + r, y);
        c.ellipse(x, y, r, r * 0.56, 0, 0, 7);
      }
    c.fill();

    const w = this.w;
    const placed = [...w.bricks.values()].filter((b) => b.place === 'plate' && b.t >= 1).sort((a, b) => a.slot - b.slot);
    for (const b of placed) this.solid(b.at, b.size, brickHeight(b.size), b.color);
    // Outlines of what is still to come.
    const size = brickSize(w.total);
    c.setLineDash(size * this.cam.k > 24 ? [5, 4] : [2, 2]);
    for (let i = w.merged; i < w.total; i++) {
      const p = plateSlot(i, w.total);
      const q = size * 0.94;
      const line = this.look === NIGHT ? 'rgba(8,20,17,.6)' : 'rgba(22,33,30,.42)';
      this.poly([{ x: p.x, y: p.y, z: p.z }, { x: p.x + q, y: p.y, z: p.z }, { x: p.x + q, y: p.y + q, z: p.z }, { x: p.x, y: p.y + q, z: p.z }], '', line, 1.2);
    }
    c.setLineDash([]);
    for (const b of [...w.bricks.values()].filter((b) => b.place === 'broken' && b.t >= 1).sort((a, b) => a.at.y - b.at.y)) this.brick(b);

    for (const b of w.bricks.values()) {
      if (b.place === 'robot' && b.t >= 1) continue;
      const [x, y] = this.at({ x: b.at.x + b.size / 2, y: b.at.y + b.size / 2, z: b.at.z + brickHeight(b.size) });
      const r = b.size * 0.8 * this.cam.k;
      this.hits.push({ x: x - r, y: y - r * 0.75, w: r * 2, h: r * 1.5, sel: { kind: 'task', id: b.id }, label: b.title });
    }
  }

  private robot(r: Robot, l: Laptop): void {
    const w = this.w;
    const p = w.robotAt(r);
    this.shadow(p, 0.5 * r.scale);
    const bob = w.calm ? 0 : r.walking ? Math.abs(Math.sin(w.time * 11)) * 0.09 : r.mood === 'edit' ? Math.abs(Math.sin(w.time * 9 + r.n)) * 0.03 : 0;
    const [x, y] = this.at({ ...p, z: p.z + bob });
    // Robots are a little larger than their place, to be readable.
    const size = this.cam.k * r.scale * (l.crew > LINE ? 1.12 : 1.25);
    const look = { body: l.color, light: PROVIDER_COLORS[r.provider], mood: r.mood };
    const { k } = this.cam;
    if (k < DETAIL.robots) return this.mini(x, y, size, look);
    this.figure(x, y, size, { ...look, walking: r.walking, left: r.left, seed: r.n * 1.7, temp: r.auto });
    this.hits.push({ x: x - 0.6 * k, y: y - 1.9 * k, w: 1.2 * k, h: 2 * k, sel: { kind: 'worker', id: r.id }, label: r.name });
  }

  /** A robot seen from far away: body, head, and one color that says how it is. */
  private mini(x: number, y: number, k: number, o: { body: string; light: string; mood: Robot['mood'] }): void {
    const c = this.c;
    c.fillStyle = o.body;
    c.fillRect(x - 0.36 * k, y - 0.9 * k, 0.72 * k, 0.86 * k);
    c.fillStyle = o.mood === 'ask' ? '#F4C430' : '#EEF2EF';
    c.fillRect(x - 0.43 * k, y - 1.62 * k, 0.86 * k, 0.7 * k);
    c.fillStyle = '#17241F';
    c.fillRect(x - 0.27 * k, y - 1.48 * k, 0.62 * k, 0.4 * k);
    if (o.mood !== 'off' && o.mood !== 'rest' && k > 6) {
      c.fillStyle = o.mood === 'ask' ? '#F4C430' : o.mood === 'idle' ? '#7F9A90' : '#A8F5DC';
      c.fillRect(x - 0.14 * k, y - 1.38 * k, 0.12 * k, 0.2 * k);
      c.fillRect(x + 0.12 * k, y - 1.38 * k, 0.12 * k, 0.2 * k);
    }
  }

  /** One robot, feet at x, y. */
  private figure(x: number, y: number, k: number, o: { body: string; light: string; mood: Robot['mood']; walking: boolean; left: boolean; seed: number; temp?: boolean; cap?: boolean }): void {
    const c = this.c;
    const t = this.w.calm ? 0 : this.w.time + o.seed;
    const sit = o.mood === 'rest' && !o.walking;
    c.save();
    c.translate(x, y);
    c.scale(o.left ? -k : k, k);
    if (sit) c.translate(0, 0.22);

    const dark = shade(o.body, -0.3);
    const leg = o.walking ? Math.sin(t * 11) * 0.16 : 0;
    c.fillStyle = '#33403C';
    if (sit) {
      c.beginPath();
      c.roundRect(-0.36, -0.36, 0.3, 0.17, 0.08);
      c.roundRect(0.04, -0.33, 0.34, 0.17, 0.08);
      c.fill();
    } else {
      c.beginPath();
      c.roundRect(-0.25 + leg, -0.3 - Math.max(0, leg) * 0.4, 0.19, 0.31, 0.07);
      c.roundRect(0.06 - leg, -0.3 - Math.max(0, -leg) * 0.4, 0.19, 0.31, 0.07);
      c.fill();
    }

    // Arms behind and in front.
    const arm = (ax: number, ay: number, angle: number, front: boolean) => {
      c.save();
      c.translate(ax, ay);
      c.rotate(angle);
      c.fillStyle = front ? o.body : dark;
      c.beginPath();
      c.roundRect(-0.075, -0.03, 0.15, 0.44, 0.075);
      c.fill();
      c.fillStyle = '#33403C';
      c.beginPath();
      c.arc(0, 0.42, 0.095, 0, 7);
      c.fill();
      c.restore();
    };
    const beat = Math.sin(t * 14);
    const arms: Record<string, [number, number]> = {
      edit: [-1.15 + beat * 0.35, -1.15 - beat * 0.35],
      run: [-1.25, -0.9 + Math.sin(t * 6) * 0.15],
      read: [-0.95, -0.95],
      think: [0.15, -2.35],
      say: [-0.5, -1.7 + Math.sin(t * 5) * 0.2],
      ask: [0.2, -2.75 + Math.sin(t * 7) * 0.3],
    };
    const [back, front] = o.walking ? [Math.sin(t * 11) * 0.6, -Math.sin(t * 11) * 0.6] : (arms[o.mood] ?? [0.12, -0.12]);
    arm(-0.02, -0.78, back, false);

    // Body.
    c.fillStyle = o.body;
    c.beginPath();
    c.roundRect(-0.36, -0.9, 0.72, 0.66, 0.2);
    c.fill();
    c.fillStyle = 'rgba(255,255,255,.2)';
    c.beginPath();
    c.roundRect(-0.36, -0.9, 0.72, 0.2, [0.2, 0.2, 0.05, 0.05]);
    c.fill();
    if (o.temp) {
      c.fillStyle = '#F4C430';
      c.fillRect(-0.36, -0.42, 0.72, 0.08);
    }
    c.fillStyle = 'rgba(12,24,20,.45)';
    c.beginPath();
    c.arc(0.1, -0.6, 0.135, 0, 7);
    c.fill();
    c.fillStyle = o.mood === 'off' ? '#6B7774' : o.light;
    c.beginPath();
    c.arc(0.1, -0.6, 0.095, 0, 7);
    c.fill();

    // Head.
    const nod = o.mood === 'read' && !o.walking ? 0.05 + Math.sin(t * 2) * 0.03 : sit ? 0.13 : 0;
    c.save();
    c.translate(0, -0.92);
    c.rotate(nod);
    c.strokeStyle = '#33403C';
    c.lineWidth = 0.05;
    if (!o.cap) {
      c.beginPath();
      c.moveTo(-0.05, -0.68);
      c.lineTo(-0.08, -0.9);
      c.stroke();
      c.fillStyle = o.light;
      c.beginPath();
      c.arc(-0.08, -0.94, 0.075, 0, 7);
      c.fill();
    }
    c.fillStyle = '#EEF2EF';
    c.beginPath();
    c.roundRect(-0.43, -0.7, 0.86, 0.68, 0.22);
    c.fill();
    c.fillStyle = 'rgba(20,40,34,.13)';
    c.beginPath();
    c.roundRect(-0.43, -0.22, 0.86, 0.2, [0.02, 0.02, 0.2, 0.2]);
    c.fill();
    c.fillStyle = '#17241F';
    c.beginPath();
    c.roundRect(-0.27, -0.56, 0.66, 0.38, 0.15);
    c.fill();
    if (o.cap) {
      c.fillStyle = '#F4C430';
      c.beginPath();
      c.roundRect(-0.46, -0.84, 0.92, 0.24, [0.2, 0.2, 0.04, 0.04]);
      c.fill();
      c.beginPath();
      c.roundRect(0.16, -0.66, 0.5, 0.1, 0.05);
      c.fill();
    }
    // Eyes say most of it.
    const blink = !this.w.calm && Math.sin(t * 0.9) > 0.985;
    const look = o.mood === 'read' ? Math.sin(t * 3) * 0.05 : o.mood === 'think' ? 0.04 : o.mood === 'idle' ? Math.sin(t * 0.5) * 0.05 : 0.03;
    const up = o.mood === 'think' ? -0.05 : 0;
    c.fillStyle = o.mood === 'off' ? '#4C5A56' : o.mood === 'ask' ? '#F4C430' : '#A8F5DC';
    c.strokeStyle = c.fillStyle;
    c.lineWidth = 0.055;
    for (const ex of [-0.07, 0.19]) {
      c.beginPath();
      if (sit || blink || o.mood === 'off') {
        c.moveTo(ex - 0.07 + look, -0.36);
        c.lineTo(ex + 0.07 + look, -0.36);
        c.stroke();
      } else {
        c.roundRect(ex - 0.055 + look, -0.46 + up, 0.11, 0.18, 0.055);
        c.fill();
      }
    }
    c.restore();
    arm(0.2, -0.76, front, true);

    // What it holds.
    if (!o.walking && o.mood === 'read') {
      c.fillStyle = '#F6F7F4';
      c.strokeStyle = '#8A5FD6';
      c.lineWidth = 0.05;
      c.beginPath();
      c.moveTo(0.36, -0.52);
      c.lineTo(0.62, -0.62);
      c.lineTo(0.88, -0.52);
      c.lineTo(0.88, -0.24);
      c.lineTo(0.62, -0.32);
      c.lineTo(0.36, -0.24);
      c.closePath();
      c.fill();
      c.stroke();
    }
    c.restore();

    // Signs above the head never turn around.
    c.save();
    c.translate(x, y);
    c.scale(k, k);
    if (o.mood === 'think' && !o.walking)
      for (let i = 0; i < 3; i++) {
        c.globalAlpha = 0.35 + 0.65 * Math.max(0, Math.sin(t * 4 - i * 0.9));
        c.fillStyle = '#F6F7F4';
        c.beginPath();
        c.arc(-0.24 + i * 0.24, -1.98, 0.08, 0, 7);
        c.fill();
      }
    c.globalAlpha = 1;
    if (o.mood === 'rest') {
      c.fillStyle = '#F6F7F4';
      for (let i = 0; i < 3; i++) {
        const f = (t * 0.45 + i / 3) % 1;
        c.globalAlpha = this.w.calm ? 0.9 : Math.sin(f * Math.PI);
        c.font = `700 ${0.24 + f * 0.2}px ${HEAD}`;
        c.fillText('z', 0.3 + f * 0.45, -1.35 - f * 0.8);
      }
      c.globalAlpha = 1;
    }
    if (o.mood === 'ask') {
      c.fillStyle = '#F4C430';
      c.beginPath();
      c.roundRect(-0.27, -2.45, 0.54, 0.56, 0.17);
      c.fill();
      c.beginPath();
      c.moveTo(-0.1, -1.93);
      c.lineTo(0.1, -1.93);
      c.lineTo(0, -1.77);
      c.fill();
      c.fillStyle = '#16211E';
      c.font = `800 .46px ${HEAD}`;
      c.textAlign = 'center';
      c.fillText('?', 0, -2.01);
    }
    c.restore();
  }

  private captain(): void {
    const cap = this.w.captain!;
    const p = CAPTAIN;
    // A small drawing board with the plan on it.
    this.poly([{ x: p.x - 0.4, y: p.y - 1.2, z: 0 }, { x: p.x + 1.3, y: p.y - 1.2, z: 0 }, { x: p.x + 1.3, y: p.y + 0.05, z: 0 }, { x: p.x - 0.4, y: p.y + 0.05, z: 0 }], this.look.shadow);
    this.box(p.x - 0.7, p.y - 1.5, 0, 1.7, 1.25, 0.62, '#A9794E');
    const o = { x: p.x - 0.55, y: p.y - 1.4, z: 0.63 };
    this.onPlane(o, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, (c) => {
      c.fillStyle = '#F6F7F4';
      c.fillRect(0, 0, 1.4, 1.05);
      c.fillStyle = '#3D7BEA';
      const lines = cap.busy ? 1 + (Math.floor(this.w.time * 2.4) % 5) : cap.plan || this.w.total ? 5 : 0;
      for (let i = 0; i < lines; i++) c.fillRect(0.14, 0.14 + i * 0.17, [1.1, 0.8, 1, 0.6, 0.9][i], 0.07);
    });
    const at = { x: p.x + 0.9, y: p.y + 0.3, z: 0 };
    this.shadow(at, 0.5);
    const [x, y] = this.at(at);
    this.figure(x, y, this.cam.k * 1.4, { body: cap.color, light: '#F4C430', mood: cap.busy ? 'edit' : cap.plan ? 'ask' : 'idle', walking: false, left: true, seed: 4, cap: true });
    const k = this.cam.k;
    this.hits.push({ x: x - 1.6 * k, y: y - 2.2 * k, w: 2.6 * k, h: 2.6 * k, sel: { kind: 'captain' }, label: `Captain: ${cap.name}` });
  }

  private plane(p: World['planes'][number]): void {
    const c = this.c;
    const a = this.at(this.w.planeAt(p));
    const b = this.at(this.w.planeAt({ ...p, t: Math.min(1, p.t + 0.02) }));
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    for (let i = 1; i < 6; i++) {
      const q = p.t - i * 0.035;
      if (q > 0) this.dot(this.w.planeAt({ ...p, t: q }), 0.05, '#FFFFFF', 0.5 - i * 0.08);
    }
    c.save();
    c.translate(...a);
    c.rotate(ang);
    c.scale(this.cam.k * 0.62, this.cam.k * 0.62);
    c.fillStyle = '#FFFFFF';
    c.beginPath();
    c.moveTo(0.85, 0);
    c.lineTo(-0.6, -0.5);
    c.lineTo(-0.3, 0);
    c.lineTo(-0.6, 0.45);
    c.fill();
    c.fillStyle = p.color;
    c.beginPath();
    c.moveTo(0.85, 0);
    c.lineTo(-0.3, 0);
    c.lineTo(-0.6, 0.45);
    c.fill();
    c.restore();
  }

  /* ---------------------------------------------------------------- words on top */

  /** Text that never overlaps other text. Returns false when there was no room. */
  private tag(x: number, y: number, text: string, o: { strong?: boolean; light?: string; mono?: boolean; force?: boolean } = {}): boolean {
    const c = this.c;
    c.font = o.mono ? `500 11px ${MONO}` : `600 12px ${TEXT}`;
    const w = c.measureText(text).width + (o.light ? 24 : 14);
    const r = { x: x - w / 2, y: y - 20, w, h: 20 };
    if (!o.force && this.tags.some((t) => t.x < r.x + r.w + 2 && t.x + t.w + 2 > r.x && t.y < r.y + r.h + 1 && t.y + t.h + 1 > r.y)) return false;
    this.tags.push(r);
    c.fillStyle = o.strong ? '#F4C430' : this.look.tag;
    c.beginPath();
    c.roundRect(r.x, r.y, r.w, r.h, 6);
    c.fill();
    if (o.light) {
      c.fillStyle = o.light;
      c.beginPath();
      c.arc(r.x + 10, r.y + 10, 4, 0, 7);
      c.fill();
    }
    c.fillStyle = o.strong ? '#16211E' : this.look.tagInk;
    c.textBaseline = 'middle';
    c.fillText(text, r.x + (o.light ? 18 : 7), r.y + 10.5);
    c.textBaseline = 'alphabetic';
    return true;
  }

  private marks(selection: Selection, hover: Selection): void {
    const c = this.c;
    const w = this.w;
    const { k } = this.cam;
    const same = (s: Selection, kind: string, id?: string) => !!s && s.kind === kind && (!id || ('id' in s && s.id === id));

    for (const h of this.hits) {
      const chosen = selection && same(selection, h.sel.kind, 'id' in h.sel ? h.sel.id : undefined);
      if (!chosen && !(hover && same(hover, h.sel.kind, 'id' in h.sel ? h.sel.id : undefined))) continue;
      if (h.sel.kind === 'member') {
        const l = w.laptops.get(h.sel.id)!;
        const m = 0.28;
        const at = (u: number, v: number) => w.onDeck(l, u, v, 0);
        this.poly([at(-m, -m), at(l.W + m, -m), at(l.W + m, l.D + m), at(-m, l.D + m)], '', chosen ? '#F4C430' : 'rgba(255,255,255,.6)', chosen ? 3 : 2);
      } else {
        c.strokeStyle = chosen ? '#F4C430' : 'rgba(255,255,255,.7)';
        c.lineWidth = chosen ? 3 : 2;
        c.beginPath();
        c.ellipse(h.x + h.w / 2, h.y + h.h - 0.06 * k, h.w * 0.52, h.w * 0.27, 0, 0, 7);
        c.stroke();
      }
    }

    if (w.captain) {
      const [x, y] = this.at({ x: CAPTAIN.x + 0.9, y: CAPTAIN.y + 0.3, z: 0 });
      this.tag(x, y + 26, w.captain.busy ? 'Captain is planning' : 'Captain', { strong: w.captain.busy || w.captain.plan });
    }
    if (k < DETAIL.labels)
      // From far away each laptop has one label. It is yellow when somebody there waits for a person.
      for (const l of w.laptops.values()) {
        const crew = this.crews.get(l.id)!.filter((r) => !r.gone);
        const [x, y] = this.at(l.lid > 0.5 ? w.onDeck(l, l.W / 2, -1.1, T + H) : w.onDeck(l, l.W / 2, l.D / 2, T + 0.3));
        const o = { strong: crew.some((r) => r.mood === 'ask'), light: l.color };
        const name = cut(l.name, 12);
        const full = l.online ? `${name} ${crew.filter(isBusy).length}/${crew.length}` : `${name} ${l.away ? 'lost' : 'offline'}`;
        if (!this.tag(x, y + 10, full, o) && !this.tag(x, y + 10, name, o)) this.tag(x, y + 10, cut(l.name, 4), o);
      }

    // Names below, what they do above. The chosen one goes first so it always gets its place.
    const list = [...w.robots.values()].filter((r) => !r.gone && r.scale > 0.6 && (w.laptops.get(r.member)?.lid ?? 0) > 0.6);
    const picked = (r: Robot) => same(selection, 'worker', r.id) || same(hover, 'worker', r.id);
    list.sort((a, b) => Number(picked(b)) - Number(picked(a)));
    for (const r of list) {
      const few = w.laptops.get(r.member)!.crew <= LINE;
      // A full laptop has names on its floor and what they do on its screen.
      if (!picked(r) && (!few || k < DETAIL.floor)) continue;
      const [x, y] = this.at(w.robotAt(r));
      const quiet = r.mood === 'idle' || r.mood === 'off';
      if (!quiet || picked(r) || k > DETAIL.words) this.tag(x, y + 23, r.name, { light: PROVIDER_COLORS[r.provider], force: picked(r) });
      if (r.mood === 'rest' && r.restUntil) this.tag(x, y - 2.7 * k, `Resting until ${new Date(r.restUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
      else if (r.act?.text && isBusy(r) && (picked(r) || k > DETAIL.words)) this.tag(x, y - (r.mood === 'think' ? 2.65 : 2.45) * k, cut(r.act.text, 29, !!r.act.file), { mono: r.mood === 'edit' || r.mood === 'run' || r.mood === 'read', force: picked(r) });
    }
  }
}
