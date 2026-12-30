// The hub runs on the main laptop and is the only writer of team state. It asks the chosen
// Captain for one plan, then does all scheduling, merging, repair and message routing in
// plain code, reading only the short reports that each laptop's foreman sends back.
// Its whole state is a snapshot every laptop holds, so any of them can start a new hub from it.
import { checkText, helloText } from './identity.js';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { globsOverlap } from './glob.js';
import { HubLinks } from './link.js';
import { addFiles, commit, defaultBranch, ensureClone, git, isNetworkError, isRejected, merge, remoteBranchExists, repoMap, startRemote } from './git.js';
import { addEntry, newLedger, renderBrief, type Ledger } from './ledger.js';
import { DEFAULT_REST_MS } from './limits.js';
import { pickName } from './names.js';
import { Phones } from './phones.js';
import {
  ANSWER_SCHEMA, answerPrompt, findMember, isOver, newTask, normalizePlan, PLAN_SCHEMA, planPrompt, RESCUE_SCHEMA, rescuePrompt, rosterLines, toTasks, validatePlan, type Plan,
} from './plan.js';
import {
  newId, PROVIDER_NAMES, type AgentToHub, type CaptainJob, type CaptainRef, type CrewCommand, type MemberHello, type MemberInfo, type Message, type MessageDraft, type Party, type Phase, type ProviderId, type RelayKind, type Rest, type ResultMessage, type Task, type TeamState, type WorkerSpec,
} from './protocol.js';
import { MAX_SKILL, TEAM_SKILLS, validSkillName } from './skills.js';

export interface HubOptions {
  /** Address this laptop uses to reach the relay. */
  relay: string;
  /** Address the others use, for invites and for whoever takes over. */
  publicRelay?: string;
  /** More addresses that lead to this laptop. */
  also?: string[];
  team: string;
  passcode: string;
  /** Git remote every member can push to, e.g. a GitHub repo they are all collaborators on. */
  remote: string;
  workdir: string;
  teamName?: string;
  integration?: string;
  /** Member id of the laptop this hub runs on. */
  self?: string;
  /** Its public key, so nobody can use that id before it has connected. */
  selfKey?: string;
  owner?: string;
  ownerToken?: string;
  via?: RelayKind;
  internet?: TeamState['internet'];
  epoch?: number;
  /** Take over from this snapshot. */
  resume?: TeamState;
  /** The laptop this hub replaces. Its tasks move at once. */
  gone?: string;
  history?: Message[];
  /** Asked before anything is pushed: false once another laptop holds the main role. */
  stillMine?: () => Promise<boolean>;
  log?: (line: string) => void;
  jobTimeoutMs?: number;
  /** How long a lost laptop keeps its tasks. */
  graceMs?: number;
  /** How long a person may leave an offer unanswered while others are free. */
  offerMs?: number;
  captainBudget?: number;
  /** Pause between tries when git cannot reach the server. */
  retryMs?: number;
}

export interface Member extends MemberInfo {
  /** Its current connection at the relay. */
  peer?: string;
}

type JobOutcome = { ok: true; output: unknown } | { ok: false; error: string; stop?: boolean };

const CAPTAIN_ORDER: ProviderId[] = ['claude', 'codex', 'antigravity', 'gemini', 'opencode', 'custom', 'mock'];
const MAX_HOPS = 6;
const MAX_REQUESTED = 8;
const HISTORY = 300;

export class Hub extends EventEmitter {
  readonly link: HubLinks;
  readonly members = new Map<string, Member>();
  tasks: Task[] = [];
  ledger: Ledger = newLedger();
  phase: Phase = 'idle';
  goal = '';
  proposed?: Plan;
  planProblems?: string[];
  captain?: CaptainRef;
  captainCalls = 0;
  history: Message[] = [];
  epoch: number;
  publicRelay: string;
  also: string[];
  via: RelayKind;
  internet: TeamState['internet'];

  private run_ = 0;
  private rests: Rest[] = [];
  private captainBusy: TeamState['captainBusy'];
  private brief = { version: 0, text: '' };
  private peers = new Map<string, string>();
  private phones: Phones;
  private repo: string;
  private integration: string;
  private owner?: string;
  private seq = 0;
  /** The state this hub went on from: `run` changes when somebody starts something new. */
  private base?: Pick<TeamState, 'epoch' | 'seq' | 'run'>;
  private asked = new Set<string>();
  /** Who still has to say what they are working on before anything is handed out. */
  private expected?: Set<string>;
  private settling?: NodeJS.Timeout;
  private starting = false;
  private hired = 0;
  private requested = 0;
  private mergeQueue: Promise<void> = Promise.resolve();
  private queued = new Set<string>();
  private rescuing = new Set<string>();
  /** Workers that just said they are busy, and until when to leave them alone. */
  private cooling = new Map<string, number>();
  private jobs = new Map<string, { member: string; done: (o: JobOutcome & { limited?: boolean; until?: number }) => void }>();
  private ticker?: NodeJS.Timeout;
  private flush?: NodeJS.Timeout;
  private lastState = '';
  private frozen = false;
  private closed = false;
  private log: (l: string) => void;

  constructor(private o: HubOptions) {
    super();
    this.link = new HubLinks(o.relay, o.team, o.passcode, o.ownerToken);
    this.repo = join(o.workdir, 'hub-repo');
    this.integration = o.resume?.integration ?? o.integration ?? 'crew/integration';
    this.log = o.log ?? (() => {});
    this.epoch = o.epoch ?? 1;
    this.owner = o.owner ?? o.resume?.owner ?? o.self;
    this.publicRelay = o.publicRelay ?? o.relay;
    this.also = o.also ?? [];
    this.via = o.via ?? 'lan';
    this.internet = o.internet;
    this.history = o.history?.slice(-HISTORY) ?? [];
    this.phones = new Phones({
      team: this.link.team,
      send: (peer, m) => void this.link.send(peer, m),
      find: (who) => findMember([...this.members.values()], who),
      laptopOf: (id) => this.members.get(id)?.peer,
      welcome: () => ({ state: this.state(), brief: this.briefNow(), history: this.history }),
      command: (id, c) => this.command(id, c),
      say: (id, to, text, replyTo) => {
        const m = this.members.get(id);
        if (m) void this.route({ from: { role: 'human', name: m.name, member: id }, to, text, kind: to.toLowerCase() === 'captain' ? 'ask' : 'note', replyTo }, m);
      },
      changed: () => this.changed(),
      flush: () => this.tell(),
      log: (l) => this.say(l),
    });
    if (o.resume) this.restore(o.resume);
  }

  /* ---------------------------------------------------------------- start and take over */

  private restore(s: TeamState): void {
    const now = Date.now();
    this.base = { epoch: s.epoch, seq: s.seq, run: s.run };
    for (const m of s.members) this.members.set(m.id, { ...m, online: false, awaySince: m.id === this.o.gone ? now - this.graceMs : m.online || m.awaySince ? now : undefined });
    this.tasks = structuredClone(s.tasks);
    // The last hand-outs of the old hub may be missing from the snapshot. Skip their numbers.
    for (const t of this.tasks) if (t.state === 'ready' || t.state === 'waiting') t.lease++;
    this.ledger = structuredClone(s.ledger);
    this.brief = { version: s.ledger.version, text: '' };
    this.goal = s.goal;
    this.run_ = s.run;
    this.rests = structuredClone(s.rests);
    this.captain = s.captain;
    this.captainCalls = s.captainCalls;
    this.proposed = s.plan;
    this.planProblems = s.planProblems;
    this.phase = s.phase === 'planning' ? 'idle' : s.phase;
    this.seq = s.seq;
    this.phones.list = structuredClone(s.phones ?? []);
    this.hired =this.tasks.length + s.members.length * 100;
  }

  /** Somebody heard more from the old main laptop than this one did. Without it their work would be lost. */
  private newer(s: { epoch: number; seq?: number }): boolean {
    const b = this.base;
    return !!b && s.epoch < this.epoch && this.run_ === b.run && this.phase !== 'planning' && (s.epoch > b.epoch || (s.epoch === b.epoch && (s.seq ?? 0) > b.seq));
  }

