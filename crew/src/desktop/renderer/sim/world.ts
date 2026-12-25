// The table as data: laptops, robots, bricks, planes. `update` turns team state into places to
// be, `step` moves things there. Nothing here draws, and nothing here changes the team.
import type { Activity, ActivityKind, Message, ProviderId, Task, WorkerSpec } from '../../../core/protocol.js';
import { PROVIDER_NAMES } from '../../../core/providers.js';
import type { TeamView } from '../../api.js';
import { COS, deckFor, LINE, outline, seatAll, station, T, type Crew, type Seating, type Side } from './layout.js';

export interface P3 {
  x: number;
  y: number;
  z: number;
}

/** Table units to picture units. x runs right and down, y left and down, z up. */
export const iso = (x: number, y: number, z = 0) => ({ x: (x - y) * COS, y: (x + y) * 0.5 - z });
const fromIso = (sx: number, sy: number) => ({ x: sx / COS / 2 + sy, y: sy - sx / COS / 2 });

export const PLATE = { size: 6.6, area: 5.7, h: 0.3 };
/** Height of the small desks on a laptop with many workers. */
export const DESK = 0.42;
export const CAPTAIN: P3 = { x: -2.6, y: 5.4, z: 0 };

/** Fifteen people, fifteen colors: different in hue or in lightness, and never the green of the mat. */
export const MEMBER_COLORS = ['#3D7BEA', '#F0852B', '#D7488E', '#8A5FD6', '#19A7C2', '#C9B52C', '#B5533C', '#8996A3', '#24387F', '#F3A6C4', '#7A5230', '#A5D3F5', '#E8DCC2', '#7B2C5E', '#3A4450'];

/** Same color for a person everywhere in the window, by who came first. */
export const memberColors = (members: { id: string; joinedAt: number }[]) => new Map([...members].sort((a, b) => a.joinedAt - b.joinedAt).map((m, i) => [m.id, MEMBER_COLORS[i % MEMBER_COLORS.length]]));

export interface Laptop {
  id: string;
  name: string;
  color: string;
  /** Hinge corner on the table. It follows from the middle and the size. */
  x: number;
  y: number;
  /** Middle of the deck, now and where it goes. */
  mx: number;
  my: number;
  tx: number;
  ty: number;
  /** Size of the deck, now and where it goes: W along the hinge, D to the front edge. */
  W: number;
  D: number;
  tW: number;
  tD: number;
  /** How many workers it has. */
  crew: number;
  /** Which way the screen looks: 'r' to the lower right, 'l' to the lower left. */
  side: Side;
  /** 0 closed, 1 open. */
  lid: number;
  lidTo: number;
  online: boolean;
  away: boolean;
  main: boolean;
  me: boolean;
  /** Rises with output, fades by itself. Drives the light in the cable. */
  energy: number;
}

export type Mood = 'idle' | 'edit' | 'read' | 'run' | 'think' | 'say' | 'ask' | 'rest' | 'off';

export interface Robot {
  id: string;
  member: string;
  name: string;
  provider: ProviderId;
  model?: string;
  role?: string;
  auto: boolean;
  /** Place on its laptop: u along the hinge, v towards the front. */
  u: number;
  v: number;
  tu: number;
  tv: number;
  n: number;
  mood: Mood;
  taskId?: string;
  act?: Activity;
  /** Grows from 0 when hired, shrinks to 0 when dismissed. */
  scale: number;
  gone: boolean;
  walking: boolean;
  left: boolean;
  restUntil?: number;
}

export type BrickPlace = 'pool' | 'robot' | 'gate' | 'plate' | 'broken' | 'gone';

export interface Brick {
  id: string;
  title: string;
  color: string;
  place: BrickPlace;
  slot: number;
  at: P3;
  from: P3;
  t: number;
  dur: number;
  arc: number;
  /** Edge length now. It depends on the place. */
  size: number;
  /** 0.35 when started, near 1 after a lot of work. */
  grow: number;
  steps: number;
  bad: boolean;
  worker?: string;
  repair: boolean;
}

export interface Plane {
  from: P3;
  to: P3;
  t: number;
  dur: number;
  color: string;
}

