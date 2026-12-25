// The table must show what the team really does, so its logic is tested without a picture.
import { describe, expect, it } from 'vitest';
import type { Task, TeamState } from '../src/core/protocol.js';
import type { TeamView } from '../src/desktop/api.js';
import { deckFor, scaleFor, seatAll, station, touching } from '../src/desktop/renderer/sim/layout.js';
import { brickHeight, brickSize, iso, memberColors, MEMBER_COLORS, PLATE, plateSlot, World } from '../src/desktop/renderer/sim/world.js';
import { memberInfo, MOCK } from './helpers.js';

const worker = (id: string, name = id) => ({ id, name, provider: 'mock' as const });
const member = (id: string, joinedAt: number, more = {}) => memberInfo(id, id, MOCK, { joinedAt, workers: [worker(`${id}-1`), worker(`${id}-2`)], ...more });
const crew = (id: string, n: number) => Array.from({ length: n }, (_, i) => worker(`${id}-${i + 1}`));
const task = (id: string, more: Partial<Task> = {}): Task => ({ id, title: id, prompt: '', owns: [`${id}.js`], dependsOn: [], state: 'ready', attempts: 0, ...more }) as Task;

function view(state: Partial<TeamState> = {}): TeamView {
  return { me: 'Asha', state: { hub: 'Asha', phase: 'running', members: [member('Asha', 1), member('Ben', 2)], tasks: [], rests: [], captain: { member: 'Asha', provider: 'mock' }, ...state } } as unknown as TeamView;
}
const run = (w: World, seconds: number) => {
  for (let t = 0; t < seconds; t += 0.05) w.step(0.05);
};

/** The shapes a window can have: laptop, small laptop, wide screen, tablet, phone. */
const AREAS = [[1068, 700], [700, 560], [1900, 900], [740, 900], [366, 560]];

describe('seats', () => {
  it('never lets two laptops touch, for 1 to 15 people with 0 to 15 workers in every window', () => {
    for (let n = 1; n <= 15; n++)
      for (const size of [0, 1, 4, 5, 8, 12, 15])
        for (const [w, h] of AREAS) {
          const crews = Array.from({ length: n }, (_, i) => ({ size, flag: i === 0 }));
          const s = seatAll(crews, w, h);
          expect(s.seats).toHaveLength(n);
          expect(touching(crews, s), `${n} people with ${size} workers in ${w}x${h}`).toEqual([]);
        }
  });

  it('never lets them touch when crews are different, or the flag is somewhere else', () => {
    for (let round = 0; round < 60; round++) {
      const n = 2 + (round % 14);
      const crews = Array.from({ length: n }, (_, i) => ({ size: (round * 7 + i * 5) % 16, flag: i === round % n }));
      const [w, h] = AREAS[round % AREAS.length];
      expect(touching(crews, seatAll(crews, w, h)), JSON.stringify(crews)).toEqual([]);
    }
  });

  it('uses the shape of the window: wide next to each other, tall above each other', () => {
    const crews = Array.from({ length: 8 }, () => ({ size: 4 }));
    const wide = seatAll(crews, 1900, 900);
    const tall = seatAll(crews, 366, 700);
    expect((wide.x1 - wide.x0) / (wide.y1 - wide.y0)).toBeGreaterThan(1.3);
    expect((tall.x1 - tall.x0) / (tall.y1 - tall.y0)).toBeLessThan(0.9);
    // Each is shown larger in its own window than the other one would be.
    expect(scaleFor(tall, 366, 700)).toBeGreaterThan(scaleFor(wide, 366, 700) * 1.2);
  });

  it('gives every worker its own place on the deck', () => {
    for (let n = 1; n <= 15; n++) {
      const deck = deckFor(n);
      const all = Array.from({ length: n }, (_, i) => station(i, n));
      all.forEach((a, i) => {
        expect(a.u > 0.6 && a.u < deck.W - 0.6 && a.v > 0.6 && a.v < deck.D - 0.6, `${i} of ${n}`).toBe(true);
        for (const b of all.slice(0, i)) expect(Math.hypot(a.u - b.u, a.v - b.v), `${n} workers`).toBeGreaterThan(1.4);
      });
    }
  });

  it('is fast enough to do while people join', () => {
    const crews = Array.from({ length: 15 }, (_, i) => ({ size: 15, flag: !i }));
    seatAll(crews, 1068, 700);
    const from = performance.now();
    for (let i = 0; i < 10; i++) seatAll(crews, 1068 + i, 700);
    expect((performance.now() - from) / 10).toBeLessThan(60);
  });
});