  /** Go on from there, but keep what this hub has done since. */
  private adopt(s: TeamState): void {
    const mine = new Map(this.tasks.map((t) => [t.id, t]));
    const [members, seq, version, phones] = [new Map(this.members), this.seq, this.ledger.version, this.phones.list];
    this.restore(s);
    for (const [id, m] of members) if (m.online || !this.members.has(id)) this.members.set(id, m);
    const over = (t: Task) => t.state === 'done' || t.state === 'merged';
    this.tasks = this.tasks.map((t) => {
      const own = mine.get(t.id);
      if (!own) return t;
      if (over(own)) return own;
      return !over(t) && own.lease > t.lease ? own : t;
    });
    this.seq = Math.max(seq, s.seq);
    this.ledger.version = this.brief.version = Math.max(version, s.ledger.version);
    this.phones.list = phones.length ? phones : this.phones.list;
    this.log('Another laptop knew more about the team. Going on from there');
    // Everybody says again what they are working on. Leases settle the rest.
    this.expect(['git', ...this.peers.values()]);
    for (const peer of this.peers.keys()) this.link.send(peer, { type: 'again' });
    this.mergeQueue = this.mergeQueue
      .then(() => this.learnFromGit())
      .catch((e) => this.log(`Could not look for work in git: ${(e as Error).message.slice(0, 160)}`))
      .then(() => {
        for (const t of this.tasks) if (t.state === 'done') this.enqueueMerge(t);
        this.arrived('git');
      });
    this.changed();
  }

  /** After a takeover nothing is handed out for a moment. Else a task could go to somebody while another laptop still works on it. */
  private expect(ids: string[]): void {
    clearTimeout(this.settling);
    this.expected = new Set(ids);
    this.settling = setTimeout(() => this.settled(), Math.min(3000, this.graceMs / 2));
  }

  private arrived(id: string): void {
    if (this.expected?.delete(id) && !this.expected.size) this.settled();
  }

  private settled(): void {
    clearTimeout(this.settling);
    this.expected = undefined;
    this.schedule();
  }

  /** Names this team in the history of the repository, where other teams may have left their work too. */
  private get badge() {
    return createHash('sha256').update(this.link.team).digest('hex').slice(0, 10);
  }

  private mark = (t: Task) => `Crew-Task: ${this.badge}/${this.run_}/${t.id}`;

  /** What the old main laptop did just before it died, and nobody heard of. Git knows. */
  private async learnFromGit(): Promise<void> {
    await git(this.repo, ['fetch', 'origin']);
    await this.learnPlan();
    await this.learnMerged();
  }

  /** The work may have started a moment before, so that no laptop has the list of tasks. */
  private async learnPlan(): Promise<void> {
    const at = (await git(this.repo, ['log', '-1', '--format=%H', '-F', `--grep=Crew-Plan: ${this.badge}/`, `origin/${this.integration}`])).trim();
    if (!at) return;
    const run = Number(/Crew-Plan: \w+\/(\d+)/.exec(await git(this.repo, ['log', '-1', '--format=%b', at]))?.[1]);
    if (!(run > this.run_)) return;
    const plan = JSON.parse(await git(this.repo, ['show', `${at}:.crew/plan.json`])) as Plan;
    if (validatePlan(plan).length) return;
    this.run_ = run;
    if (this.base) this.base.run = run;
    // Some may have been handed out already: the first number is taken.
    this.tasks = toTasks(plan, this.roster()).map((t) => ({ ...t, lease: 1, branch: this.branchOf(t.id, 1) }));
    this.ledger = { ...this.ledger, goal: this.goal, contracts: plan.contracts };
    this.proposed = undefined;
    this.planProblems = undefined;
    this.phase = 'running';
    this.log('Found the plan in git that the old main laptop had just started');
  }

  private async learnMerged(): Promise<void> {
    if (!this.tasks.some((t) => t.state !== 'merged')) return;
    const lines = new Set((await git(this.repo, ['log', '-n', '1000', '--format=%b', `origin/${this.integration}`])).split('\n'));
    for (const t of this.tasks) {
      if (t.state === 'merged' || !lines.has(this.mark(t))) continue;
      if (t.state === 'offered' || t.state === 'running') this.sendTo(t.assignee, { type: 'cancel', taskId: t.id, lease: t.lease, reason: 'It was merged already.' });
      Object.assign(t, { state: 'merged', repair: false, finishedAt: Date.now() });
      this.log(`${t.id} was merged already`);
    }
  }

  async start(): Promise<void> {
    await this.prepareRepo();
    if (this.o.resume) {
      await this.learnFromGit().catch((e) => this.log(`Could not look for work in git: ${(e as Error).message.slice(0, 160)}`));
      this.expect(this.o.resume.members.filter((m) => m.online && m.id !== this.o.gone).map((m) => m.id));
    }
    this.link.on('leave', (peer: string, ours?: boolean) => this.onLeave(peer, ours));
    this.link.on('message', (peer: string, m: AgentToHub) => {
      try {
        this.onMessage(peer, m);
      } catch (e) {
        this.say(`Could not handle a message: ${(e as Error).message}`);
      }
    });
    // Without our own connection nobody can be judged missing. Everyone says hello again after.
    this.link.on('up', () => {
      for (const m of this.members.values()) if (!m.online && m.id !== this.o.gone) m.awaySince = Date.now();
    });
    this.link.on('down', () => {
      this.emit('down');
      this.changed();
    });
    this.link.on('replaced', () => this.emit('replaced'));
    await this.link.open();
    this.ticker = setInterval(() => this.tick(), Math.min(2000, Math.max(50, this.graceMs / 4)));
    this.ticker.unref();
    for (const t of this.tasks) if (t.state === 'done') this.enqueueMerge(t);
    this.schedule();
  }

  private get graceMs() {
    return this.o.graceMs ?? 20_000;
  }

  private async prepareRepo(): Promise<void> {
    await startRemote(this.o.remote, this.o.teamName ?? 'New project');
    await ensureClone(this.o.remote, this.repo);
    if (!(await remoteBranchExists(this.repo, this.integration))) {
      const base = await defaultBranch(this.repo);
      await git(this.repo, ['checkout', '-B', this.integration, `origin/${base}`]);
      await git(this.repo, ['push', 'origin', `HEAD:refs/heads/${this.integration}`]);
    }
    await this.freshRepo();
  }

  private async freshRepo(): Promise<void> {
    await git(this.repo, ['fetch', 'origin']);
    await git(this.repo, ['checkout', '-f', '-B', this.integration, `origin/${this.integration}`]);
    await git(this.repo, ['clean', '-fdq']);
  }

  /** Commit files to the integration branch, trying again when someone else pushed first. */
  private async publish(files: Record<string, string>, message: string): Promise<void> {
    for (let n = 0; ; n++) {
      await this.freshRepo();
      await addFiles(this.repo, files);
      if (!(await git(this.repo, ['diff', '--cached', '--name-only'])).trim()) return;
      await commit(this.repo, message);
      try {
        await git(this.repo, ['push', 'origin', `HEAD:refs/heads/${this.integration}`]);
        return;
      } catch (e) {
        if (n >= 4 || !isRejected(e)) throw e;
      }
    }
  }

  /* ---------------------------------------------------------------- state for everyone */

  state(): TeamState {
    return {
      team: this.o.team,
      name: this.o.teamName ?? this.o.resume?.name ?? this.o.team,
      remote: this.o.remote,
      integration: this.integration,
      epoch: this.epoch,
      hub: this.o.self ?? '',
      owner: this.owner ?? '',
      relay: this.publicRelay,
      also: this.also.length ? this.also : undefined,
      via: this.via,
      internet: this.internet,
      ownerToken: this.link.ownerToken ?? this.o.ownerToken ?? '',
      phase: this.phase,
      goal: this.goal,
      run: this.run_,
      plan: this.proposed,
      planProblems: this.planProblems,
      captain: this.captain,
      captainCalls: this.captainCalls,
      captainBudget: this.budget,
      captainBusy: this.captainBusy,
      ledger: this.ledger,
      members: this.roster(),
      order: this.order(),
      rests: this.rests,
      tasks: this.tasks,
      phones: this.phones.list,
      seq: this.seq,
    };
  }

  roster(): MemberInfo[] {
    return [...this.members.values()].map(({ peer, ...m }) => m);
  }

  /** Who takes over next: the owner first, then by time of joining. */
  private order(): string[] {
    return [...this.members.values()].sort((a, b) => Number(b.id === this.owner) - Number(a.id === this.owner) || a.joinedAt - b.joinedAt).map((m) => m.id);
  }

