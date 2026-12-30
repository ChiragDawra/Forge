// A scripted team of four laptops. It speaks the same language as the real app, so the table,
// the board and every panel show it the same way. Nothing here runs an AI tool or uses tokens.
import { pickName } from '../../core/names.js';
import { newTask, validatePlan, type Plan } from '../../core/plan.js';
import type { Activity, ActivityKind, MemberInfo, Message, Party, ProviderId, Task, TeamState, WorkerSpec } from '../../core/protocol.js';
import type { AppEvent, Ask, Boot, CrewBridge, CrewCommand, HostOptions, Profile, SkillInfo, TeamView } from '../api.js';

const GOAL = 'A night market app: stalls on a map, a menu for each stall, and one shared cart';

const PLAN: Plan = {
  contracts: `# Night market

## Layout
- \`app/\` pages, \`src/data/\` stalls and menus, \`src/cart/\` the shared cart.

## Names
- \`listStalls(): Stall[]\` in \`src/data/stalls.ts\`
- \`addToCart(itemId: string, qty: number): Cart\` in \`src/cart/store.ts\`
- \`type Stall = { id: string; name: string; x: number; y: number; open: boolean }\`

## Money
- Prices are whole numbers in cents. Only \`formatPrice\` turns them into text.

## Commands
- \`npm install\`, \`npm run dev\`, \`npm test\``,
  hires: [{ role: 'tester', member: 'Dia', provider: 'opencode' }],
  tasks: [
    { id: 'setup', title: 'Project and shared types', prompt: 'Create the project, the scripts, and the types from the contracts.', owns: ['package.json', 'src/types.ts'], dependsOn: [], role: 'builder', assignee: 'Asha', provider: 'claude' },
    { id: 'stalls', title: 'Stall data', prompt: 'Twelve stalls with places on the map and opening hours.', owns: ['src/data/stalls.ts'], dependsOn: ['setup'], role: 'backend', assignee: 'Ben', provider: 'codex' },
    { id: 'menu', title: 'Menu for each stall', prompt: 'Menus with prices in cents and a page that shows one.', owns: ['src/data/menus.ts', 'app/stall.tsx'], dependsOn: ['setup'], role: 'frontend', assignee: 'Ben', provider: 'gemini' },
    { id: 'map', title: 'Map of the market', prompt: 'A map that shows every stall and opens it on click.', owns: ['app/map.tsx'], dependsOn: ['setup'], role: 'frontend', assignee: 'Chen', provider: 'claude' },
    { id: 'cart', title: 'Shared cart', prompt: 'The cart store and its page. Two people can add items at once.', owns: ['src/cart/store.ts', 'app/cart.tsx'], dependsOn: ['setup'], role: 'backend', assignee: 'Asha', provider: 'opencode' },
    { id: 'style', title: 'Night colors and type', prompt: 'One style sheet for all pages, readable in the dark.', owns: ['app/styles.css'], dependsOn: ['setup'], role: 'designer', assignee: 'Dia', provider: 'gemini' },
    { id: 'pay', title: 'Checkout page', prompt: 'A checkout page that adds up the cart. No real payment.', owns: ['app/checkout.tsx'], dependsOn: ['cart'], role: 'frontend', assignee: 'Chen', provider: 'antigravity' },
    { id: 'tests', title: 'Tests for cart and menus', prompt: 'Tests for adding, removing and adding up.', owns: ['test/'], dependsOn: ['cart', 'menu'], role: 'tester', assignee: 'Dia', provider: 'opencode' },
    { id: 'check', title: 'Run it all and fix what does not fit', prompt: 'Start the app, walk through one order, fix what does not fit together.', owns: ['README.md', 'app/index.tsx'], dependsOn: ['stalls', 'map', 'style', 'pay', 'tests'], role: 'builder', assignee: 'Asha', provider: 'claude' },
  ],
};

const DONE: Record<string, string> = {
  setup: 'Project runs with npm run dev. Types are in src/types.ts.',
  stalls: 'listStalls() returns twelve stalls.',
  menu: 'Menus use cents. The stall page reads ?id=.',
  map: 'The map opens a stall on click.',
  cart: 'addToCart and removeFromCart keep one cart for everybody.',
  style: 'All colors are variables at the top of styles.css.',
  pay: 'Checkout adds up with formatPrice.',
  tests: '14 tests, all pass.',
  check: 'One order from map to checkout works.',
};