describe('places', () => {
  it('gives every brick its own place, layer after layer', () => {
    const all = Array.from({ length: 27 }, (_, i) => plateSlot(i));
    expect(new Set(all.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}`)).size).toBe(27);
    expect(all[9].z).toBeGreaterThan(all[8].z);
  });

  it('makes bricks smaller when there are many, so the wall stays low', () => {
    for (const total of [9, 27, 40, 120, 300]) {
      const last = plateSlot(total - 1, total);
      expect(last.z + brickHeight(brickSize(total)), `${total} tasks`).toBeLessThan(3.2);
      expect(Math.max(...Array.from({ length: total }, (_, i) => plateSlot(i, total).x + brickSize(total)))).toBeLessThanOrEqual(PLATE.size / 2);
    }
  });

  it('keeps every laptop inside the picture', () => {
    for (let n = 1; n <= 15; n++) {
      const w = new World();
      w.update(view({ members: Array.from({ length: n }, (_, i) => member(`m${i}`, i, { workers: crew(`m${i}`, (i * 4) % 16) })), hub: 'm0' }));
      const b = w.bounds();
      for (const l of w.laptops.values()) {
        for (const [u, v] of [[0, 0], [l.W, 0], [0, l.D], [l.W, l.D]]) {
          const at = w.onDeck(l, u, v);
          const p = iso(at.x, at.y, at.z);
          expect(p.x > b.x0 && p.x < b.x1 && p.y > b.y0 && p.y < b.y1).toBe(true);
        }
        const own = w.bounds(l.id);
        expect(own.x0 >= b.x0 - 0.01 && own.x1 <= b.x1 + 0.01 && own.y0 >= b.y0 - 0.01 && own.y1 <= b.y1 + 0.01).toBe(true);
      }
    }
  });

  it('has a color of its own for 15 people, by who came first, whatever the order of the list', () => {
    expect(new Set(MEMBER_COLORS).size).toBe(15);
    const a = memberColors([{ id: 'x', joinedAt: 2 }, { id: 'y', joinedAt: 1 }]);
    expect([a.get('y'), a.get('x')]).toEqual([MEMBER_COLORS[0], MEMBER_COLORS[1]]);
  });

  it('never lets two workers stand on each other, whatever they do', () => {
    const kinds = ['edit', 'read', 'run', 'think', 'message'] as const;
    for (const n of [2, 3, 4, 5, 9, 15]) {
      const w = new World();
      const workers = crew('Asha', n);
      w.update(view({ members: [member('Asha', 1, { workers })], tasks: workers.map((x, i) => task(`t${i}`, { state: 'running', worker: x.id, assignee: 'Asha' })) }));
      for (let round = 0; round < 40; round++) {
        workers.forEach((x, i) => w.activity('Asha', x.id, `t${i}`, { kind: kinds[(round * 3 + i * (round % 4)) % kinds.length], text: 'x', at: round }));
        const all = [...w.robots.values()];
        all.forEach((a, i) => all.slice(0, i).forEach((b) => expect(Math.hypot(a.tu - b.tu, a.tv - b.tv), `${n} workers, round ${round}`).toBeGreaterThanOrEqual(1.2)));
      }
    }
  });

  it('makes the desk larger when workers come, and takes new seats when the window changes', () => {
    const w = new World();
    w.update(view());
    const asha = w.laptops.get('Asha')!;
    const small = asha.D * asha.W;
    w.update(view({ members: [member('Asha', 1, { workers: crew('Asha', 15) }), member('Ben', 2)] }));
    run(w, 3);
    expect(asha.D * asha.W).toBeGreaterThan(small * 1.6);
    expect(w.robots.size).toBe(17);

    const before = [asha.tx, asha.ty];
    w.setArea(1150, 730); // almost the same shape
    expect([asha.tx, asha.ty]).toEqual(before);
    w.setArea(366, 600);
    expect([asha.tx, asha.ty]).not.toEqual(before);
  });
});

describe('from team to table', () => {
  it('shows people, their workers and who is in charge', () => {
    const w = new World();
    w.update(view());
    expect([...w.laptops.values()].map((l) => [l.name, l.main, l.me, l.lid])).toEqual([['Asha', true, true, 1], ['Ben', false, false, 1]]);
    expect(w.robots.size).toBe(4);
    expect(w.captain).toMatchObject({ busy: false });
    expect(w.describe()).toContain("Asha's laptop, main: Asha-1 is free");
  });

  it('tells a large crew in numbers', () => {
    const w = new World();
    const workers = crew('Asha', 12);
    w.update(view({ members: [member('Asha', 1, { workers })], tasks: [task('a', { state: 'running', worker: 'Asha-1', assignee: 'Asha' }), task('b', { state: 'offered', worker: 'Asha-2', assignee: 'Asha' })] }));
    expect(w.describe()).toContain("Asha's laptop, main: 12 workers, 1 busy, 1 waiting for a person.");
  });

  it('a task becomes a brick at its worker, passes the gate and lands on the plate', () => {
    const w = new World();
    w.update(view({ tasks: [task('a'), task('b')] }));
    expect(w.bricks.size).toBe(0); // only outlines so far
    expect([w.merged, w.total]).toEqual([0, 2]);

    w.update(view({ tasks: [task('a', { state: 'running', worker: 'Ben-1', assignee: 'Ben' }), task('b')] }));
    const a = w.bricks.get('a')!;
    expect(a).toMatchObject({ place: 'robot', color: w.laptops.get('Ben')!.color });
    expect(w.robots.get('Ben-1')!.mood).toBe('think');

    const small = a.grow;
    for (let i = 0; i < 10; i++) w.activity('Ben', 'Ben-1', 'a', { kind: 'edit', text: 'a.js', at: 0 });
    expect(a.grow).toBeGreaterThan(small);
    expect(w.robots.get('Ben-1')!.mood).toBe('edit');
    expect(w.laptops.get('Ben')!.energy).toBeGreaterThan(0.9);

    w.update(view({ tasks: [task('a', { state: 'done', worker: 'Ben-1', assignee: 'Ben' }), task('b')] }));
    expect(a.place).toBe('gate');
    expect(w.waiting).toBe(1);
    w.update(view({ tasks: [task('a', { state: 'merged', assignee: 'Ben', finishedAt: 5 }), task('b')] }));
    run(w, 3);
    expect(a).toMatchObject({ place: 'plate', slot: 0, t: 1 });
    expect(a.at).toEqual(plateSlot(0));
    expect(a.size).toBeCloseTo(brickSize(2), 5);
    expect([w.merged, w.total]).toEqual([1, 2]);
    expect(w.robots.get('Ben-1')!.mood).toBe('idle');
  });

  it('closes a lost laptop step by step, and the work moves in the color of the next person', () => {
    const w = new World();
    const running = (id: string, who: string) => task(id, { state: 'running', worker: `${who}-1`, assignee: who });
    w.update(view({ tasks: [running('a', 'Ben')] }));
    w.update(view({ members: [member('Asha', 1), member('Ben', 2, { online: false, awaySince: 9 })], tasks: [running('a', 'Ben')] }));
    run(w, 3);
    const ben = w.laptops.get('Ben')!;
    expect(ben.lid).toBeCloseTo(0.3, 1);
    expect(w.robots.get('Ben-1')!.mood).toBe('off');
    expect(w.describe()).toContain("Ben's laptop, connection lost");

    w.update(view({ members: [member('Asha', 1), member('Ben', 2, { online: false })], tasks: [running('a', 'Asha')] }));
    run(w, 3);
    expect(ben.lid).toBeCloseTo(0, 1);
    expect(w.bricks.get('a')).toMatchObject({ worker: 'Asha-1', color: w.laptops.get('Asha')!.color, place: 'robot' });

    w.update(view({ tasks: [running('a', 'Asha')] }));
    run(w, 3);
    expect(ben.lid).toBeCloseTo(1, 1);
    expect(w.robots.get('Ben-1')!.mood).toBe('idle');
  });

  it('hires and dismisses robots', () => {
    const w = new World();
    w.update(view());
    const more = member('Ben', 2);
    w.update(view({ members: [member('Asha', 1), { ...more, workers: [...more.workers, { ...worker('extra'), auto: true }] }] }));
    const r = w.robots.get('extra')!;
    expect(r).toMatchObject({ auto: true, scale: 0 });
    run(w, 2);
    expect(r.scale).toBeGreaterThan(0.95);
    w.update(view());
    run(w, 2);
    expect(w.robots.has('extra')).toBe(false);
  });

  it('rests a worker whose tool is at its limit', () => {
    const w = new World();
    w.update(view({ rests: [{ member: 'Ben', provider: 'mock', until: Date.now() + 60_000 }] as TeamState['rests'] }));
    expect(w.robots.get('Ben-1')!.mood).toBe('rest');
    expect(w.robots.get('Asha-1')!.mood).toBe('idle');
  });

  it('counts the parts of a divided task, not the task itself', () => {
    const w = new World();
    w.update(view({ tasks: [task('big', { state: 'split' as Task['state'] }), task('p1', { parent: 'big' }), task('p2', { parent: 'big' }), task('gone', { state: 'cancelled' })] }));
    expect(w.total).toBe(2);
  });

  it('puts failed work next to the plate', () => {
    const w = new World();
    w.update(view({ tasks: [task('a', { state: 'running', worker: 'Ben-1', assignee: 'Ben' })] }));
    w.update(view({ tasks: [task('a', { state: 'failed', assignee: 'Ben' })] }));
    expect(w.bricks.get('a')).toMatchObject({ place: 'broken', bad: true });
  });

  it('opens a finished team with everything already in place', () => {
    const w = new World();
    w.update(view({ phase: 'finished', tasks: [task('a', { state: 'merged', assignee: 'Ben', finishedAt: 2 }), task('b', { state: 'merged', assignee: 'Asha', finishedAt: 1 })] }));
    expect([...w.bricks.values()].map((b) => [b.id, b.slot, b.t])).toEqual([['a', 1, 1], ['b', 0, 1]]);
    expect(w.bricks.get('b')!.at).toEqual(plateSlot(0));
  });
});

describe('messages', () => {
  const m = (from: object, to: string) => ({ id: '1', at: 0, type: 'note', text: 'x', from, to }) as unknown as Parameters<World['message']>[0];

  it('fly to one, to everybody else, or to the Captain', () => {
    const w = new World();
    w.update(view({ members: [member('Asha', 1), member('Ben', 2), member('Chen', 3)] }));
    w.message(m({ role: 'worker', name: 'Ben-1', member: 'Ben', worker: 'Ben-1' }, 'Asha-2'));
    expect(w.planes).toHaveLength(1);
    w.message(m({ role: 'worker', name: 'Ben-1', member: 'Ben', worker: 'Ben-1' }, 'all'));
    expect(w.planes).toHaveLength(3);
    w.message(m({ role: 'human', name: 'Asha', member: 'Asha' }, 'captain'));
    expect(w.planes).toHaveLength(4);
    w.message(m({ role: 'human', name: 'Asha', member: 'Asha' }, 'nobody'));
    expect(w.planes).toHaveLength(4);
    run(w, 5);
    expect(w.planes).toHaveLength(0);
  });

  it('nothing flies or walks for people who asked for less motion', () => {
    const w = new World();
    w.calm = true;
    w.update(view({ tasks: [task('a', { state: 'running', worker: 'Ben-1', assignee: 'Ben' })] }));
    w.message(m({ role: 'worker', name: 'Ben-1', member: 'Ben', worker: 'Ben-1' }, 'all'));
    w.update(view({ tasks: [task('a', { state: 'merged', assignee: 'Ben', finishedAt: 1 })] }));
    w.step(0.05);
    expect([w.planes.length, w.sparks.length]).toEqual([0, 0]);
    expect(w.bricks.get('a')!.t).toBe(1);
    expect([...w.robots.values()].some((r) => r.walking)).toBe(false);
  });
});