  private get budget() {
    return this.o.captainBudget ?? 8;
  }

  private say(line: string): void {
    this.log(line);
    this.link.broadcast({ type: 'log', line });
    this.emit('log', line);
  }

  /** Something changed: refresh the brief and tell every laptop, at most a few times a second. */
  private briefNow(): { version: number; text: string } {
    return { version: this.brief.version, text: this.brief.text || renderBrief(this.ledger, this.tasks, this.roster()) };
  }

  private changed(): void {
    if (this.flush || this.closed) return;
    this.flush = setTimeout(() => this.tell(), 60);
  }

  private tell(): void {
    clearTimeout(this.flush);
    this.flush = undefined;
    if (this.closed) return;
    this.tellBrief();
    const s = this.state();
    const key = JSON.stringify({ ...s, seq: 0 });
    if (key === this.lastState) return;
    this.lastState = key;
    s.seq = ++this.seq;
    this.link.broadcast({ type: 'state', state: s });
    this.emit('update', s);
  }

  private tellBrief(): void {
    const text = renderBrief(this.ledger, this.tasks, this.roster());
    if (text === this.brief.text) return;
    this.ledger.version++;
    this.brief = { version: this.ledger.version, text };
    this.link.broadcast({ type: 'brief', ...this.brief });
  }

  /* ---------------------------------------------------------------- people come and go */

  private markAway(m: Member): void {
    if (!m.online) return;
    m.online = false;
    m.awaySince = Date.now();
    if (m.peer) this.peers.delete(m.peer);
    m.peer = undefined;
  }

  /** `ours`: it was this laptop's own connection that broke. */
  private onLeave(peer: string, ours = false): void {
    this.phones.onLeave(peer);
    this.asked.delete(peer);
    const m =this.members.get(this.peers.get(peer) ?? '');
    this.peers.delete(peer);
    if (!m || m.peer !== peer) return;
    this.markAway(m);
    if (!ours) this.say(`${m.name}'s laptop lost its connection`);
    this.changed();
  }

  private tick(): void {
    if (!this.link.sees) return;
    const now = Date.now();
    let again = false;
    for (const m of this.members.values()) {
      if (m.online || !m.awaySince || now - m.awaySince < this.graceMs) continue;
      m.awaySince = undefined;
      again = true;
      // Its unfinished tasks go back in the pool and are spread across the other laptops.
      const held = this.tasks.filter((t) => t.assignee === m.id && (t.state === 'offered' || t.state === 'running'));
      for (const t of held) this.release(t, `${t.id} moved off ${m.name}'s laptop${t.saved ? ' with its saved progress' : ''}`);
      if (!held.length) this.log(`${m.name}'s laptop is offline`);
      for (const [id, j] of this.jobs) if (j.member === m.id) (this.jobs.delete(id), j.done({ ok: false, error: 'its laptop left' }));
    }
    const rested = this.rests.length;
    this.rests = this.rests.filter((r) => r.until > now);
    if (this.rests.length !== rested) again = true;
    for (const [id, until] of this.cooling)
      if (until <= now) {
        this.cooling.delete(id);
        again = true;
      }
    const offerMs = this.o.offerMs ?? 180_000;
    for (const t of this.tasks) {
      if (t.state !== 'offered' || now - (t.offeredAt ?? now) < offerMs || !this.freeWorkers(t.assignee).length) continue;
      this.sendTo(t.assignee, { type: 'cancel', taskId: t.id, lease: t.lease, reason: 'Nobody answered, so another laptop takes it.' });
      this.release(t, `${t.id}: ${this.nameOf(t.assignee)} did not answer; asking someone else`);
      again = true;
    }
    if (again) this.schedule();
  }

  private onHello(peer: string, m: Extract<AgentToHub, { type: 'hello' }>): void {
    const id = String(m.member?.id ?? '');
    const refuse = (reason: string) => void this.link.send(peer, { type: 'refused', reason });
    if (!/^[\w-]{1,64}$/.test(id) || !checkText(m.pub, helloText(this.link.team, peer, id), m.sig)) return refuse('This laptop could not prove who it is. Install the newest Forge Crew on it.');
    // The first laptop with an id keeps it. Ids are no secret, so the key decides.
    const known = this.members.get(id)?.key ?? (id === this.o.self ? this.o.selfKey : undefined);
    if (known && known !== m.pub) {
      this.log(`Refused a laptop that calls itself ${this.nameOf(id)} but has another key`);
      return refuse('Another laptop already uses this identity in the team.');
    }
    // This laptop slept through a takeover: the member knows a newer hub.
    if (m.epoch > this.epoch) this.emit('outdated');
    if (this.newer(m) && !this.asked.has(peer)) {
      this.asked.add(peer);
      return void this.link.send(peer, { type: 'again', snapshot: true });
    }
    const before = this.members.get(m.member.id);
    if (before?.peer && before.peer !== peer) this.peers.delete(before.peer);
    const member: Member = { ...this.cleanHello(m.member), online: true, joinedAt: before?.joinedAt ?? Date.now(), key: m.pub, peer };
    // Workers hired for this run stay, even if the laptop's app was restarted.
    this.members.set(member.id, member);
    this.peers.set(peer, member.id);
    if (!this.owner) this.owner = member.id;
    if (!before) this.say(`${member.name} joined with ${member.providers.map((p) => PROVIDER_NAMES[p.id]).join(', ') || 'no AI tools'}`);
    else if (!before.online) this.say(`${member.name}'s laptop is back`);

    // Agree on who holds what. Leases settle it: an older one lost its task to someone else.
    for (const h of m.held) {
      const t = this.tasks.find((x) => x.id === h.taskId);
      if (t && t.lease === h.lease && t.assignee === member.id && (t.state === 'offered' || t.state === 'running')) {
        if (h.accepted) t.state = 'running';
      } else if (t && h.accepted && h.lease >= t.lease && (t.state === 'ready' || t.state === 'waiting') && !this.rescuing.has(t.id)) {
        // Nobody else has it yet, so it simply goes on where it is.
        Object.assign(t, { state: 'running', lease: h.lease, branch: this.branchOf(t.id, h.lease), assignee: member.id, worker: h.workerId, provider: member.workers.find((w) => w.id === h.workerId)?.provider ?? t.provider, startedAt: t.startedAt ?? Date.now() });
        this.log(`${t.id} goes on at ${member.name}'s laptop`);
      } else this.link.send(peer, { type: 'cancel', taskId: h.taskId, lease: h.lease, reason: 'Another laptop took this over.' });
    }
    for (const t of this.tasks)
      if (t.assignee === member.id && (t.state === 'offered' || t.state === 'running') && !m.held.some((h) => h.taskId === t.id && h.lease === t.lease)) this.release(t, `${t.id} was dropped by ${member.name}'s laptop`);

    for (const w of member.workers) {
      const twin = [...this.members.values()].some((x) => x.id !== member.id && x.workers.some((y) => y.name.toLowerCase() === w.name.toLowerCase()));
      if (!twin) continue;
      w.name = pickName(w.id, this.workerNames());
      this.link.send(peer, { type: 'hire', worker: { ...w } });
    }
    this.autoCaptain();
    this.link.send(peer, { type: 'welcome', you: member.name, state: this.state(), brief: this.briefNow(), history: this.history });
    this.phones.setAccess(member.id, m.phone);
    this.arrived(member.id);
    this.schedule();
  }

  /** Two people called Asha become "Asha" and "Asha 2", so names can be used as addresses. */
  private cleanHello(h: MemberHello): MemberHello {
    const base = String(h.name || 'Member').trim().slice(0, 40);
    const taken = new Set([...this.members.values()].filter((m) => m.id !== h.id).map((m) => m.name.toLowerCase()));
    for (const w of ['all', 'captain', 'human']) taken.add(w);
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    const known = new Map((this.members.get(h.id)?.workers ?? []).map((w) => [w.id, w.name]));
    return { ...h, name, workers: h.workers.filter((w) => String(w.id).startsWith(`${h.id}:`)).map((w) => ({ ...w, name: known.get(w.id) ?? w.name })) };
  }

  private workerNames = () => [...this.members.values()].flatMap((m) => m.workers.map((w) => w.name));

  /** Until someone chooses: the owner's best tool, else anyone's. */
  private autoCaptain(): void {
    if (this.captain) return;
    const ms = this.order().map((id) => this.members.get(id)!);
    for (const m of ms)
      for (const id of CAPTAIN_ORDER) {
        const p = m.providers.find((x) => x.id === id);
        if (p) return void (this.captain = { member: m.id, provider: p.id, model: p.model });
      }
  }