export interface Spark {
  at: P3;
  v: P3;
  life: number;
  color: string;
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const MOOD: Record<ActivityKind, Mood> = { start: 'think', think: 'think', read: 'read', search: 'read', edit: 'edit', run: 'run', tool: 'run', message: 'say', say: 'think', end: 'idle' };
const DOING: Record<Mood, string> = { idle: 'is free', edit: 'is editing', read: 'is reading', run: 'is running a command', think: 'is thinking', say: 'is writing a message', ask: 'waits for a person', rest: 'is resting after a usage limit', off: 'is offline' };
/** Does it work on a task right now? */
export const isBusy = (r: Robot) => !!r.taskId && r.mood !== 'ask' && r.mood !== 'off';

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/* ------------------------------------------------------------------ the plate */

/** Bricks per side: more tasks, smaller bricks, so the wall never hides the laptops behind it. */
export const plateGrid = (total: number) => Math.max(3, Math.min(12, Math.ceil(Math.sqrt(total / 3))));
export const brickSize = (total: number) => PLATE.area / plateGrid(total);
export const brickHeight = (size: number) => size * 0.45;

const orders = new Map<number, [number, number][]>();
/** Bricks are laid from the back to the front, then the next layer. */
export function plateSlot(i: number, total = 0): P3 {
  const g = plateGrid(total);
  let order = orders.get(g);
  if (!order) {
    order = Array.from({ length: g * g }, (_, k): [number, number] => [k % g, Math.floor(k / g)]).sort((a, b) => a[0] + a[1] - b[0] - b[1] || a[1] - b[1]);
    orders.set(g, order);
  }
  const [col, row] = order[i % (g * g)];
  const s = PLATE.area / g;
  return { x: -PLATE.area / 2 + col * s, y: -PLATE.area / 2 + row * s, z: PLATE.h + Math.floor(i / (g * g)) * brickHeight(s) };
}

/* ------------------------------------------------------------------ the world */

export class World {
  laptops = new Map<string, Laptop>();
  robots = new Map<string, Robot>();
  bricks = new Map<string, Brick>();
  planes: Plane[] = [];
  sparks: Spark[] = [];
  captain: { name: string; busy: boolean; plan: boolean; done: boolean; color: string } | null = null;
  /** Brick outlines on the plate that wait for work. */
  total = 0;
  merged = 0;
  /** Finished work that waits for its turn to be merged. */
  waiting = 0;
  time = 0;
  /** People who asked for less motion get jumps instead of flights. */
  calm = false;
  private view?: TeamView;
  private broken = 0;
  private area = { w: 1200, h: 760 };
  private seating: Seating = seatAll([], 1200, 760);
  private seatKey = '';

  clear(): void {
    this.laptops.clear();
    this.robots.clear();
    this.bricks.clear();
    this.planes = [];
    this.sparks = [];
    this.captain = null;
    this.total = this.merged = this.waiting = this.broken = 0;
    this.view = undefined;
    this.seating = seatAll([], this.area.w, this.area.h);
    this.seatKey = '';
  }

  /* ---------------------------------------------------------------- places */

  /** The free part of the window in pixels. Laptops sit so that all of them show as large as possible in it. */
  setArea(w: number, h: number, now = false): void {
    // Small changes do not make people change seats.
    if (!now && Math.abs(Math.log(w / h / (this.area.w / this.area.h))) < 0.08) return;
    this.area = { w, h };
    this.sit();
    if (now) for (const l of this.laptops.values()) this.settle(l);
  }

  private sit(): void {
    const list = [...this.laptops.values()];
    const crews: Crew[] = list.map((l) => ({ size: l.crew, flag: l.main }));
    const key = `${JSON.stringify(crews)}${this.area.w}x${this.area.h}`;
    if (key === this.seatKey) return;
    this.seatKey = key;
    this.seating = seatAll(crews, this.area.w, this.area.h);
    list.forEach((l, i) => {
      const seat = this.seating.seats[i];
      const mid = fromIso(seat.x, seat.y);
      const deck = deckFor(l.crew);
      Object.assign(l, { side: seat.side, tx: mid.x, ty: mid.y, tW: deck.W, tD: deck.D });
    });
  }

  private corner(l: Laptop): void {
    l.x = l.mx - (l.side === 'r' ? l.D : l.W) / 2;
    l.y = l.my - (l.side === 'r' ? l.W : l.D) / 2;
  }

  private settle(l: Laptop): void {
    [l.mx, l.my, l.W, l.D] = [l.tx, l.ty, l.tW, l.tD];
    this.corner(l);
  }

  /** A point on a laptop's deck. */
  onDeck(l: Laptop, u: number, v: number, z = T): P3 {
    return l.side === 'r' ? { x: l.x + v, y: l.y + l.W - u, z } : { x: l.x + u, y: l.y + v, z };
  }