const worker = (member: string, n: number, name: string, provider: ProviderId, model?: string, role?: string): WorkerSpec => ({ id: `${member}:${n}`, name, provider, model, role });

function people(): MemberInfo[] {
  const make = (id: string, name: string, platform: string, providers: MemberInfo['providers'], workers: WorkerSpec[], joinedAt: number, connectors: string[] = [], skills: string[] = []): MemberInfo => ({
    id, name, platform, providers, workers, maxWorkers: 4, connectors, skills, autoApprove: id !== 'asha', usage: {}, online: true, joinedAt,
  });
  return [
    make('asha', 'Asha', 'darwin', [{ id: 'claude', version: '2.1.358', models: ['opus', 'sonnet', 'haiku'], efforts: { '*': ['low', 'medium', 'high', 'xhigh', 'max'] } }, { id: 'opencode', version: '1.18.25', models: ['opencode/big-pickle'] }], [worker('asha', 1, 'Bolt', 'claude', 'sonnet'), worker('asha', 2, 'Pixel', 'opencode', 'opencode/big-pickle')], 1, ['context7'], ['write-tests']),
    make('ben', 'Ben', 'win32', [{ id: 'codex', version: '0.121.0' }, { id: 'gemini', version: '0.30.1', models: ['pro', 'flash'] }], [worker('ben', 1, 'Rivet', 'codex'), worker('ben', 2, 'Gizmo', 'gemini', 'flash')], 2),
    make('chen', 'Chen', 'linux', [{ id: 'claude', version: '2.1.355', models: ['opus', 'sonnet', 'haiku'], efforts: { '*': ['low', 'medium', 'high', 'xhigh', 'max'] } }, { id: 'antigravity', version: '1.6.4' }], [worker('chen', 1, 'Fern', 'claude', 'opus'), worker('chen', 2, 'Quill', 'antigravity')], 3, ['playwright']),
    make('dia', 'Dia', 'darwin', [{ id: 'opencode', version: '1.18.25', models: ['opencode/big-pickle'] }, { id: 'gemini', version: '0.30.1' }], [worker('dia', 1, 'Mango', 'gemini')], 4, [], ['color-check']),
  ];
}

/* ------------------------------------------------------------------ larger teams */

export interface DemoSize {
  id: string;
  text: string;
  people: number;
  workers: number;
}

/** Teams to look at in the demo. The first one tells the scripted story. */
export const DEMO_SIZES: DemoSize[] = [
  { id: 'story', text: '4 people', people: 4, workers: 0 },
  { id: '1x15', text: '1 laptop, 15 workers', people: 1, workers: 15 },
  { id: '8x4', text: '8 people, 4 workers each', people: 8, workers: 4 },
  { id: '15x4', text: '15 people, 4 workers each', people: 15, workers: 4 },
  { id: '15x15', text: '15 people, 15 workers each', people: 15, workers: 15 },
];

const PEOPLE = ['Asha', 'Ben', 'Chen', 'Dia', 'Emi', 'Finn', 'Gita', 'Hugo', 'Ines', 'Jon', 'Kira', 'Leo', 'Mina', 'Noor', 'Omar'];
const TOOLS: ProviderId[] = ['claude', 'codex', 'opencode', 'gemini', 'antigravity'];
const PARTS = ['Page', 'Data', 'Tests', 'Form', 'List', 'Search', 'Filter', 'Card', 'Menu', 'Colors'];
const PLACES = ['stall', 'cart', 'map', 'order', 'profile', 'review', 'photo', 'price', 'opening hours', 'coupon', 'delivery', 'message'];

function crowd({ people: n, workers }: DemoSize): MemberInfo[] {
  const taken: string[] = [];
  return PEOPLE.slice(0, n).map((name, i) => {
    const id = name.toLowerCase();
    const crew = Array.from({ length: workers }, (_, w) => {
      const called = pickName(`${id}${w}`, taken);
      taken.push(called);
      return worker(id, w + 1, called, TOOLS[(i + w) % TOOLS.length]);
    });
    return { id, name, platform: ['darwin', 'win32', 'linux'][i % 3], providers: TOOLS.map((t) => ({ id: t, version: '1.0.0' })), workers: crew, maxWorkers: workers, connectors: [], skills: [], autoApprove: true, usage: {}, online: true, joinedAt: i + 1 };
  });
}