  private nameOf = (id?: string) => this.members.get(id ?? '')?.name ?? 'a laptop that left';

  private sendTo(memberId: string | undefined, msg: Parameters<HubLinks['send']>[1]): void {
    const peer = this.members.get(memberId ?? '')?.peer;
    if (peer) this.link.send(peer, msg);
  }

  /* ---------------------------------------------------------------- the Captain */

  setCaptain(c: CaptainRef): void {
    const m = this.members.get(c.member);
    if (!m?.providers.some((p) => p.id === c.provider)) throw new Error('That laptop does not have that AI tool.');
    this.captain = { member: c.member, provider: c.provider, model: c.model || undefined, effort: c.effort || undefined };
    this.say(`${m.name}'s ${PROVIDER_NAMES[c.provider]}${c.model || c.effort ? ` (${[c.model, c.effort && `${c.effort} effort`].filter(Boolean).join(', ')})` : ''} is the Captain`);
    this.changed();
  }

  /** The chosen Captain, then other tools on the same laptop, then everyone else's. */
  captainLine(): CaptainRef[] {
    const line: CaptainRef[] = [];
    const add = (m: Member | undefined, provider: ProviderId, model?: string, effort?: string) => {
      if (!m?.online || this.isResting(m.id, provider) || line.some((c) => c.member === m.id && c.provider === provider)) return;
      line.push({ member: m.id, provider, model, effort });
    };
    const first = this.members.get(this.captain?.member ?? '');
    if (this.captain) add(first, this.captain.provider, this.captain.model, this.captain.effort);
    const others = [...this.members.values()].filter((m) => m !== first);
    for (const m of [...(first ? [first] : []), ...others]) for (const id of CAPTAIN_ORDER) {
      const p = m.providers.find((x) => x.id === id);
      if (p) add(m, p.id, p.model);
    }
    return line;
  }