  /** The flag of the main laptop stands behind its lid, at the left corner. */
  flagAt = (l: Laptop): P3 => (l.side === 'r' ? { x: l.x - 1.3, y: l.y + l.W - 0.6, z: 0 } : { x: l.x + 0.6, y: l.y - 1.3, z: 0 });

  robotAt(r: Robot): P3 {
    const l = this.laptops.get(r.member);
    return l ? this.onDeck(l, r.u, r.v) : { x: 0, y: 0, z: 0 };
  }

  private brokenStep = () => Math.min(1.1, 6.6 / Math.max(1, this.broken));

  private sizeOf(b: Brick): number {
    if (b.place === 'plate') return brickSize(this.total);
    if (b.place === 'gate') return 1.3;
    if (b.place === 'broken') return this.brokenStep() - 0.1;
    if (b.place === 'robot') return (this.laptops.get(this.robots.get(b.worker ?? '')?.member ?? '')?.crew ?? 0) > LINE ? 0.46 : 0.95;
    return 0.95;
  }

  private brickHome(b: Brick): P3 {
    if (b.place === 'plate') return plateSlot(b.slot, this.total);
    if (b.place === 'gate') {
      // One is merged at a time; the others wait behind it.
      const q = Math.min(b.slot, 5);
      const layers = Math.ceil(this.merged / plateGrid(this.total) ** 2);
      return { x: q * 1.15, y: -q * 1.15, z: Math.max(4.6, PLATE.h + 1.6 + layers * brickHeight(brickSize(this.total))) };
    }
    if (b.place === 'broken') return { x: PLATE.size / 2 + 0.3, y: -PLATE.size / 2 + b.slot * this.brokenStep(), z: 0 };
    if (b.place === 'robot') {
      const r = this.robots.get(b.worker ?? '');
      const l = r && this.laptops.get(r.member);
      if (r && l) {
        // On the small desk when there are many workers, on the side the robot does not hide. Else on the floor behind it.
        const [u, v, z] = l.crew > LINE ? [r.u + (l.side === 'r' ? -0.3 : 0.3), r.v - 0.42, T + DESK] : [Math.min(l.W - 0.6, r.u + 0.75), Math.max(0.65, r.v - 0.7), T];
        const p = this.onDeck(l, u, v, z);
        return { x: p.x - b.size / 2, y: p.y - b.size / 2, z };
      }
    }
    return { x: -2 + (b.slot % 4) * 1.3, y: -2 - Math.floor(b.slot / 4) * 1.3, z: 5 };
  }

  private send(b: Brick, place: BrickPlace, slot = b.slot): void {
    if (b.place === place) return void (b.slot = slot);
    b.from = { ...b.at };
    b.place = place;
    b.slot = slot;
    b.t = 0;
    const to = this.brickHome(b);
    const far = Math.hypot(to.x - b.from.x, to.y - b.from.y);
    b.dur = this.calm ? 0.01 : Math.min(1.6, 0.5 + far * 0.05);
    b.arc = place === 'plate' ? 1.6 : 2 + far * 0.12;
  }

  /* ---------------------------------------------------------------- from team state */

  update(view: TeamView): void {
    const first = !this.view;
    this.view = view;
    const s = view.state;
    const colorOf = memberColors(s.members);
    const order = [...s.members].sort((a, b) => a.joinedAt - b.joinedAt);

    const before = this.laptops;
    // The order of the map is the order of the seats.
    this.laptops = new Map();
    const fresh: Laptop[] = [];
    for (const m of order) {
      const away = !m.online && !!m.awaySince;
      let l = before.get(m.id);
      if (!l) {
        l = { id: m.id, name: m.name, color: '', x: 0, y: 0, mx: 0, my: 0, tx: 0, ty: 0, W: 0, D: 0, tW: 0, tD: 0, crew: 0, side: 'r', lid: first ? 1 : 0, lidTo: 1, online: true, away: false, main: false, me: false, energy: 0 };
        fresh.push(l);
      }
      Object.assign(l, { name: m.name, color: colorOf.get(m.id)!, crew: m.workers.length, online: m.online, away, main: s.hub === m.id, me: view.me === m.id, lidTo: m.online ? 1 : away ? 0.3 : 0 });
      this.laptops.set(m.id, l);
    }
    this.sit();
    for (const l of fresh) this.settle(l);

    const alive = new Set<string>();
    for (const m of order) m.workers.forEach((w, n) => this.placeRobot(m.id, m.online, w, n, alive, s.tasks, s.rests, first));
    for (const r of this.robots.values()) if (!alive.has(r.id)) r.gone = true;

    this.captain = s.captain
      ? { name: `${s.members.find((m) => m.id === s.captain!.member)?.name ?? '?'}'s ${PROVIDER_NAMES[s.captain.provider]}`, busy: !!s.captainBusy || s.phase === 'planning', plan: s.phase === 'review', done: s.phase === 'finished', color: colorOf.get(s.captain.member) ?? '#888888' }
      : null;
    this.placeBricks(s.tasks, colorOf, first);
  }