/** Enough small tasks to keep a large team busy. */
export function crowdPlan(size: DemoSize): Plan {
  const many = Math.min(120, 6 + Math.round(size.people * size.workers * 1.4));
  const tasks = Array.from({ length: many }, (_, i): Plan['tasks'][number] => {
    const [part, place] = [PARTS[i % PARTS.length], PLACES[Math.floor(i / PARTS.length) % PLACES.length]];
    const name = `${part.toLowerCase()}-${place.replace(/ /g, '-')}`;
    return { id: `t${i + 1}`, title: `${part} for ${place}`, prompt: `Build the ${part.toLowerCase()} for ${place}.`, owns: [`src/${name}.ts`], dependsOn: i > many * 0.8 ? [`t${i - 10}`] : [], assignee: PEOPLE[i % size.people] };
  });
  return { contracts: PLAN.contracts, hires: [], tasks };
}

interface Run {
  steps: Omit<Activity, 'at'>[];
  i: number;
  next: number;
}

export class Demo implements CrewBridge {
  private listeners = new Set<(e: AppEvent) => void>();
  private timer?: ReturnType<typeof setInterval>;
  private s!: TeamState;
  private t = 0;
  private runs = new Map<string, Run>();
  private later: { at: number; fn: () => void }[] = [];
  private asks: Ask[] = [];
  private history: Message[] = [];
  private seen = new Set<string>();
  private dirty = false;
  /** Nobody reviews the plan: the demo goes on by itself. */
  private auto = false;
  size: DemoSize = DEMO_SIZES[0];
  private n = 0;
  private profile: Profile = {
    memberId: 'asha', name: 'Asha', maxWorkers: 4, commands: 'dev', autoApprove: false, preferSubscription: true, skills: ['write-tests'], models: { opencode: 'opencode/big-pickle' }, caps: {},
    connectors: [{ name: 'context7', url: 'https://mcp.context7.com/mcp' }],
    workers: [{ id: '1', name: 'Bolt', provider: 'claude', model: 'sonnet' }, { id: '2', name: 'Pixel', provider: 'opencode' }],
  };
  private mySkills: SkillInfo[] = [
    { name: 'write-tests', description: 'How we write and name tests in this project.', source: 'app', path: '' },
    { name: 'pdf', description: 'Read and make PDF files.', source: 'claude', path: '' },
  ];

  on(fn: (e: AppEvent) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }
  private emit(e: AppEvent): void {
    for (const l of this.listeners) l(e);
  }

  /* ---------------------------------------------------------------- the script */

  start(auto = true): void {
    this.stop();
    this.auto = auto;
    this.t = 0;
    this.runs.clear();
    this.later = [];
    this.asks = [];
    this.history = [];
    this.seen.clear();
    const story = !this.size.workers;
    const members = story ? people() : crowd(this.size);
    // The story is about four people; a large team only works.
    if (!story) for (const k of ['ben-gone', 'limit', 'conflict', 'ask']) this.seen.add(k);
    this.s = {
      team: 'DEMO-CREW', name: 'Night Market', remote: 'https://github.com/example/night-market.git', integration: 'crew/integration', epoch: 1, hub: 'asha', owner: 'asha', relay: 'ws://192.168.1.20:4820', via: 'lan', ownerToken: '',
      phase: 'idle', goal: '', run: 0, captain: { member: story ? 'chen' : 'asha', provider: 'claude', model: 'opus' }, captainCalls: 0, captainBudget: 20,
      ledger: { version: 1, goal: '', contracts: '', entries: [] }, members, order: members.map((m) => m.id), rests: [], tasks: [], seq: 0,
    };
    this.push();
    // Browsers slow the timers of a hidden page down, so the time that really passed counts.
    let last = performance.now();
    this.timer = setInterval(() => {
      const now = performance.now();
      const dt = Math.min(5, (now - last) / 1000);
      last = now;
      for (let left = dt; left > 0; left -= 0.1) this.tick(Math.min(0.1, left));
    }, 100);
    if (auto) this.in(1.5, () => void this.command({ do: 'plan', goal: GOAL }));
  }