  private async askCaptain(kind: CaptainJob['kind'], prompt: string, schema: object, askedBy?: string): Promise<unknown> {
    const failed: string[] = [];
    try {
      for (const c of this.captainLine()) {
        const label = `${this.nameOf(c.member)}'s ${PROVIDER_NAMES[c.provider]}`;
        if (failed.length) this.say(`${label} steps in as Captain for this`);
        this.captainCalls++;
        this.captainBusy = { kind: kind, ...c };
        this.changed();
        const r = await this.sendJob(c, kind, prompt, schema, askedBy);
        if (r.ok) return r.output;
        if (r.stop) throw new Error('Stopped.');
        failed.push(`${label}: ${r.error}`);
        this.say(`${label} could not ${kind === 'plan' ? 'plan' : 'answer'}: ${r.error}`);
      }
    } finally {
      this.captainBusy = undefined;
      this.changed();
    }
    const back = this.nextBack();
    throw new Error(failed.length ? `No AI tool on the team could do it. ${failed.join('. ')}` : back ? `Every AI tool on the team is resting. The next one is back at ${new Date(back).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : 'No laptop with an AI tool is online.');
  }

  /** This hub sent that Captain call and still waits for its result. */
  issued = (jobId: string) => this.jobs.has(jobId);

  private nextBack = () => (this.rests.length ? Math.min(...this.rests.map((r) => r.until)) : undefined);

  private sendJob(c: CaptainRef, kind: CaptainJob['kind'], prompt: string, schema: object, askedBy?: string): Promise<JobOutcome> {
    const jobId = newId();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.jobs.delete(jobId);
        this.sendTo(c.member, { type: 'job-cancel', jobId });
        resolve({ ok: false, error: 'no answer in time' });
      }, this.o.jobTimeoutMs ?? (kind === 'plan' ? 15 : 5) * 60_000);
      this.jobs.set(jobId, {
        member: c.member,
        done: (r) => {
          clearTimeout(timer);
          if (!r.ok && r.limited) this.rest(c.member, c.provider, r.until);
          resolve(r);
        },
      });
      this.sendTo(c.member, { type: 'job', job: { jobId, kind, provider: c.provider, model: c.model, effort: c.effort, prompt, schema, askedBy } });
    });
  }

  /** One Captain call, and one more only if its plan breaks a rule. */
  async plan(goal: string, by?: string, comment?: string): Promise<{ plan: Plan; problems: string[] }> {
    if (!goal.trim()) throw new Error('Type what you want to build first.');
    if (this.phase === 'planning') throw new Error('The Captain is already planning.');
    if (this.phase === 'running' || this.phase === 'paused') throw new Error('Work is still running. Stop it before planning something new.');
    const previous = comment ? this.proposed : undefined;
    const back = this.phase;
    this.phase = 'planning';
    this.goal = goal.trim();
    this.captainCalls = 0;
    this.changed();
    try {
      await this.freshRepo();
      const map = await repoMap(this.repo);
      const here = this.roster().filter((m) => m.online);
      const workers = here.reduce((n, m) => n + m.workers.length, 0);
      const prompt = planPrompt({ goal: this.goal, repoMap: map, workers, roster: rosterLines(here, (m, p) => this.isResting(m, p)), brief: this.run_ ? this.brief.text : undefined, comment, previous });
      let plan = normalizePlan(await this.askCaptain('plan', prompt, PLAN_SCHEMA, by));
      let problems = validatePlan(plan, map.split('\n'));
      if (problems.length) {
        this.say('The plan broke a rule. Asking the Captain to fix it');
        plan = normalizePlan(await this.askCaptain('plan', `${prompt}\n\nYour previous plan:\n${JSON.stringify(plan)}\n\nIt had these problems. Fix them:\n- ${problems.join('\n- ')}`, PLAN_SCHEMA, by));
        problems = validatePlan(plan, map.split('\n'));
      }
      this.proposed = plan;
      this.planProblems = problems;
      this.phase = 'review';
      this.changed();
      return { plan, problems };
    } catch (e) {
      this.phase = back === 'review' && this.proposed ? 'review' : this.tasks.length ? 'finished' : 'idle';
      this.changed();
      throw e;
    }
  }

  /** Put the contracts on the integration branch and start handing out tasks. */
  async run(plan: Plan): Promise<void> {
    const problems = validatePlan(plan);
    if (problems.length) throw new Error(problems.join(' '));
    if (this.phase === 'running' || this.starting) throw new Error('Work is already running.');
    // The number counts from the moment everybody can know the plan. Whoever has an older one looks for it in git.
    const run = this.run_ + 1;
    const tasks = toTasks(plan, this.roster());
    for (const t of tasks) t.branch = this.branchOf(t.id, 1, run);
    // Decisions and finished work of earlier goals stay in the shared context.
    const ledger: Ledger = { ...this.ledger, goal: this.goal, contracts: plan.contracts };
    this.starting = true;
    try {
      await this.publish({ 'CREW_CONTRACTS.md': plan.contracts.trim() + '\n', '.crew/plan.json': JSON.stringify(plan, null, 2) + '\n', '.crew/brief.md': renderBrief(ledger, tasks, this.roster()) + '\n' }, `crew: contracts and plan\n\nCrew-Plan: ${this.badge}/${run}`);
    } finally {
      this.starting = false;
    }
    this.run_ = run;
    this.ledger = ledger;
    this.tasks = tasks;
    this.proposed = undefined;
    this.planProblems = undefined;
    this.requested = 0;
    this.phase = 'running';
    for (const h of plan.hires ?? []) {
      const m = findMember(this.roster(), h.member);
      const p = m?.providers.find((x) => x.id === h.provider);
      if (m && p) this.hire(this.members.get(m.id)!, p.id, h.model, h.role);
    }
    this.say(`Work started: ${tasks.length} tasks`);
    // Everybody has the list before anybody has work. If this laptop dies now, the others can go on.
    this.tell();
    this.schedule();
  }

  private branchOf = (id: string, lease: number, run = this.run_) => `crew/${run > 1 ? `g${run}-` : ''}${id}${lease > 1 ? `-r${lease}` : ''}`;

  /* ---------------------------------------------------------------- who works */

  private isResting = (member: string, provider: ProviderId) => this.rests.some((r) => r.member === member && r.provider === provider && r.until > Date.now());

  private rest(member: string, provider: ProviderId, until?: number): void {
    this.rests = this.rests.filter((r) => !(r.member === member && r.provider === provider));
    this.rests.push({ member, provider, until: until && until > Date.now() ? until : Date.now() + DEFAULT_REST_MS });
  }

  private holds = (memberId: string) => this.tasks.filter((t) => t.assignee === memberId && (t.state === 'offered' || t.state === 'running'));

  private freeWorkers(except?: string): { m: Member; w: WorkerSpec }[] {
    const out: { m: Member; w: WorkerSpec }[] = [];
    for (const m of this.members.values()) {
      if (!m.online || m.id === except) continue;
      const held = this.holds(m.id);
      if (held.length >= Math.max(1, m.maxWorkers)) continue;
      for (const w of m.workers) if (!held.some((t) => t.worker === w.id) && !this.cooling.has(w.id) && !this.isResting(m.id, w.provider)) out.push({ m, w });
    }
    return out;
  }

  /** Add a worker for this run, within the limit that laptop's person set. */
  private hire(m: Member, provider: ProviderId, model?: string, role?: string): WorkerSpec | undefined {
    if (!m.online || m.workers.length >= m.maxWorkers || this.isResting(m.id, provider)) return undefined;
    const id = `${m.id}:h${this.run_}-${++this.hired}`;
    const w: WorkerSpec = { id, name: pickName(id, this.workerNames()), provider, model: model || undefined, role: role?.slice(0, 40), auto: true };
    m.workers.push(w);
    this.sendTo(m.id, { type: 'hire', worker: w });
    this.say(`Hired ${w.name} on ${m.name}'s laptop: ${PROVIDER_NAMES[provider]}${w.role ? `, ${w.role}` : ''}`);
    return w;
  }

  private score(t: Task, m: Member, w: WorkerSpec): number {
    let s = -2 * this.holds(m.id).length;
    // Between equals, whoever did less so far: it spreads the use of everyone's allowance.
    s -= 0.2 * this.tasks.filter((x) => x.assignee === m.id && (x.state === 'done' || x.state === 'merged')).length;
    if (t.wants?.member === m.id) s += 4;
    if (t.wants?.provider === w.provider) s += 3;
    if (t.wants?.model && t.wants.model === w.model) s += 1;
    if (t.role && w.role) s += t.role.toLowerCase() === w.role.toLowerCase() ? 2 : -1;
    if (t.failedOn === w.id) s -= 6;
    return s;
  }

  /** The laptop or worker a person chose, as long as it could still do the task. */
  private chosen(t: Task): { member: string; worker?: string } | undefined {
    const m = this.members.get(t.wants?.member ?? '');
    if (!t.wants?.wait || !m?.online || t.declined?.includes(m.id)) return undefined;
    const w = m.workers.find((x) => x.id === t.wants?.worker && !this.isResting(m.id, x.provider));
    return w || m.providers.some((p) => !this.isResting(m.id, p.id)) ? { member: m.id, worker: w?.id } : undefined;
  }

  private best(t: Task): { m: Member; w: WorkerSpec } | undefined {
    const choice = this.chosen(t);
    const allowed = (m: Member) => !t.declined?.includes(m.id) && (!choice || m.id === choice.member);
    if (choice?.worker) return this.freeWorkers().find((x) => x.w.id === choice.worker);
    const free = this.freeWorkers().filter((x) => allowed(x.m)).sort((a, b) => this.score(t, b.m, b.w) - this.score(t, a.m, a.w));
    if (free.length) return free[0];
    const hosts = [...this.members.values()].filter((m) => m.online && allowed(m) && m.workers.length < m.maxWorkers && this.holds(m.id).length < m.maxWorkers);
    const options = hosts.flatMap((m) => m.providers.filter((p) => !this.isResting(m.id, p.id)).map((p, i) => ({ m, p, s: this.score(t, m, { id: '', name: '', provider: p.id }) - i * 0.1 })));
    const pick = options.sort((a, b) => b.s - a.s)[0];
    if (!pick) return undefined;
    const w = this.hire(pick.m, pick.p.id, t.wants?.provider === pick.p.id ? t.wants.model : undefined, t.role);
    return w && { m: pick.m, w };
  }

  /** Unlock tasks, close divided ones, hand out what is ready, notice the end. */
  schedule(): void {
    if (this.closed) return;
    const merged = new Set(this.tasks.filter((t) => t.state === 'merged').map((t) => t.id));
    for (const t of this.tasks) {
      if (t.state !== 'split') continue;
      const parts = this.tasks.filter((p) => p.parent === t.id);
      if (parts.every((p) => p.state === 'merged')) {
        t.state = 'merged';
        t.finishedAt = Date.now();
        merged.add(t.id);
      } else if (isOver(parts)) {
        t.state = 'failed';
        t.error = `Some of its parts did not finish: ${parts.filter((p) => p.state !== 'merged').map((p) => p.id).join(', ')}`;
      }
    }
    for (const t of this.tasks) if (t.state === 'waiting' && t.dependsOn.every((d) => merged.has(d))) t.state = 'ready';

    const able = [...this.members.values()].filter((m) => m.online && m.providers.length);
    for (const t of this.tasks)
      if (t.state === 'ready' && t.declined?.length && able.length && able.every((m) => t.declined!.includes(m.id))) {
        t.state = 'failed';
        t.error = 'Everyone online declined it or stopped it. Press Retry to ask again.';
        this.say(`${t.id}: ${t.error}`);
      }

    if (this.phase === 'running' && this.link.ready && !this.frozen && !this.expected) {
      const weight = new Map(this.tasks.map((t) => [t.id, this.dependents(t.id).size]));
      const ready = this.tasks.filter((t) => t.state === 'ready' && !this.rescuing.has(t.id)).sort((a, b) => weight.get(b.id)! - weight.get(a.id)!);
      let told = false;
      for (const t of ready) {
        const x = this.best(t);
        if (!x) continue;
        // First the brief, then the work: a fast laptop starts before the next update would reach it.
        if (!told) this.tellBrief();
        told = true;
        this.offer(t, x.m, x.w);
      }
      this.checkEnd();
    }
    this.changed();
  }

  private dependents(id: string): Set<string> {
    const seen = new Set<string>();
    const walk = (x: string) => {
      for (const t of this.tasks)
        if (t.dependsOn.includes(x) && !seen.has(t.id)) {
          seen.add(t.id);
          walk(t.id);
        }
    };
    walk(id);
    return seen;
  }

  private offer(t: Task, m: Member, w: WorkerSpec): void {
    t.lease++;
    t.branch = this.branchOf(t.id, t.lease);
    t.state = 'offered';
    t.offeredAt = Date.now();
    t.assignee = m.id;
    t.worker = w.id;
    t.provider = w.provider;
    t.model = w.model ?? (t.wants?.provider === w.provider ? t.wants.model : undefined) ?? m.providers.find((p) => p.id === w.provider)?.model;
    t.saved = false;
    this.sendTo(m.id, { type: 'offer', task: t, workerId: w.id });
  }

  /** Put a task back in the pool, keeping whatever progress was saved. */
  private release(t: Task, why: string): void {
    if (t.saved) t.from = t.branch;
    t.saved = false;
    t.state = 'ready';
    t.assignee = undefined;
    t.worker = undefined;
    this.say(why);
  }

  private checkEnd(): void {
    const active = this.tasks.some((t) => ['ready', 'offered', 'running', 'done', 'split'].includes(t.state)) || this.rescuing.size > 0;
    if (!this.tasks.length || active) return;
    this.phase = 'finished';
    const n = (s: Task['state']) => this.tasks.filter((t) => t.state === s && !this.tasks.some((p) => p.parent === t.id)).length;
    const blocked = n('waiting');
    this.say(`Finished: ${n('merged')} merged${n('failed') ? `, ${n('failed')} failed` : ''}${n('cancelled') ? `, ${n('cancelled')} cancelled` : ''}${blocked ? `, ${blocked} blocked` : ''}`);
    for (const m of this.members.values()) {
      for (const w of m.workers.filter((x) => x.auto)) this.sendTo(m.id, { type: 'dismiss', workerId: w.id });
      m.workers = m.workers.filter((x) => !x.auto);
    }
    this.emit('finished', this.tasks);
  }

  /* ---------------------------------------------------------------- reports from laptops */

  private onMessage(peer: string, m: AgentToHub): void {
    if (m.type === 'hello') return this.onHello(peer, m);
    if (m.type === 'snapshot') {
      if (this.asked.has(peer) && m.state?.team === this.o.team && this.newer(m.state) && m.state.run >= this.run_) this.adopt(m.state);
      return;
    }
    if (this.phones.onMessage(peer, m)) return;
    const from = this.members.get(this.peers.get(peer) ?? '');
    if (!from) return;
    const held = (taskId: string, lease: number) => this.tasks.find((t) => t.id === taskId && t.lease === lease && t.assignee === from.id && (t.state === 'offered' || t.state === 'running'));

    switch (m.type) {
      case 'profile': {
        const auto = from.workers.filter((w) => w.auto && !m.member.workers.some((x) => x.id === w.id));
        const clean = this.cleanHello({ ...m.member, id: from.id });
        Object.assign(from, clean, { workers: [...clean.workers, ...auto] });
        this.phones.setAccess(from.id, m.phone);
        this.autoCaptain();
        return this.schedule();
      }
      case 'phone-result':
      case 'phone-news':
        return this.phones.fromLaptop(from.id, m);
      case 'accept': {
        const t = held(m.taskId, m.lease);
        if (!t) return void this.link.send(peer, { type: 'cancel', taskId: m.taskId, lease: m.lease, reason: 'Another laptop took this over.' });
        t.state = 'running';
        t.startedAt = Date.now();
        return this.changed();
      }
      case 'decline': {
        const t = held(m.taskId, m.lease);
        if (!t) return;
        if (m.busy && t.worker) this.cooling.set(t.worker, Date.now() + 2500);
        if (!m.busy) t.declined = [...(t.declined ?? []), from.id];
        this.release(t, `${from.name}'s laptop ${m.busy ? 'cannot take' : 'declined'} ${t.id}${m.reason ? `: ${m.reason}` : ''}`);
        return this.schedule();
      }
      case 'activity':
        if (m.worker !== 'Captain' && !from.workers.some((w) => w.id === m.worker)) return;
        this.link.broadcast({ type: 'activity', member: from.id, worker: m.worker, taskId: m.taskId, a: m.a });
        this.emit('activity', from.id, m.worker, m.taskId, m.a);
        return;
      case 'saved': {
        const t = held(m.taskId, m.lease);
        if (t) t.saved = true;
        return this.changed();
      }
      case 'split':
        return this.onSplit(from, m);
      case 'result': {
        const t = held(m.taskId, m.lease);
        if (t) this.onResult(from, t, m);
        else this.changed(); // the reply tells that laptop its report is no longer needed
        return;
      }
      case 'rest':
        this.rest(from.id, m.provider, m.until);
        return this.schedule();
      case 'job-result': {
        const j = this.jobs.get(m.jobId);
        this.jobs.delete(m.jobId);
        j?.done(m.ok ? { ok: true, output: m.output } : { ok: false, error: m.error ?? 'failed', limited: m.limited, until: m.until });
        return;
      }
      case 'msg':
        return void this.route(m.draft, from);
      case 'decide': {
        const by = this.speaker(m.by, from);
        addEntry(this.ledger, { kind: 'decision', by: by.name, text: m.text, taskId: m.taskId });
        this.say(`Decision by ${by.name}: ${m.text.slice(0, 160)}`);
        // Workers in the middle of a task got the brief before this, so they also hear it.
        this.post(by, 'all', `Decision: ${m.text}`, { taskId: m.taskId });
        return this.changed();
      }
      case 'request-task':
        if (++this.requested > MAX_REQUESTED) return this.post({ role: 'system', name: 'Hub' }, 'human', `${m.by.name} asks for another task, but the limit for this goal is reached: ${m.task.title}`);
        return this.addTask(m.task, m.by.name);
      case 'command':
        // The new state goes first, so whoever gave the command already sees its effect.
        this.command(from.id, m.command).then(
          () => (this.tell(), this.link.send(peer, { type: 'command-result', id: m.id, ok: true })),
          (e) => (this.tell(), this.link.send(peer, { type: 'command-result', id: m.id, ok: false, error: String((e as Error).message ?? e) })),
        );
    }
  }

  private onSplit(from: Member, m: Extract<AgentToHub, { type: 'split' }>): void {
    const t = this.tasks.find((x) => x.id === m.taskId && x.lease === m.lease && x.assignee === from.id && x.state === 'running');
    if (!t) return;
    const ids = new Map(m.parts.map((p) => [p.id, `${t.id}-${p.id}`]));
    t.state = 'split';
    const at = this.tasks.indexOf(t);
    this.tasks.splice(
      at + 1,
      0,
      ...m.parts.map((p) => newTask({ id: ids.get(p.id)!, title: p.title, prompt: p.prompt, owns: p.owns, dependsOn: p.dependsOn.map((d) => ids.get(d)!).filter(Boolean), parent: t.id, role: t.role, wants: { member: from.id }, branch: this.branchOf(ids.get(p.id)!, 1) })),
    );
    this.say(`${from.name}'s laptop divided ${t.id} into ${m.parts.length} parts`);
    this.schedule();
  }

  private onResult(from: Member, t: Task, m: ResultMessage): void {
    t.summary = m.summary.slice(0, 800);
    t.tokens = (t.tokens ?? 0) + (m.tokens ?? 0);
    if (m.saved) t.saved = true;
    if (m.reverted?.length) this.say(`${t.title}: threw away changes outside its files: ${m.reverted.slice(0, 5).join(', ')}`);
    if (m.ok) {
      t.error = undefined;
      t.commit = m.commit;
      if (m.commit) {
        t.state = 'done';
        this.enqueueMerge(t);
      } else {
        // A check that found nothing to change.
        t.state = 'merged';
        t.finishedAt = Date.now();
        addEntry(this.ledger, { kind: 'done', by: from.name, taskId: t.id, text: t.summary || 'Checked; nothing to change.' });
        this.say(`${t.id} is done; nothing had to change`);
      }
    } else if (m.stopped) {
      if (!m.leaving) t.declined = [...(t.declined ?? []), from.id];
      else if (t.worker) this.cooling.set(t.worker, Date.now() + 10_000);
      this.release(t, m.leaving ? `${from.name} is leaving; ${t.id} goes to someone else${t.saved ? ' with its saved progress' : ''}` : `${from.name} stopped ${t.id}`);
    } else if (m.limited) {
      // A usage limit is not the task's fault: rest that tool and hand the task on at once.
      const p = m.provider ?? t.provider;
      if (p) this.rest(from.id, p, m.until);
      this.release(t, `${from.name}'s ${p ? PROVIDER_NAMES[p] : 'AI tool'} reached its limit on ${t.id}; handing it on${t.saved ? ' with its saved progress' : ''}`);
    } else {
      t.attempts++;
      t.error = m.error?.slice(0, 600) ?? 'unknown error';
      t.failedOn = t.worker;
      if (t.wants) t.wants.wait = false; // anyone may try it now
      this.release(t, `${t.id} failed: ${t.error}`);
      if (t.attempts >= 2) void this.rescue(t);
    }
    this.schedule();
  }

  /** Two failures: let the Captain rewrite the instructions once. */
  private async rescue(t: Task): Promise<void> {
    const giveUp = (why: string) => {
      t.state = 'failed';
      t.error = why;
      addEntry(this.ledger, { kind: 'failed', by: 'Hub', taskId: t.id, text: why });
      this.say(`${t.id} is given up: ${why}`);
    };
    if (t.rescued || this.captainCalls >= this.budget) return giveUp(t.error ?? 'It failed twice.');
    this.rescuing.add(t.id);
    try {
      const r = (await this.askCaptain('rescue', rescuePrompt(t, this.brief.text), RESCUE_SCHEMA)) as { giveUp?: boolean; prompt?: string };
      if (t.state !== 'ready') return;
      if (r?.giveUp || !r?.prompt?.trim()) return giveUp(t.error ?? 'It failed twice.');
      t.prompt = r.prompt.trim();
      t.rescued = true;
      t.attempts = 0;
      this.say(`The Captain rewrote ${t.id} for another try`);
    } catch {
      if (t.state === 'ready') giveUp(t.error ?? 'It failed twice.');
    } finally {
      this.rescuing.delete(t.id);
      this.schedule();
    }
  }

  /* ---------------------------------------------------------------- merging */

  private enqueueMerge(t: Task): void {
    if (this.queued.has(t.id)) return;
    this.queued.add(t.id);
    this.mergeQueue = this.mergeQueue
      .then(() => this.mergeTask(t))
      .catch((e) => {
        this.queued.delete(t.id);
        if (this.closed || t.state !== 'done') return;
        if (isNetworkError(e)) {
          this.log(`Cannot reach the git server; will merge ${t.id} later`);
          setTimeout(() => !this.closed && t.state === 'done' && this.enqueueMerge(t), this.o.retryMs ?? 5000).unref();
          return;
        }
        t.state = 'failed';
        t.error = `It could not be merged: ${(e as Error).message}`.slice(0, 600);
        this.say(`${t.id}: ${t.error}`);
        this.schedule();
      })
      .then(() => void this.queued.delete(t.id));
  }

  private async mergeTask(t: Task): Promise<void> {
    if (this.closed || t.state !== 'done') return;
    for (let n = 0; ; n++) {
      if (this.o.stillMine && !(await this.o.stillMine())) return; // another hub merges it
      await this.freshRepo();
      const by = this.nameOf(t.assignee);
      const note = (await git(this.repo, ['show', `origin/${t.branch}:.crew/notes/${t.id}.md`], true)).trim();
      // The brief of the merge commit already knows about this task.
      const ledger = structuredClone(this.ledger);
      addEntry(ledger, { kind: 'done', by, taskId: t.id, text: note || t.summary || t.title });
      const brief = renderBrief(ledger, this.tasks.map((x) => (x === t ? { ...x, state: 'merged' as const } : x)), this.roster());
      if (!(await merge(this.repo, `origin/${t.branch}`, `crew: merge ${t.id} (${t.title})\n\n${this.mark(t)}`, { '.crew/brief.md': brief + '\n' }))) return this.onConflict(t);
      try {
        await git(this.repo, ['push', 'origin', `HEAD:refs/heads/${this.integration}`]);
      } catch (e) {
        if (n < 4 && isRejected(e)) continue;
        throw e;
      }
      if (this.closed) return;
      addEntry(this.ledger, { kind: 'done', by, taskId: t.id, text: note || t.summary || t.title });
      t.state = 'merged';
      t.repair = false;
      t.finishedAt = Date.now();
      this.say(`Merged ${t.id} by ${by}`);
      return this.schedule();
    }
  }

  /** The laptop that made the change repairs it; if it left, another one can. */
  private onConflict(t: Task): void {
    t.conflicts++;
    if (t.conflicts > 2) {
      t.state = 'failed';
      t.error = 'Its merge conflicts were not resolved after two tries.';
      this.say(`${t.id}: ${t.error}`);
    } else {
      t.repair = true;
      t.from = t.branch;
      t.wants = { ...t.wants, member: t.assignee };
      t.saved = false;
      t.state = 'ready';
      this.say(`${t.id} conflicts with merged work; ${this.nameOf(t.assignee)}'s laptop will fix it`);
    }
    this.schedule();
  }

  /* ---------------------------------------------------------------- messages */

  private post(from: Party, to: string, text: string, extra: Partial<Message> = {}, deliverTo?: { member: string; worker?: string }): void {
    const id = extra.id ?? newId();
    const m: Message = { id, at: Date.now(), from, to, kind: 'note', text, thread: id, hops: 0, ...extra };
    this.history.push(m);
    if (this.history.length > HISTORY) this.history.splice(0, this.history.length - HISTORY);
    this.link.broadcast({ type: 'msg', message: m, deliverTo });
    this.emit('message', m, deliverTo);
  }

  private findWorker(name: string): { m: Member; w: WorkerSpec } | undefined {
    const [who, where] = name.toLowerCase().split('@').map((s) => s.trim());
    const found = [...this.members.values()].flatMap((m) => m.workers.map((w) => ({ m, w }))).filter((x) => x.w.name.toLowerCase() === who && (!where || x.m.name.toLowerCase() === where));
    if (found.length) return found.find((x) => this.tasks.some((t) => t.worker === x.w.id && t.state === 'running')) ?? found[0];
    const t = this.tasks.find((x) => x.id === who && x.state === 'running');
    const m = this.members.get(t?.assignee ?? '');
    const w = m?.workers.find((x) => x.id === t?.worker);
    return m && w ? { m, w } : undefined;
  }

  /** Who really speaks: one of the sender's own workers, or its person. Never somebody else. */
  private speaker(said: Party | undefined, sender: Member): Party {
    if (said?.role !== 'worker') return { role: 'human', name: sender.name, member: sender.id };
    const w = sender.workers.find((x) => x.id === said.worker);
    return { role: 'worker', name: w?.name ?? `a worker of ${sender.name}`, member: sender.id, worker: w?.id };
  }

  private async route(d: MessageDraft, sender: Member): Promise<void> {
    const from = this.speaker(d.from, sender);
    const text = d.text.trim().slice(0, 4000);
    if (!text) return;
    const origin = d.replyTo ? this.history.find((m) => m.id === d.replyTo) : undefined;
    const id = d.id && !this.history.some((m) => m.id === d.id) ? d.id : newId();
    const base: Partial<Message> = { id, kind: origin ? 'answer' : d.kind, replyTo: origin?.id, thread: origin?.thread ?? id, hops: (origin?.hops ?? -1) + 1, taskId: d.taskId };
    const toHuman = (note = '') => this.post(from, 'human', text + note, base, { member: sender.id });

    // Two agents must not talk forever: after a few replies a person decides.
    if (base.hops! > MAX_HOPS && from.role === 'worker') return toHuman(`\n(This exchange went back and forth ${MAX_HOPS} times, so it comes to you.)`);

    if (origin?.from.worker) {
      const target = this.members.get(origin.from.member ?? '');
      return this.post(from, origin.from.name, text, base, target && { member: target.id, worker: origin.from.worker });
    }
    if (origin?.from.role === 'human') return this.post(from, origin.from.name, text, base, origin.from.member ? { member: origin.from.member } : undefined);

    const to = d.to.trim();
    const key = to.toLowerCase();
    if (key === 'all' || key === 'team' || key === 'everyone') return this.post(from, 'all', text, base);
    if (key === 'human') return toHuman();
    if (key === 'captain') {
      this.post(from, 'captain', text, base);
      return this.captainAnswers(id, text, from, d.taskId);
    }
    const worker = this.findWorker(to);
    if (worker) {
      this.post(from, worker.w.name, text, base, { member: worker.m.id, worker: worker.w.id });
      const awake = this.tasks.some((t) => t.worker === worker.w.id && t.state === 'running');
      if (d.kind === 'ask' && !awake) await this.captainAnswers(id, text, from, d.taskId);
      return;
    }
    const person = findMember(this.roster(), to);
    if (person) return this.post(from, person.name, text, base, { member: person.id });
    this.post(from, to, text, base);
    this.post({ role: 'system', name: 'Hub' }, from.name, `Nobody is called "${to}". Names: ${['captain', 'human', 'all', ...this.workerNames(), ...this.roster().map((m) => m.name)].join(', ')}.`, { kind: 'answer', replyTo: id, thread: base.thread, hops: base.hops! + 1 }, { member: sender.id, worker: from.worker });
  }

  /** Answer from the shared context, so nobody waits for someone who is not there. */
  private async captainAnswers(askId: string, question: string, asker: Party, taskId?: string): Promise<void> {
    const ask = this.history.find((m) => m.id === askId);
    const reply = (from: Party, text: string) => this.post(from, asker.name, text, { kind: 'answer', replyTo: askId, thread: ask?.thread ?? askId, hops: (ask?.hops ?? 0) + 1, taskId }, asker.member ? { member: asker.member, worker: asker.worker } : undefined);
    if (this.captainCalls >= this.budget) return this.post(asker, 'human', question, { replyTo: undefined, kind: 'ask', thread: ask?.thread, hops: ask?.hops ?? 0, taskId }, asker.member ? { member: asker.member } : undefined);
    try {
      const r = (await this.askCaptain('answer', answerPrompt(question, asker.name, this.brief.text, this.tasks.find((t) => t.id === taskId)), ANSWER_SCHEMA, asker.role === 'human' ? asker.member : undefined)) as { answer?: string };
      const answer = String(r?.answer ?? '').trim();
      if (!answer) throw new Error('The Captain gave no answer.');
      reply({ role: 'captain', name: 'Captain' }, answer);
      addEntry(this.ledger, { kind: 'answer', by: 'Captain', text: `${question.slice(0, 200)} ${answer.slice(0, 500)}`, taskId });
      this.changed();
    } catch (e) {
      reply({ role: 'system', name: 'Hub' }, `The Captain could not answer: ${(e as Error).message}`);
    }
  }

  /* ---------------------------------------------------------------- what people can do */

  private addTask(t: { title: string; prompt: string; owns: string[]; dependsOn?: string[]; role?: string }, by: string, wants?: Task['wants']): void {
    let id = t.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'task';
    for (let n = 2; this.tasks.some((x) => x.id === id); n++) id = `${id.replace(/-\d+$/, '')}-${n}`;
    const owns = t.owns.map((g) => g.trim().replace(/^\.\//, '')).filter(Boolean);
    const problems = validatePlan({ contracts: '', tasks: [{ id, title: t.title, prompt: t.prompt, owns, dependsOn: [] }] });
    if (problems.length) throw new Error(problems.join(' '));
    // It waits for every unfinished task that touches the same files, so nothing collides.
    const clash = this.tasks.filter((x) => !['merged', 'failed', 'cancelled'].includes(x.state) && x.owns.some((a) => owns.some((b) => globsOverlap(a, b)))).map((x) => x.id);
    const dependsOn = [...new Set([...(t.dependsOn ?? []).filter((d) => this.tasks.some((x) => x.id === d)), ...clash])];
    this.tasks.push(newTask({ id, title: t.title.slice(0, 100), prompt: t.prompt, owns, dependsOn, role: t.role, wants, branch: this.branchOf(id, 1) }));
    this.say(`${by} added ${id}: ${t.title}`);
    if (this.phase === 'finished' || this.phase === 'idle') this.phase = 'running';
    this.schedule();
  }

  async command(by: string, c: CrewCommand): Promise<void> {
    const find = (id: string) => {
      const t = this.tasks.find((x) => x.id === id);
      if (!t) throw new Error('That task does not exist any more.');
      return t;
    };
    const own = c.do === 'cancel' && this.tasks.find((t) => t.id === c.taskId)?.assignee === by;
    if (by !== this.owner && by !== this.o.self && c.do !== 'share-skill' && c.do !== 'sign-out' && !own) throw new Error('Only the team owner can do that.');
    switch (c.do) {
      case 'captain':
        return this.setCaptain(c.captain);
      case 'plan':
        return void (await this.plan(c.goal, by, c.comment));
      case 'drop-plan':
        this.proposed = undefined;
        this.planProblems = undefined;
        if (this.phase === 'review') this.phase = this.tasks.length ? 'finished' : 'idle';
        return this.changed();
      case 'run':
        return this.run(c.plan);
      case 'pause':
        if (this.phase === 'running') this.phase = 'paused';
        this.say('Paused: running tasks finish, no new ones start');
        return this.changed();
      case 'resume':
        if (this.phase === 'paused') this.phase = 'running';
        this.say('Resumed');
        return this.schedule();
      case 'stop': {
        for (const [id, j] of this.jobs) {
          this.sendTo(j.member, { type: 'job-cancel', jobId: id });
          j.done({ ok: false, error: 'stopped', stop: true });
        }
        this.jobs.clear();
        for (const t of this.tasks) if (!['merged', 'failed', 'cancelled'].includes(t.state)) this.cancelTask(t);
        if (this.phase === 'running' || this.phase === 'paused') this.phase = 'running';
        return this.schedule();
      }
      case 'cancel': {
        const t = find(c.taskId);
        if (['merged', 'cancelled'].includes(t.state)) throw new Error('That task is already over.');
        for (const p of this.tasks.filter((x) => x.parent === t.id && !['merged', 'cancelled'].includes(x.state))) this.cancelTask(p);
        this.cancelTask(t);
        this.say(`${t.id} was cancelled`);
        return this.schedule();
      }
      case 'retry': {
        const t = find(c.taskId);
        if (!['failed', 'cancelled'].includes(t.state)) throw new Error('Only a failed or cancelled task can be tried again.');
        const parts = this.tasks.filter((x) => x.parent === t.id);
        for (const x of [t, ...parts.filter((p) => p.state !== 'merged')]) Object.assign(x, { state: 'waiting', attempts: 0, conflicts: 0, rescued: false, declined: undefined, error: undefined, failedOn: undefined });
        if (parts.length) t.state = 'split';
        if (this.phase !== 'paused') this.phase = 'running';
        this.say(`Trying ${t.id} again`);
        return this.schedule();
      }
      case 'assign': {
        const t = find(c.taskId);
        const wants = this.choice(c.member, c.worker)!;
        const m = this.members.get(c.member)!;
        if (['merged', 'cancelled', 'split', 'done'].includes(t.state)) throw new Error('That task cannot be moved any more.');
        t.wants = { ...t.wants, worker: undefined, ...wants };
        t.declined = t.declined?.filter((d) => d !== m.id);
        if ((t.state === 'offered' || t.state === 'running') && (t.assignee !== m.id || (c.worker && t.worker !== c.worker))) {
          this.sendTo(t.assignee, { type: 'cancel', taskId: t.id, lease: t.lease, reason: `${this.nameOf(by)} moved it to ${m.name}.` });
          this.release(t, `${t.id} moves to ${c.worker ? `${m.workers.find((w) => w.id === c.worker)!.name} on ` : ''}${m.name}'s laptop`);
        }
        return this.schedule();
      }
      case 'add-task':
        return this.addTask(c.task, this.nameOf(by), this.choice(c.member, c.worker));
      case 'share-skill': {
        if (!validSkillName(c.name)) throw new Error('Skill names use lowercase letters, digits and dashes.');
        if (Buffer.byteLength(c.content) > MAX_SKILL) throw new Error('A skill can be at most 64 KB.');
        const job = this.mergeQueue.then(() => this.publish({ [`${TEAM_SKILLS}/${c.name}/SKILL.md`]: c.content }, `crew: share skill ${c.name}`));
        this.mergeQueue = job.catch(() => {});
        await job;
        return this.say(`${this.nameOf(by)} shared the skill ${c.name} with the team`);
      }
      case 'handover': {
        const m = this.members.get(c.to);
        if (!m?.online) throw new Error('That laptop is not online.');
        if (m.id === this.o.self) throw new Error('That laptop already runs the team.');
        await this.mergeQueue;
        this.frozen = true;
        this.say(`${m.name}'s laptop takes the main role`);
        this.link.broadcast({ type: 'state', state: { ...this.state(), seq: ++this.seq } });
        this.link.broadcast({ type: 'handover', to: m.id, epoch: this.epoch + 1 });
        // If it could not take over, carry on.
        setTimeout(() => {
          if (this.closed) return;
          this.frozen = false;
          this.schedule();
        }, 20_000).unref();
        return;
      }
      case 'sign-out':
        return this.phones.signOut(by, c.phone);
      default:
        throw new Error('This version of Forge Crew does not know that order.');
    }
  }

  /** A person picks who does a task. */
  private choice(member?: string, worker?: string): Task['wants'] {
    if (!member && !worker) return undefined;
    const m = this.members.get(member ?? '') ?? [...this.members.values()].find((x) => x.workers.some((w) => w.id === worker));
    if (!m) throw new Error('That laptop is not in the team.');
    if (worker && !m.workers.some((w) => w.id === worker)) throw new Error('That worker is gone.');
    return { member: m.id, worker, wait: true };
  }

  private cancelTask(t: Task): void {
    if (t.state === 'offered' || t.state === 'running') this.sendTo(t.assignee, { type: 'cancel', taskId: t.id, lease: t.lease, reason: 'It was cancelled.' });
    if (t.saved) t.from = t.branch;
    t.state = 'cancelled';
    t.finishedAt = Date.now();
  }

  setInternet(now: TeamState['internet']): void {
    this.internet = now;
    this.changed();
  }

  /** The address changed, for example after going online through a tunnel. */
  setPublicRelay(url: string, also: string[] = []): void {
    this.publicRelay = url;
    this.also = also;
    this.changed();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.ticker) clearInterval(this.ticker);
    if (this.flush) clearTimeout(this.flush);
    clearTimeout(this.settling);
    for (const j of this.jobs.values()) j.done({ ok: false, error: 'stopped', stop: true });
    this.jobs.clear();
    this.phones.close();
    this.link.close();
  }

  /** Vanish without a goodbye. For tests. */
  cut(): void {
    this.link.cut();
    this.close();
  }
}