  private placeRobot(member: string, online: boolean, w: WorkerSpec, n: number, alive: Set<string>, tasks: Task[], rests: TeamView['state']['rests'], first: boolean): void {
    alive.add(w.id);
    const home = station(n, this.laptops.get(member)!.crew);
    let r = this.robots.get(w.id);
    if (!r) {
      r = { id: w.id, member, name: w.name, provider: w.provider, auto: !!w.auto, u: home.u, v: home.v, tu: home.u, tv: home.v, n, mood: 'idle', scale: first ? 1 : 0, gone: false, walking: false, left: false };
      this.robots.set(w.id, r);
    }
    const task = tasks.find((t) => t.worker === w.id && (t.state === 'running' || t.state === 'offered'));
    const rest = rests.find((x) => x.member === member && x.provider === w.provider && x.until > Date.now());
    Object.assign(r, { name: w.name, provider: w.provider, model: w.model, role: w.role, auto: !!w.auto, gone: false, n, taskId: task?.id, restUntil: rest?.until });
    if (!online) r.mood = 'off';
    else if (task?.state === 'offered') r.mood = 'ask';
    else if (task) {
      if (r.mood === 'idle' || r.mood === 'ask' || r.mood === 'rest' || r.mood === 'off') r.mood = 'think';
    } else {
      r.mood = rest ? 'rest' : 'idle';
      r.act = undefined;
    }
    this.walk(r);
  }

  /** Where a robot stands depends on what it does, and never on top of another one. */
  private walk(r: Robot): void {
    const l = this.laptops.get(r.member);
    if (!l) return;
    const home = station(r.n, l.crew);
    const places: [number, number][] = [];
    // With few workers there is room to walk: to the keyboard, the bookshelf and the terminal.
    if (l.crew <= LINE && !['idle', 'rest', 'ask', 'off'].includes(r.mood)) {
      if (r.mood === 'read') places.push([1.15, 1.6]);
      if (r.mood === 'run') places.push([l.tW - 1.1, 1.6]);
      places.push([home.u, 2.05]);
    }
    const others = [...this.robots.values()].filter((x) => x !== r && x.member === r.member && !x.gone);
    const spot = places.find(([u, v]) => others.every((x) => Math.hypot(x.tu - u, x.tv - v) >= 1.2));
    [r.tu, r.tv] = spot ?? [home.u, home.v];
  }