  /** Start again with a team of another size. */
  resize(id: string): void {
    this.size = DEMO_SIZES.find((x) => x.id === id) ?? DEMO_SIZES[0];
    this.emit({ type: 'team', view: null });
    this.start();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private in(seconds: number, fn: () => void): void {
    this.later.push({ at: this.t + seconds, fn });
  }
  private once(key: string, when: boolean, fn: () => void): void {
    if (!when || this.seen.has(key)) return;
    this.seen.add(key);
    fn();
  }
  private log = (line: string) => this.emit({ type: 'log', line, at: Date.now() });
  private member = (id: string) => this.s.members.find((m) => m.id === id)!;
  private task = (id: string) => this.s.tasks.find((t) => t.id === id);
  private count = (state: Task['state']) => this.s.tasks.filter((t) => t.state === state).length;

  private view(): TeamView {
    return {
      state: structuredClone(this.s), me: 'asha', status: { link: 'online', text: 'Your laptop runs the team.', host: this.s.hub === 'asha', via: 'lan' },
      code: this.s.team, passcode: 'lantern-42', invite: `forgecrew://join?relay=${encodeURIComponent(this.s.relay)}&team=DEMO-CREW&pass=lantern-42`, solo: false, practice: false, demo: true,
      brief: [this.s.ledger.contracts, ...this.s.ledger.entries.map((e) => `- ${e.text} (${e.by})`)].join('\n'), history: [...this.history],
    };
  }
  private push(): void {
    this.dirty = false;
    this.s.seq++;
    this.emit({ type: 'team', view: this.view() });
  }

  private tick(dt: number): void {
    this.t += dt;
    for (const l of this.later.filter((x) => x.at <= this.t)) {
      this.later.splice(this.later.indexOf(l), 1);
      l.fn();
    }
    if (this.s.phase === 'running') {
      this.story();
      this.schedule();
    }
    if (this.s.phase === 'running' || this.s.phase === 'paused') this.work();
    if (this.dirty) this.push();
  }

  /** Things that go wrong, so people see what the team does about them. */
  private story(): void {
    const { s } = this;
    const merged = this.count('merged');
    const busy = (m: string) => s.tasks.filter((t) => t.assignee === m && t.state === 'running');

    this.once('ben-gone', merged >= 1 && busy('ben').length > 1 && busy('ben').every((t) => (this.runs.get(t.id)?.i ?? 0) > 3), () => {
      const ben = this.member('ben');
      Object.assign(ben, { online: false, awaySince: Date.now() });
      this.log("Ben's laptop lost its connection. Its work waits a moment.");
      this.dirty = true;
      this.in(4, () => {
        ben.awaySince = undefined;
        const mine = busy('ben');
        for (const t of mine) this.release(t);
        this.log(`Ben's laptop is gone. ${mine.length} tasks continue on other laptops, from the work it had saved.`);
        this.dirty = true;
      });
      this.in(17, () => {
        ben.online = true;
        this.log('Ben is back and takes new work.');
        this.dirty = true;
      });
    });

    this.once('limit', merged >= 3 && busy('chen').some((t) => t.provider === 'claude'), () => {
      const t = busy('chen').find((x) => x.provider === 'claude')!;
      s.rests.push({ member: 'chen', provider: 'claude', until: Date.now() + 45 * 60_000 });
      this.release(t);
      this.log(`Claude Code on Chen's laptop reached its limit. "${t.title}" continues with another worker.`);
      this.dirty = true;
    });
  }

  private release(t: Task): void {
    this.runs.delete(t.id);
    Object.assign(t, { state: 'ready', from: t.branch, saved: true, assignee: undefined, worker: undefined, provider: undefined });
  }

  private schedule(): void {
    const { s } = this;
    for (const t of s.tasks) if (t.state === 'waiting' && t.dependsOn.every((d) => this.task(d)?.state === 'merged')) (t.state = 'ready'), (this.dirty = true);
    const held = new Set(s.tasks.filter((x) => ['running', 'offered'].includes(x.state)).map((x) => x.worker));
    const able = s.members.filter((m) => m.online).flatMap((m) => m.workers.map((w) => ({ m, w }))).filter(({ m, w }) => !s.rests.some((r) => r.member === m.id && r.provider === w.provider));
    // A few at a time, so a large team does not start as one block.
    for (const t of s.tasks.filter((x) => x.state === 'ready').slice(0, 3)) {
      const free = able.filter(({ w }) => !held.has(w.id));
      if (!free.length) return;
      const load = (id: string) => s.tasks.filter((x) => x.assignee === id && x.state === 'running').length;
      const wants = t.wants?.wait ? t.wants : undefined;
      const pick = free.filter(({ m, w }) => !wants || (wants.worker ? w.id === wants.worker : m.id === wants.member)).sort((a, b) => Number(b.m.id === t.wants?.member) * 4 + Number(b.w.provider === t.wants?.provider) * 2 - load(b.m.id) - (Number(a.m.id === t.wants?.member) * 4 + Number(a.w.provider === t.wants?.provider) * 2 - load(a.m.id)))[0];
      if (!pick) continue;
      Object.assign(t, { assignee: pick.m.id, worker: pick.w.id, provider: pick.w.provider, model: pick.w.model, lease: t.lease + 1, startedAt: t.startedAt ?? Date.now() });
      held.add(pick.w.id);
      this.dirty = true;
      // One question to the person at this laptop. In the demo it answers itself after a while.
      if (pick.m.id === 'asha' && !this.profile.autoApprove && !this.seen.has('ask')) {
        this.seen.add('ask');
        t.state = 'offered';
        const id = `ask-${++this.n}`;
        this.asks.push({ id, at: Date.now(), req: { kind: 'task', task: structuredClone(t), worker: pick.w } });
        this.emit({ type: 'asks', asks: [...this.asks] });
        this.in(6, () => void this.answer(id, true));
      } else this.begin(t, pick.w);
    }
  }

  private begin(t: Task, w: WorkerSpec): void {
    t.state = 'running';
    const files = t.owns.map((o) => (o.endsWith('/') ? `${o}cart.test.ts` : o));
    const again = !!t.from;
    const steps: Run['steps'] = [
      { kind: 'start', text: t.repair ? `Repair: ${t.title}` : again ? `Continue: ${t.title}` : t.title },
      { kind: 'read', text: '.crew/contracts.md', file: '.crew/contracts.md' },
      ...(again ? [{ kind: 'read' as ActivityKind, text: files[0], file: files[0] }] : [{ kind: 'search' as ActivityKind, text: 'src/**/*.ts' }, { kind: 'think' as ActivityKind, text: 'Working out the order' }]),
      ...files.flatMap((f) => [{ kind: 'edit' as ActivityKind, text: f, file: f }, { kind: 'think' as ActivityKind, text: 'Checking names against the contracts' }, { kind: 'edit' as ActivityKind, text: f, file: f }]),
      { kind: 'run', text: t.role === 'tester' ? 'npm test' : 'npx tsc --noEmit' },
      { kind: 'edit', text: files[files.length - 1], file: files[files.length - 1] },
      { kind: 'run', text: 'npm test' },
      { kind: 'say', text: DONE[t.id] ?? 'Done.' },
    ];
    this.runs.set(t.id, { steps: t.repair ? [steps[0], steps[2], steps[3], ...steps.slice(-3)] : steps, i: 0, next: this.t + 0.2 });
    this.log(`${w.name} on ${this.member(t.assignee!).name}'s laptop ${t.repair ? 'repairs' : again ? 'continues' : 'starts'} "${t.title}".`);
    this.dirty = true;
  }

  private work(): void {
    for (const [id, r] of this.runs) {
      const t = this.task(id);
      if (!t || t.state !== 'running') {
        this.runs.delete(id);
        continue;
      }
      if (!this.member(t.assignee!).online || r.next > this.t) continue;
      const w = this.member(t.assignee!).workers.find((x) => x.id === t.worker)!;
      if (r.i < r.steps.length) {
        const a = { ...r.steps[r.i++], at: Date.now() };
        r.next = this.t + 0.8 + ((r.i * 7 + id.length * 3) % 9) / 9;
        this.emit({ type: 'activity', member: t.assignee!, worker: w.id, taskId: id, a });
        this.talk(t, w, r.i);
        continue;
      }
      this.runs.delete(id);
      const u = (this.member(t.assignee!).usage[t.provider!] ??= { input: 0, output: 0, runs: 0 });
      t.tokens = 9000 + id.length * 1700;
      u.input += Math.round(t.tokens * 0.8);
      u.output += Math.round(t.tokens * 0.2);
      u.runs++;
      t.state = 'done';
      t.summary = DONE[id] ?? 'Done.';
      this.dirty = true;
      this.in(1.6, () => this.merge(t));
    }
  }

  private merge(t: Task): void {
    if (t.state !== 'done') return;
    this.dirty = true;
    if (t.id === 'cart' && !this.seen.has('conflict')) {
      this.seen.add('conflict');
      Object.assign(t, { state: 'ready', repair: true, conflicts: 1, from: t.branch, assignee: undefined, worker: undefined });
      this.log('"Shared cart" does not fit the newest version. A worker repairs it.');
      return;
    }
    Object.assign(t, { state: 'merged', repair: false, finishedAt: Date.now() });
    this.s.ledger.entries.push({ at: Date.now(), kind: 'done', by: this.member(t.assignee!).name, text: `${t.title}: ${t.summary}`, taskId: t.id });
    this.log(`Merged "${t.title}" by ${this.member(t.assignee!).name}.`);
    if (this.s.tasks.every((x) => ['merged', 'cancelled'].includes(x.state))) {
      this.s.phase = 'finished';
      for (const m of this.s.members) m.workers = m.workers.filter((w) => !w.auto);
      this.log(`Finished. ${this.count('merged')} tasks are merged.`);
    }
  }

  private talk(t: Task, w: WorkerSpec, step: number): void {
    const from: Party = { role: 'worker', name: w.name, member: t.assignee, worker: w.id };
    const other = (id: string) => {
      const x = this.task(id);
      return this.s.members.flatMap((m) => m.workers).find((k) => k.id === x?.worker)?.name;
    };
    if (step === 3) this.once(`note-${t.id}`, t.id === 'cart' || t.id === 'stalls', () => this.post(from, 'all', 'note', t.id === 'cart' ? 'Decision: the cart keeps prices in cents, like the menus.' : 'Stalls have an "open" field now. Use it instead of the hours.'));
    if (step === 5)
      this.once(`ask-${t.id}`, t.id === 'map' && !!other('stalls'), () => {
        const to = other('stalls')!;
        const q = this.post(from, to, 'ask', 'Do x and y go from 0 to 100?');
        this.in(2.2, () => {
          const m = this.s.members.find((x) => x.workers.some((k) => k.name === to))!;
          this.post({ role: 'worker', name: to, member: m.id, worker: m.workers.find((k) => k.name === to)!.id }, w.name, 'answer', 'Yes, 0 to 100 from the top left.', q.id);
        });
      });
  }

  private post(from: Party, to: string, kind: Message['kind'], text: string, replyTo?: string): Message {
    const id = `m${++this.n}`;
    const m: Message = { id, at: Date.now(), from, to, kind, text, replyTo, thread: replyTo ?? id, hops: 0 };
    this.history.push(m);
    const target = this.s.members.flatMap((x) => x.workers.map((w) => ({ member: x.id, worker: w.id, name: w.name }))).find((x) => x.name === to);
    this.emit({ type: 'message', m, to: target ?? undefined });
    this.dirty = true;
    return m;
  }

  /* ---------------------------------------------------------------- what the window asks for */

  async command(c: CrewCommand): Promise<void> {
    const { s } = this;
    this.dirty = true;
    switch (c.do) {
      case 'captain':
        s.captain = c.captain;
        return;
      case 'plan':
        if (!c.goal.trim()) throw new Error('Type what you want to build first.');
        Object.assign(s, { phase: 'planning', goal: c.goal, captainCalls: s.captainCalls + 1, captainBusy: { kind: 'plan', ...s.captain! }, tasks: [], plan: undefined, rests: [] });
        for (const k of ['ben-gone', 'limit', 'conflict', 'ask']) this.seen.delete(k);
        this.log('The Captain reads the repository and plans.');
        this.in(3.6, () => {
          if (s.phase !== 'planning') return;
          const plan = this.size.workers ? crowdPlan(this.size) : structuredClone(PLAN);
          s.captainBusy = undefined;
          if (this.auto) {
            this.auto = false;
            return void this.command({ do: 'run', plan });
          }
          Object.assign(s, { phase: 'review', plan, planProblems: [], captainBusy: undefined });
          this.log(`The plan is ready: ${plan.tasks.length} tasks.`);
          this.dirty = true;
        });
        return;
      case 'drop-plan':
        Object.assign(s, { phase: 'idle', plan: undefined, planProblems: undefined });
        return;
      case 'run': {
        const problems = validatePlan(c.plan);
        if (problems.length) throw new Error(problems.join(' '));
        const idOf = (name?: string) => s.members.find((m) => m.name === name || m.id === name)?.id;
        s.tasks = c.plan.tasks.map((p) => newTask({ id: p.id, title: p.title, prompt: p.prompt, owns: p.owns, dependsOn: p.dependsOn, role: p.role, wants: { member: idOf(p.assignee), provider: p.provider as ProviderId | undefined } }));
        for (const h of c.plan.hires ?? []) {
          const m = s.members.find((x) => x.name === h.member);
          if (m && !m.workers.some((w) => w.auto)) {
            m.workers.push({ ...worker(m.id, 9, 'Waffle', h.provider as ProviderId, h.model, h.role), auto: true });
            this.log(`The Captain adds Waffle on ${m.name}'s laptop as ${h.role}.`);
          }
        }
        Object.assign(s, { phase: 'running', plan: undefined, run: s.run + 1 });
        s.ledger = { version: s.ledger.version + 1, goal: s.goal, contracts: c.plan.contracts, entries: [] };
        return;
      }
      case 'pause':
        s.phase = 'paused';
        return;
      case 'resume':
        s.phase = 'running';
        return;
      case 'stop':
        for (const t of s.tasks) if (!['merged', 'failed'].includes(t.state)) t.state = 'cancelled';
        s.phase = s.tasks.length ? 'finished' : 'idle';
        s.captainBusy = undefined;
        return;
      case 'cancel':
        Object.assign(this.task(c.taskId)!, { state: 'cancelled' });
        return;
      case 'retry':
        Object.assign(this.task(c.taskId)!, { state: 'waiting' });
        s.phase = 'running';
        return;
      case 'assign': {
        const t = this.task(c.taskId)!;
        if (t.state === 'running') this.release(t);
        t.wants = { ...t.wants, member: c.member };
        return;
      }
      case 'add-task':
        s.tasks.push(newTask({ id: `extra-${++this.n}`, title: c.task.title, prompt: c.task.prompt, owns: c.task.owns, dependsOn: c.task.dependsOn ?? [], wants: c.worker || c.member ? { worker: c.worker, member: c.member ?? c.worker!.split(':')[0], wait: true } : undefined }));
        s.phase = 'running';
        return;
      case 'handover':
        s.hub = c.to;
        s.epoch++;
        this.log(`${this.member(c.to).name}'s laptop runs the team now.`);
        return;
      case 'share-skill':
        this.log(`The skill "${c.name}" is shared with the team.`);
    }
  }

  async say(to: string, text: string, replyTo?: string): Promise<void> {
    this.post({ role: 'human', name: 'Asha', member: 'asha' }, to, replyTo ? 'answer' : 'note', text, replyTo);
  }
  async stopTask(id: string): Promise<void> {
    const t = this.task(id);
    if (t?.state === 'running') this.release(t);
    this.dirty = true;
  }
  async answer(id: string, ok: boolean, always = false): Promise<void> {
    const a = this.asks.find((x) => x.id === id);
    if (!a) return;
    this.asks = this.asks.filter((x) => x !== a);
    this.emit({ type: 'asks', asks: [...this.asks] });
    if (always) this.profile.autoApprove = true;
    if (a.req.kind !== 'task') return;
    const t = this.task(a.req.task.id);
    if (t?.state !== 'offered') return;
    if (ok) this.begin(t, a.req.worker);
    else {
      this.release(t);
      Object.assign(t, { from: undefined, saved: false, wants: undefined });
    }
    this.dirty = true;
  }

  async boot(): Promise<Boot> {
    return {
      profile: structuredClone(this.profile),
      found: people()[0].providers,
      teams: [{ team: 'K7QX-M2PD', name: 'Night Market', host: true, usedAt: Date.now() - 3_600_000 }],
      looking: false, tunnel: false, meeting: false, git: true, keys: [], platform: 'web', version: 'demo',
      catalog: [
        { name: 'context7', title: 'Context7', about: 'Current documentation for libraries', url: 'https://mcp.context7.com/mcp' },
        { name: 'playwright', title: 'Playwright', about: 'Drive a browser to test the app', command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
        { name: 'github', title: 'GitHub', about: 'Issues and pull requests. Needs a token in GITHUB_TOKEN', url: 'https://api.githubcopilot.com/mcp/', bearerEnv: 'GITHUB_TOKEN' },
      ],
      phone: this.phone,
    };
  }
  detect = () => this.boot();
  async saveProfile(p: Profile): Promise<Boot> {
    this.profile = structuredClone(p);
    // The table shows a new or changed worker at once, like the real app.
    const me = this.s?.members.find((m) => m.id === 'asha');
    if (me && p.workers) {
      const names = ['Bolt', 'Pixel', 'Sprout', 'Comet', 'Ziggy', 'Maple', 'Echo', 'Tango', 'Basil', 'Orbit', 'Nova', 'Clover', 'Dash', 'Pepper', 'Juno'];
      const own = p.workers.filter((w) => !w.off).map((w, i) => ({ ...worker('asha', i + 1, w.name || me.workers.find((x) => x.id === `asha:${w.id}`)?.name || names.find((n) => !me.workers.some((x) => x.name === n) && !p.workers!.some((x) => x.name === n))!, w.provider, w.model, w.role), id: `asha:${w.id ?? i + 1}`, effort: w.effort }));
      me.workers = [...own, ...me.workers.filter((w) => w.auto || (!own.some((x) => x.id === w.id) && this.s.tasks.some((t) => t.worker === w.id && t.state === 'running')))];
      me.maxWorkers = p.maxWorkers ?? me.maxWorkers;
      this.dirty = true;
    }
    const boot = await this.boot();
    this.emit({ type: 'boot', boot });
    return boot;
  }
  checkRepo = async (url: string) => (url.trim() ? { ok: true, empty: false } : { ok: false, empty: false, error: 'Paste the address of the repository.' });
  pickFolder = async () => null;
  async host(o: HostOptions): Promise<void> {
    this.start(false);
    this.s.name = o.name || 'My team';
    this.push();
  }
  practice = async () => this.start(false);
  join = async () => this.start();
  open = async () => this.start(false);
  forget = () => this.boot();
  async leave(): Promise<void> {
    this.stop();
    this.emit({ type: 'team', view: null });
  }
  current = async () => ({ view: this.timer ? this.view() : null, asks: this.asks });
  async goOnline(): Promise<void> {
    if (this.s.via === 'tunnel' || this.s.internet) return;
    this.s.internet = { since: Date.now() };
    this.push();
    setTimeout(() => {
      Object.assign(this.s, { via: 'tunnel', relay: 'wss://demo-crew.trycloudflare.com', internet: undefined });
      this.push();
    }, 6000);
  }
  openWifi = async () => {};
  private phone = false;
  async setPhone(password: string | null): Promise<Boot> {
    this.phone = password !== null;
    const boot = await this.boot();
    this.emit({ type: 'boot', boot });
    return boot;
  }
  checkAgain = async () => {};
  openResult = async () => '~/ForgeCrew/night-market';
  skills = async () => [...this.mySkills];
  async saveSkill(name: string, content: string) {
    this.mySkills = [...this.mySkills.filter((x) => x.name !== name), { name, description: content.split('\n').find((l) => l.trim() && !/^[#-]/.test(l)) ?? '', source: 'app', path: '' }];
    return this.skills();
  }
  async removeSkill(name: string) {
    this.mySkills = this.mySkills.filter((x) => x.name !== name);
    return this.skills();
  }
  shareSkill = (name: string) => this.command({ do: 'share-skill', name, content: '' });
  openLink = async (url: string) => void window.open(url, '_blank', 'noopener');
}