  private placeBricks(tasks: Task[], colorOf: Map<string, string>, first: boolean): void {
    // A divided task shows as its parts; its own brick would be built twice.
    const divided = new Set(tasks.map((t) => t.parent));
    const shown = tasks.filter((t) => t.state !== 'cancelled' && !divided.has(t.id));
    const index = (state: Task['state']) => new Map(shown.filter((t) => t.state === state).sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0)).map((t, i) => [t.id, i]));
    const slots = { plate: index('merged'), broken: index('failed'), gate: index('done') };
    [this.total, this.merged, this.broken, this.waiting] = [shown.length, slots.plate.size, slots.broken.size, slots.gate.size];
    const keep = new Set<string>();
    let pool = 0;
    for (const t of shown) {
      const place = t.state === 'merged' ? 'plate' : t.state === 'failed' ? 'broken' : t.state === 'done' ? 'gate' : t.worker && (t.state === 'running' || t.state === 'offered') ? 'robot' : 'pool';
      let b = this.bricks.get(t.id);
      // Work that nobody has touched yet is only an outline on the plate.
      if (!b && place === 'pool') continue;
      keep.add(t.id);
      const color = colorOf.get(t.assignee ?? '') ?? b?.color ?? '#B9C2BE';
      if (!b) {
        b = { id: t.id, title: t.title, color, place: 'pool', slot: 0, at: { x: 0, y: 0, z: 5 }, from: { x: 0, y: 0, z: 5 }, t: 1, dur: 0.6, arc: 2, size: 0.95, grow: 0.35, steps: 0, bad: false, repair: false };
        this.bricks.set(t.id, b);
        if (this.captain && !first) b.at = { ...CAPTAIN, z: 1.6 };
      }
      const moved = b.worker !== t.worker && place === 'robot';
      Object.assign(b, { title: t.title, color, worker: t.worker, repair: !!t.repair, bad: t.state === 'failed' || !!t.repair });
      if (moved && b.place === 'robot') b.place = 'pool';
      const landed = place === 'plate' && b.place !== 'plate';
      this.send(b, place, place === 'pool' ? pool++ : place === 'robot' ? 0 : slots[place].get(t.id)!);
      if (landed || place === 'gate') b.grow = 1;
      if (first) {
        b.t = 1;
        b.size = this.sizeOf(b);
        b.at = this.brickHome(b);
        if (place !== 'robot') b.grow = 1;
      }
    }
    for (const [id, b] of this.bricks) if (!keep.has(id)) (b.place === 'pool' || first) ? this.bricks.delete(id) : this.send(b, 'gone');
  }

  /* ---------------------------------------------------------------- live */

  activity(member: string, worker: string, taskId: string | undefined, a: Activity): void {
    const l = this.laptops.get(member);
    if (l) l.energy = Math.min(1, l.energy + 0.35);
    const r = this.robots.get(worker);
    if (!r || r.mood === 'off') return;
    r.act = a;
    if (a.kind === 'end') return;
    r.mood = MOOD[a.kind];
    this.walk(r);
    const b = this.bricks.get(taskId ?? '');
    if (b && b.place === 'robot') {
      b.steps += a.kind === 'edit' ? 2 : 1;
      b.grow = 0.35 + 0.6 * (1 - Math.exp(-b.steps / 14));
    }
  }

  private partyAt(name: string, member?: string, worker?: string): P3 | null {
    const lift = (p: P3) => ({ ...p, z: p.z + 1.6 });
    if (name.toLowerCase() === 'captain') return lift(CAPTAIN);
    const r = this.robots.get(worker ?? '') ?? [...this.robots.values()].find((x) => x.name === name);
    if (r) return lift(this.robotAt(r));
    const l = this.laptops.get(member ?? '') ?? [...this.laptops.values()].find((x) => x.name === name);
    return l ? lift(this.onDeck(l, l.W / 2, 1)) : null;
  }

  message(m: Message, to?: { member: string; worker?: string }): void {
    if (this.calm) return;
    const from = m.from.role === 'captain' ? this.partyAt('captain') : this.partyAt(m.from.name, m.from.member, m.from.worker);
    if (!from) return;
    const color = this.laptops.get(m.from.member ?? '')?.color ?? '#F4C430';
    const targets =
      m.to === 'all'
        ? [...this.laptops.values()].filter((l) => l.online && l.id !== m.from.member).map((l) => this.partyAt('', l.id))
        : [this.partyAt(m.to, to?.member, to?.worker)];
    for (const t of targets) {
      if (!t) continue;
      const far = Math.hypot(t.x - from.x, t.y - from.y);
      this.planes.push({ from, to: t, t: 0, dur: 0.9 + far * 0.05, color });
    }
    if (this.planes.length > 40) this.planes.splice(0, this.planes.length - 40);
  }

  /* ---------------------------------------------------------------- time */

  step(dt: number): void {
    this.time += dt;
    const near = (a: number, b: number, k: number) => (this.calm || Math.abs(a - b) < 0.002 ? b : mix(a, b, 1 - Math.exp(-dt * k)));
    for (const l of this.laptops.values()) {
      l.mx = near(l.mx, l.tx, 4);
      l.my = near(l.my, l.ty, 4);
      l.W = near(l.W, l.tW, 4);
      l.D = near(l.D, l.tD, 4);
      this.corner(l);
      l.lid = near(l.lid, l.lidTo, 5);
      l.energy = Math.max(0, l.energy - dt * 0.28);
    }
    for (const r of this.robots.values()) {
      const du = r.tu - r.u;
      const dv = r.tv - r.v;
      const far = Math.hypot(du, dv);
      r.walking = far > 0.04 && !this.calm;
      if (r.walking) {
        const go = Math.min(far, dt * 3.4);
        r.u += (du / far) * go;
        r.v += (dv / far) * go;
        // Which way it looks on the picture.
        const right = this.laptops.get(r.member)?.side === 'r' ? du + dv : du - dv;
        if (Math.abs(right) > 0.05) r.left = right < 0;
      } else [r.u, r.v] = [r.tu, r.tv];
      r.scale = near(r.scale, r.gone ? 0 : 1, 7);
      if (r.gone && r.scale < 0.03) this.robots.delete(r.id);
    }
    for (const b of this.bricks.values()) {
      b.size = near(b.size, this.sizeOf(b), 6);
      const to = this.brickHome(b);
      if (b.t < 1) {
        b.t = Math.min(1, b.t + dt / b.dur);
        const e = ease(b.t);
        b.at = { x: mix(b.from.x, to.x, e), y: mix(b.from.y, to.y, e), z: mix(b.from.z, to.z, e) + Math.sin(e * Math.PI) * b.arc };
        if (b.t === 1 && b.place === 'plate') this.burst({ x: to.x + b.size / 2, y: to.y + b.size / 2, z: to.z + b.size / 2 }, b.color);
        if (b.t === 1 && b.place === 'gone') this.bricks.delete(b.id);
      } else if (b.place === 'robot') b.at = to;
      // The others move over when bricks get smaller or one before them is gone.
      else b.at = { x: near(b.at.x, to.x, 6), y: near(b.at.y, to.y, 6), z: near(b.at.z, to.z, 6) };
    }
    for (const p of this.planes) p.t += dt / p.dur;
    this.planes = this.planes.filter((p) => p.t < 1);
    for (const s of this.sparks) {
      s.life -= dt;
      s.v.z -= dt * 9;
      s.at = { x: s.at.x + s.v.x * dt, y: s.at.y + s.v.y * dt, z: Math.max(0, s.at.z + s.v.z * dt) };
    }
    this.sparks = this.sparks.filter((s) => s.life > 0);
  }

  private burst(at: P3, color: string): void {
    if (this.calm) return;
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      this.sparks.push({ at: { ...at }, v: { x: Math.cos(a) * 2.4, y: Math.sin(a) * 2.4, z: 3 + (i % 3) }, life: 0.7 + (i % 4) * 0.1, color: i % 3 ? color : '#F4C430' });
    }
    if (this.sparks.length > 160) this.sparks.splice(0, this.sparks.length - 160);
  }

  planeAt(p: Plane): P3 {
    const e = ease(Math.min(1, p.t));
    const far = Math.hypot(p.to.x - p.from.x, p.to.y - p.from.y);
    return { x: mix(p.from.x, p.to.x, e), y: mix(p.from.y, p.to.y, e), z: mix(p.from.z, p.to.z, e) + Math.sin(e * Math.PI) * (1.5 + far * 0.16) };
  }

  /** Picture box that must stay visible: everything, or one laptop. */
  bounds(id?: string): Box {
    const l = this.laptops.get(id ?? '');
    if (!l) return this.seating;
    const mid = iso(l.tx, l.ty);
    const o = outline({ size: l.crew, flag: l.main }, l.side);
    return { x0: mid.x + o.x0, y0: mid.y + o.y0, x1: mid.x + o.x1, y1: mid.y + o.y1 };
  }

  crewOf = (id: string): Robot[] => [...this.robots.values()].filter((r) => r.member === id && !r.gone).sort((a, b) => a.n - b.n);

  /** The table in words, for people who do not see it. */
  describe(): string {
    if (!this.laptops.size) return 'An empty table.';
    const parts = [...this.laptops.values()].map((l) => {
      const robots = this.crewOf(l.id);
      const some = (mood: Mood, text: string) => {
        const n = robots.filter((r) => r.mood === mood).length;
        return n ? `, ${n} ${text}` : '';
      };
      // A long list of names helps nobody, so a big crew is told in numbers.
      const text =
        robots.length > 6
          ? `${robots.length} workers, ${robots.filter(isBusy).length} busy${some('ask', 'waiting for a person')}${some('rest', 'resting after a usage limit')}`
          : robots.map((r) => `${r.name} ${DOING[r.mood]}${r.taskId ? ` (${r.taskId})` : ''}`).join(', ');
      return `${l.name}'s laptop${l.main ? ', main' : ''}${l.online ? '' : l.away ? ', connection lost' : ', offline'}: ${text || 'no workers'}.`;
    });
    return `${parts.join(' ')} ${this.total ? `${this.merged} of ${this.total} tasks are merged.` : 'No tasks yet.'}`;
  }
}
