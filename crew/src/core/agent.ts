// The agent is each laptop's own orchestrator, called the foreman in the app. It asks its
// person before taking work, runs its workers (one CLI process each) in separate git
// worktrees, saves their progress while they work, undoes edits outside a task's files,
// passes messages, and sends the hub only a short report. It keeps working while the
// connection is down and reports when it is back.
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentLink } from './link.js';
import { changedFiles, commit, ensureClone, git, identity, removeDir, revertFiles, saveProgress } from './git.js';
import { matchesAny } from './glob.js';
import { cleanWorkers, INTERNAL_FILES, strictest, type Connector, type Profile, type WorkerSetup } from './connectors.js';
import { getDriver } from './drivers/index.js';
import { isLimitError, type RunResult } from './drivers/types.js';
import { parseReset } from './limits.js';
import { Box } from './mailbox.js';
import { pickName } from './names.js';
import { fixPrompt, normalizePlan, SPLIT_SCHEMA, splitPrompt, validateParts, workerPrompt } from './plan.js';
import {
  effortsFor, MAX_WORKERS, newId, PROVIDER_NAMES, type Activity, type AgentToHub, type CaptainJob, type CrewCommand, type HubToAgent, type MemberHello, type Message, type MessageDraft, type Party, type ProviderId, type ProviderInfo, type ResultMessage, type SplitPart, type Task, type TeamState, type WorkerSpec,
} from './protocol.js';
import type { PhoneAccess, PhoneNews } from './phone.js';
import { localSkills, teamSkills, type SkillInfo } from './skills.js';
import { helloText, newMemberKey, publicKeyOf, signText } from './identity.js';
import { nextMidnight, UsageBook } from './usage.js';

export type ApprovalRequest = { kind: 'task'; task: Task; worker: WorkerSpec } | { kind: 'job'; job: Pick<CaptainJob, 'kind' | 'provider' | 'model'>; goal: string };

export interface AgentOptions {
  relay: string;
  /** More addresses of the same team. All are tried at once. */
  also?: string[];
  team: string;
  passcode: string;
  workdir: string;
  profile: Profile;
  providers: ProviderInfo[];
  /** Ask the person on this laptop. The signal fires when the question is no longer needed. */
  approve: (req: ApprovalRequest, signal: AbortSignal) => Promise<boolean>;
  log?: (line: string) => void;
  /** How to start the crew tools server; without it workers have no team tools. */
  mcp?: { command: string; args: string[]; env?: Record<string, string> };
  usage?: UsageBook;
  taskTimeoutMs?: number;
  idleMs?: number;
  saveMs?: number;
  boxMs?: number;
  /** Known from an earlier session, so a restarted laptop can take over. */
  state?: TeamState;
  /** Something a phone of this laptop's person asks of this laptop. */
  onPhone?: (method: string, args: unknown[]) => Promise<unknown>;
  /** This laptop runs the hub itself, and that hub sent this Captain call. */
  issued?: (jobId: string) => boolean;
}

interface Run {
  task: Task;
  worker: WorkerSpec;
  accepted: boolean;
  abort: AbortController;
  /** Why it was stopped, when it was. */
  why?: 'hub' | 'person' | 'loop' | 'leave' | 'quit';
  box?: Box;
  repeat: { key: string; n: number };
}

const LOOP_LIMIT = 12;

/** Ids from the hub become names of folders that are deleted afterwards, so none may lead out of ours. */
const safeId = (v: unknown) => typeof v === 'string' && /^[\w-]{1,100}$/.test(v);
const safeTask = (t: Task) => safeId(t.id) && Number.isInteger(t.lease) && /^crew\/[\w-]+$/.test(t.branch);

export class Agent extends EventEmitter {
  readonly link: AgentLink;
  readonly id: string;
  readonly usage: UsageBook;
  workers: WorkerSpec[] = [];
  /** What the person set up for each of their own workers, by worker id. */
  private setups = new Map<string, WorkerSetup>();
  state?: TeamState;
  brief = { version: 0, text: '' };
  history: Message[] = [];
  /** Why this laptop cannot take work, in words for its person. */
  problem?: string;
  /** Phones of this laptop's person that are connected now. */
  phones = 0;

  private repo: string;
  private remote = '';
  private integration = 'crew/integration';
  private runs = new Map<string, Run>();
  private jobs = new Map<string, AbortController>();
  /** Notes for workers that are not running right now. */
  private waiting = new Map<string, Message[]>();
  private outbox: AgentToHub[] = [];
  private unconfirmed = new Map<string, ResultMessage>();
  private commands = new Map<string, { ok: () => void; fail: (e: Error) => void }>();
  /** Until when a Captain call can be the answer to what this laptop's person asked for. */
  private asked = { plan: 0, answer: 0 };
  private welcomed = false;
  private closing = false;
  private repoReady?: Promise<void>;
  private chain: Promise<unknown> = Promise.resolve();
  private log: (l: string) => void;
  private key: string;

  constructor(private o: AgentOptions) {
    super();
    this.id = o.profile.memberId ?? newId();
    this.key = o.profile.memberKey ?? newMemberKey();
    this.link = new AgentLink(o.relay, o.team, o.passcode, o.profile.name, o.also);
    this.repo = join(o.workdir, 'repo');
    this.log = o.log ?? (() => {});
    this.usage = o.usage ?? new UsageBook(join(o.workdir, 'usage.json'));
    this.state = o.state;
    this.workers = this.standingWorkers();
  }

  async start(): Promise<void> {
    this.link.on('message', (m: HubToAgent) => void this.onMessage(m).catch((e) => this.log(`Error: ${(e as Error).message}`)));
    this.link.on('up', () => this.link.hubPresent && this.hello());
    // Maybe it is another one, which has to hear first what this laptop knows.
    this.link.on('hub-back', () => (this.lostHub(), this.hello()));
    this.link.on('hub-left', () => this.lostHub());
    this.link.on('down', () => this.lostHub());
    await this.link.open();
  }

  /* ---------------------------------------------------------------- who we are */

  private standingWorkers(): WorkerSpec[] {
    const has = new Set(this.o.providers.map((p) => p.id));
    const wanted = cleanWorkers(this.o.profile.workers ?? []).filter((w) => has.has(w.provider));
    const list: WorkerSetup[] = wanted.length ? wanted : this.o.providers.map((p, i) => ({ id: String(i + 1), name: '', provider: p.id }));
    this.setups.clear();
    const names: string[] = [];
    return list.filter((w) => !w.off).slice(0, MAX_WORKERS).map((w) => {
      const id = `${this.id}:${w.id}`;
      const name = w.name && !names.includes(w.name) ? w.name : pickName(id, names);
      names.push(name);
      this.setups.set(id, w);
      return { id, name, provider: w.provider, model: w.model, effort: w.effort, role: w.role };
    });
  }

  /** Most workers here, hired ones included. Without hiring there is only room for the person's own. */
  private limit(): number {
    const p = this.o.profile;
    if (p.workers?.length && p.workers.every((w) => w.off)) return 0; // everyone here is on a break
    const most = Math.min(MAX_WORKERS, p.maxWorkers ?? Math.max(3, this.workers.length));
    return p.hiring === false ? Math.min(most, this.workers.length) : Math.max(most, this.o.providers.length ? 1 : 0);
  }

  /** What this run asks of the tool. A level the model does not know is left out, or the tool would refuse to start. */
  private brain(provider: ProviderId, model?: string, effort?: string): { model?: string; effort?: string } {
    const p = this.o.profile;
    const use = model ?? p.models?.[provider];
    const info = this.o.providers.find((x) => x.id === provider);
    const level = effort ?? p.efforts?.[provider];
    return { model: use, effort: level && (!info?.efforts || effortsFor(info, use).includes(level)) ? level : undefined };
  }

  private info(): MemberHello {
    const p = this.o.profile;
    const able = !this.problem;
    return {
      id: this.id,
      name: p.name,
      platform: process.platform,
      providers: able ? this.o.providers : [],
      workers: able ? this.workers : [],
      maxWorkers: able ? this.limit() : 0,
      connectors: p.connectors.map((c) => c.name),
      skills: p.skills ?? [],
      autoApprove: !!p.autoApprove,
      usage: this.usage.today(),
    };
  }

  private hello(): void {
    const held = [...this.runs.values()].map((r) => ({ taskId: r.task.id, lease: r.task.lease, workerId: r.worker.id, accepted: r.accepted }));
    // Finished while the hub was away: still ours until it has the report.
    for (const r of this.unconfirmed.values()) if (!held.some((h) => h.taskId === r.taskId)) held.push({ taskId: r.taskId, lease: r.lease, workerId: r.worker ?? '', accepted: true });
    this.link.send({ type: 'hello', member: this.info(), held, epoch: this.state?.epoch ?? 0, seq: this.state?.seq, pub: publicKeyOf(this.key), sig: signText(this.key, helloText(this.link.team, this.link.id, this.id)), phone: this.o.profile.phone });
  }

  private sendProfile(): void {
    this.send({ type: 'profile', member: this.info(), phone: this.o.profile.phone });
  }

  /** The person changed their settings. */
  setProfile(profile: Profile, providers = this.o.providers): void {
    this.o.profile = { ...profile, memberId: this.id };
    this.o.providers = providers;
    const hired = this.workers.filter((w) => w.auto && providers.some((p) => p.id === w.provider));
    this.workers = [...this.standingWorkers(), ...hired];
    this.sendProfile();
  }

  /** The person may sign in from a phone, or not any more. */
  setPhone(phone: PhoneAccess | undefined): void {
    this.o.profile = { ...this.o.profile, phone };
    this.sendProfile();
  }

  /** Something the person's phones should show. Nobody looks most of the time, so it costs nothing then. */
  news(news: PhoneNews): void {
    if (this.phones && this.welcomed) this.link.send({ type: 'phone-news', news });
  }

  private async onPhoneCall(m: Extract<HubToAgent, { type: 'phone-call' }>): Promise<void> {
    const reply = (r: { ok: boolean; value?: unknown; error?: string }) => void this.link.send({ type: 'phone-result', id: m.id, ...r });
    try {
      if (!this.o.profile.phone) throw new Error('Phone access is off on your laptop.');
      if (!this.o.onPhone) throw new Error('Forge Crew runs without its window on your laptop, so this is not possible from a phone.');
      reply({ ok: true, value: await this.o.onPhone(m.method, m.args) });
    } catch (e) {
      reply({ ok: false, error: String((e as Error).message ?? e).slice(0, 600) });
    }
  }

  private lostHub(): void {
    this.welcomed = false;
    this.phones = 0;
    for (const c of this.commands.values()) c.fail(new Error('The connection to the main laptop was lost. Try again when it is back.'));
    this.commands.clear();
  }

  /** Reports are kept until the hub has them; live activity is not worth keeping. */
  private send(m: AgentToHub): void {
    if (m.type === 'result') this.unconfirmed.set(m.taskId, m);
    if (this.welcomed && this.link.send(m)) return;
    if (m.type !== 'activity' && m.type !== 'result' && m.type !== 'profile') this.outbox.push(m);
  }

  /* ---------------------------------------------------------------- messages from the hub */

  /** Talking to the hub right now. */
  get connected(): boolean {
    return this.welcomed && this.link.ready && this.link.hubPresent;
  }

  private async onMessage(m: HubToAgent): Promise<void> {
    // A main laptop that slept through a takeover still thinks it is in charge.
    if ((m.type === 'welcome' || m.type === 'state') && this.state && m.state.epoch < this.state.epoch) {
      this.welcomed = false;
      this.emit('stale');
      return;
    }
    switch (m.type) {
      case 'refused':
        this.log(m.reason);
        this.emit('refused', m.reason);
        return;
      case 'welcome': {
        this.remote = m.state.remote;
        this.integration = m.state.integration;
        this.history = m.history;
        this.setBrief(m.brief);
        this.welcomed = true;
        this.setState(m.state);
        for (const r of this.unconfirmed.values()) this.link.send(r);
        for (const x of this.outbox.splice(0)) this.send(x);
        this.emit('welcome', m.state);
        this.repoReady ??= this.prepareRepo();
        await this.repoReady;
        return;
      }
      case 'state':
        // Before the welcome it could be older than what this laptop knows, and the main laptop has not asked yet.
        return this.welcomed ? this.setState(m.state) : undefined;
      case 'again':
        if (m.snapshot && this.state) this.link.send({ type: 'snapshot', state: this.state });
        return this.hello();
      case 'brief':
        return this.setBrief(m);
      case 'offer':
        if (!safeTask(m.task)) return this.log('Refused a task with an id or branch that is not allowed');
        return this.onOffer(m.task, m.workerId);
      case 'cancel': {
        const r = this.runs.get(m.taskId);
        if (this.unconfirmed.get(m.taskId)?.lease === m.lease) this.unconfirmed.delete(m.taskId);
        if (!r || r.task.lease !== m.lease) return;
        r.why = 'hub';
        this.log(`${m.taskId} stopped here: ${m.reason}`);
        r.abort.abort();
        return;
      }
      case 'hire': {
        const i = this.workers.findIndex((w) => w.id === m.worker.id);
        if (i >= 0) this.workers[i] = { ...this.workers[i], ...m.worker };
        else this.workers.push(m.worker);
        return;
      }
      case 'dismiss':
        this.workers = this.workers.filter((w) => w.id !== m.workerId);
        return;
      case 'job':
        if (!safeId(m.job.jobId)) return this.log('Refused a Captain call with an id that is not allowed');
        return this.onJob(m.job);
      case 'job-cancel':
        this.jobs.get(m.jobId)?.abort();
        return;
      case 'msg':
        return this.onTeamMessage(m.message, m.deliverTo);
      case 'activity':
        this.emit('activity', m.member, m.worker, m.taskId, m.a);
        return;
      case 'log':
        this.emit('log', m.line);
        return;
      case 'handover':
        this.emit('handover', m.to, m.epoch);
        return;
      case 'phones':
        this.phones = this.o.profile.phone ? m.n : 0;
        this.emit('phones', this.phones);
        return;
      case 'phone-call':
        return this.onPhoneCall(m);
      case 'command-result': {
        const c = this.commands.get(m.id);
        this.commands.delete(m.id);
        if (m.ok) c?.ok();
        else c?.fail(new Error(m.error ?? 'That did not work.'));
      }
    }
  }

  private setState(s: TeamState): void {
    this.state = s;
    for (const [id, r] of this.unconfirmed) {
      const t = s.tasks.find((x) => x.id === id);
      if (!t || t.lease !== r.lease || !['offered', 'running'].includes(t.state)) this.unconfirmed.delete(id);
    }
    this.emit('state', s);
  }

  private setBrief(b: { version: number; text: string }): void {
    this.brief = { version: b.version, text: b.text };
    for (const r of this.runs.values()) r.box?.setBrief(b.text);
  }

  private async prepareRepo(): Promise<void> {
    try {
      await this.serial(() => ensureClone(this.remote, this.repo));
      // Asks the server for permission without sending anything.
      const from = this.state ? `refs/remotes/origin/${this.state.integration}` : 'HEAD';
      await git(this.repo, ['push', '--dry-run', 'origin', `${from}:refs/heads/crew/check-${this.id}`]);
      if (this.problem) {
        this.problem = undefined;
        this.sendProfile();
      }
    } catch (e) {
      const s = String((e as Error).message);
      const why = s.trim().split('\n').pop()?.slice(0, 200);
      this.problem = !existsSync(join(this.repo, '.git'))
        ? `This laptop cannot get the repository: ${why}`
        : /denied|40[13]|not allowed|permission|read.only|authenticat|could not read username/i.test(s)
          ? 'This laptop can read the repository but not push to it. Ask the owner to add you on GitHub, then press Check again.'
          : `This laptop cannot save work in the repository: ${why}`;
      this.log(this.problem);
      this.sendProfile();
      this.emit('problem', this.problem);
      this.repoReady = undefined;
    }
  }

  /** After the person fixed access to the repository. */
  async checkAgain(): Promise<void> {
    this.repoReady = this.prepareRepo();
    await this.repoReady;
    if (!this.problem) this.emit('problem', undefined);
  }

  /** Serialize git operations on the shared clone; the CLIs themselves run in parallel. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  /* ---------------------------------------------------------------- what this laptop's person can do */

  command(c: CrewCommand): Promise<void> {
    if (!this.welcomed) return Promise.reject(new Error('Not connected to the main laptop right now.'));
    const id = newId();
    return new Promise((ok, no) => {
      const timer = setTimeout(() => {
        this.commands.delete(id);
        no(new Error('The main laptop did not answer.'));
      }, c.do === 'plan' ? 45 * 60_000 : 90_000);
      if (c.do === 'plan') this.asked.plan = Date.now() + 45 * 60_000;
      const over = () => {
        clearTimeout(timer);
        if (c.do === 'plan') this.asked.plan = 0;
      };
      this.commands.set(id, { ok: () => (over(), ok()), fail: (e) => (over(), no(e)) });
      this.link.send({ type: 'command', id, command: c });
    });
  }

  say(to: string, text: string, replyTo?: string): void {
    if (to.toLowerCase() === 'captain') this.asked.answer = Date.now() + 15 * 60_000;
    this.send({ type: 'msg', draft: { from: { role: 'human', name: this.state?.members.find((m) => m.id === this.id)?.name ?? this.o.profile.name, member: this.id }, to, text, kind: to.toLowerCase() === 'captain' ? 'ask' : 'note', replyTo } });
  }

  /** Stop one worker of this laptop. Its progress is saved and someone else continues. */
  stopTask(taskId: string): void {
    const r = this.runs.get(taskId);
    if (!r) return;
    r.why = 'person';
    r.abort.abort();
  }

  private onTeamMessage(m: Message, to?: { member: string; worker?: string }): void {
    this.history.push(m);
    if (this.history.length > 300) this.history.shift();
    this.emit('message', m, to);
    if (m.to === 'all') {
      for (const r of this.runs.values()) if (r.worker.id !== m.from.worker) r.box?.deliver(m);
    } else if (to?.member === this.id && to.worker) {
      const run = [...this.runs.values()].find((r) => r.worker.id === to.worker && r.box);
      if (run) run.box!.deliver(m);
      else if (m.kind === 'note') this.waiting.set(to.worker, [...(this.waiting.get(to.worker) ?? []), m].slice(-10));
    }
  }

  /* ---------------------------------------------------------------- Captain calls */

  private async onJob(j: CaptainJob): Promise<void> {
    const abort = new AbortController();
    this.jobs.set(j.jobId, abort);
    const reply = (r: Omit<Extract<AgentToHub, { type: 'job-result' }>, 'type' | 'jobId'>) => this.send({ type: 'job-result', jobId: j.jobId, ...r });
    try {
      const cap = this.restIfOverCap(j.provider);
      if (cap) return reply({ ok: false, error: 'reached the daily cap its person set', limited: true, until: cap });
      // The hub says who asked, and any teammate can become the hub. So it only counts if we know of it.
      const mine = j.askedBy === this.id && (this.o.issued?.(j.jobId) || Date.now() < (this.asked[j.kind as 'plan' | 'answer'] ?? 0));
      if (!mine && !this.o.profile.autoApprove && !(await this.ask({ kind: 'job', job: j, goal: this.state?.goal ?? '' }, abort.signal))) return reply({ ok: false, declined: true, error: 'its person declined' });
      const scratch = join(this.o.workdir, 'scratch', `job-${j.jobId}`);
      await mkdir(scratch, { recursive: true });
      let cwd = scratch;
      if (j.kind === 'plan') {
        await this.repoReady;
        await this.serial(() => this.refreshRepo());
        cwd = this.repo;
      }
      const r = await this.think(j.provider, this.brain(j.provider, j.model, j.effort), j.prompt, j.schema, cwd, scratch, abort.signal, 'Captain');
      await removeDir(scratch);
      const limited = isLimitError(r);
      reply({ ok: r.ok && r.structured !== undefined, output: r.structured, limited, until: limited ? (r.limitUntil ?? parseReset(`${r.error} ${r.text}`)) : undefined, tokens: (r.usage?.input ?? 0) + (r.usage?.output ?? 0), error: r.ok ? 'its answer was not in the asked form' : r.error });
    } catch (e) {
      reply({ ok: false, error: (e as Error).message.slice(0, 300) });
    } finally {
      this.jobs.delete(j.jobId);
    }
  }

  private async refreshRepo(): Promise<void> {
    await git(this.repo, ['fetch', 'origin']);
    await git(this.repo, ['checkout', '-f', '--detach', `origin/${this.integration}`]);
    await git(this.repo, ['clean', '-fdq']);
  }

  /** One call that returns JSON and changes nothing. */
  private async think(provider: ProviderId, brain: { model?: string; effort?: string }, prompt: string, schema: object, cwd: string, scratch: string, signal: AbortSignal, worker: string): Promise<RunResult> {
    const r = await getDriver(provider).run({ ...this.runDefaults(), cwd, prompt, schema, scratch, ...brain, signal, timeoutMs: 12 * 60_000, onActivity: (a) => this.activity(worker, undefined, a) });
    this.usage.add(provider, r.usage);
    this.restIfOverCap(provider);
    this.sendProfile();
    return r;
  }

  private runDefaults() {
    const p = this.o.profile;
    return { preferSubscription: p.preferSubscription ?? true, ownSetup: !!p.ownSetup, commands: p.commands ?? ('dev' as const), customCommand: p.customCommand, idleMs: this.o.idleMs ?? 8 * 60_000 };
  }

  private restIfOverCap(p: ProviderId): number | undefined {
    if (!this.usage.overCap(p, this.o.profile.caps)) return undefined;
    const until = nextMidnight();
    this.send({ type: 'rest', provider: p, until });
    return until;
  }

  private async ask(req: ApprovalRequest, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    return Promise.race([this.o.approve(req, signal), new Promise<boolean>((r) => signal.addEventListener('abort', () => r(false), { once: true }))]);
  }

  /* ---------------------------------------------------------------- running a task */

  private lastSent = new Map<string, number>();
  private held = new Map<string, NodeJS.Timeout>();

  /** At most a few updates per second and worker; the newest wins. */
  private activity(worker: string, taskId: string | undefined, a: Activity): void {
    const now = Date.now();
    const pending = this.held.get(worker);
    if (pending) clearTimeout(pending);
    const go = () => {
      this.held.delete(worker);
      this.lastSent.set(worker, Date.now());
      this.send({ type: 'activity', worker, taskId, a });
    };
    // Over the internet every message counts: the meeting server has a daily limit.
    const wait = (this.link.far ? 700 : 180) - (now - (this.lastSent.get(worker) ?? 0));
    if (wait <= 0) go();
    else this.held.set(worker, setTimeout(go, wait));
  }

  private async onOffer(task: Task, workerId: string): Promise<void> {
    const worker = this.workers.find((w) => w.id === workerId);
    const decline = (reason: string, busy = true) => this.send({ type: 'decline', taskId: task.id, lease: task.lease, reason, busy });
    if (!worker || this.closing) return decline('that worker is gone');
    if ([...this.runs.values()].some((r) => r.worker.id === workerId)) return decline('that worker is still busy');
    if (this.restIfOverCap(worker.provider)) return decline('it reached the daily cap its person set');
    const run: Run = { task, worker, accepted: false, abort: new AbortController(), repeat: { key: '', n: 0 } };
    this.runs.set(task.id, run);
    try {
      if (!this.o.profile.autoApprove && !(await this.ask({ kind: 'task', task, worker }, run.abort.signal))) {
        if (!run.why) decline('', false);
        return;
      }
      if (run.abort.signal.aborted) return;
      run.accepted = true;
      this.send({ type: 'accept', taskId: task.id, lease: task.lease });
      await this.repoReady;
      if (this.problem) return this.report(run, { ok: false, summary: '', error: this.problem });
      const parts = await this.trySplit(run);
      if (parts) return this.send({ type: 'split', taskId: task.id, lease: task.lease, parts });
      if (run.abort.signal.aborted && run.why === 'hub') return;
      this.report(run, await this.execute(run));
    } catch (e) {
      if (run.why !== 'hub') this.report(run, { ok: false, summary: '', error: (e as Error).message.slice(0, 600), stopped: run.why === 'person' || run.why === 'leave', leaving: run.why === 'leave' });
    } finally {
      this.runs.delete(task.id);
    }
  }

  private report(run: Run, r: Omit<ResultMessage, 'type' | 'taskId' | 'lease' | 'worker'>): void {
    this.activity(run.worker.id, run.task.id, { kind: 'end', text: r.ok ? 'Finished' : (r.error ?? 'Stopped'), at: Date.now() });
    if (run.why === 'hub' || run.why === 'quit') return; // the hub already gave it away
    this.send({ type: 'result', taskId: run.task.id, lease: run.task.lease, worker: run.worker.id, provider: run.worker.provider, ...r });
    this.sendProfile();
  }

  /** A large task, and other workers here are free: let this laptop divide it. */
  private async trySplit(run: Run): Promise<SplitPart[] | null> {
    const t = run.task;
    if (!t.split || t.parent || t.repair || t.from) return null;
    const free = this.workers.filter((w) => ![...this.runs.values()].some((r) => r.worker.id === w.id)).length;
    if (free < 1) return null;
    const scratch = join(this.o.workdir, 'scratch', `split-${t.id}-${t.lease}`);
    await mkdir(scratch, { recursive: true });
    this.activity(run.worker.id, t.id, { kind: 'think', text: `Dividing "${t.title}"`, at: Date.now() });
    const r = await this.think(run.worker.provider, this.brain(run.worker.provider, run.worker.model ?? t.model, run.worker.effort), splitPrompt(t, this.brief.text, free + 1), SPLIT_SCHEMA, scratch, scratch, run.abort.signal, run.worker.id);
    await removeDir(scratch);
    const raw = (r.structured as { parts?: unknown[] } | undefined)?.parts;
    if (!r.ok || !Array.isArray(raw) || raw.length < 2) return null;
    const parts = normalizePlan({ contracts: '', tasks: raw }).tasks.map(({ id, title, prompt, owns, dependsOn }) => ({ id, title, prompt, owns, dependsOn }));
    const problems = validateParts(parts, t);
    if (problems.length) {
      this.log(`${t.id}: kept whole, because its parts broke a rule: ${problems[0]}`);
      return null;
    }
    return parts;
  }

  private party = (w: WorkerSpec): Party => ({ role: 'worker', name: w.name, member: this.id, worker: w.id });

  /** Move what the worker's tools wrote to the team. */
  private pumpBox(run: Run): void {
    for (const m of run.box?.collect() ?? []) {
      const by = this.party(run.worker);
      const taskId = run.task.id;
      if (m.kind === 'msg') {
        const draft: MessageDraft = { id: m.id, from: by, to: m.to, kind: m.type, text: m.text, replyTo: m.replyTo, taskId };
        this.send({ type: 'msg', draft });
      } else if (m.kind === 'decide') this.send({ type: 'decide', text: m.text, by, taskId });
      else this.send({ type: 'request-task', by, task: { title: m.title, prompt: m.prompt, owns: m.owns } });
    }
  }

  private onRunActivity(run: Run, a: Activity): void {
    if (a.kind !== 'say' && a.kind !== 'think') {
      const key = `${a.kind}\0${a.text}`;
      run.repeat = key === run.repeat.key ? { key, n: run.repeat.n + 1 } : { key, n: 1 };
      if (run.repeat.n >= LOOP_LIMIT && !run.abort.signal.aborted) {
        run.why = 'loop';
        run.abort.abort();
      }
    }
    this.activity(run.worker.id, run.task.id, a);
  }

  private async execute(run: Run): Promise<Omit<ResultMessage, 'type' | 'taskId' | 'lease'>> {
    const { task, worker } = run;
    const key = `${task.id}-${task.lease}`;
    const wt = join(this.o.workdir, 'worktrees', key);
    const scratch = join(this.o.workdir, 'scratch', key);
    const allowed = [...task.owns, `.crew/notes/${task.id}.md`];
    const ours = (f: string) => matchesAny(f, allowed) && !INTERNAL_FILES.includes(f);
    await mkdir(scratch, { recursive: true });

    const before = new Map<string, Buffer | null>();
    await this.serial(() => this.makeWorktree(task, wt, before));
    const box = (run.box = new Box(join(scratch, 'box')).create());
    box.setBrief(this.brief.text);
    const setup = this.setups.get(worker.id);
    const skills = await this.skillsFor(wt, setup?.skills);
    box.setSkills(skills);
    const pump = setInterval(() => this.pumpBox(run), this.o.boxMs ?? 300);

    // Save progress as it grows, so a laptop that dies loses less than a minute of work.
    let tree: string | undefined;
    let saving: Promise<void> = Promise.resolve();
    let saves = 0;
    const save = async () => {
      if (task.repair) return;
      const files = (await changedFiles(wt)).filter(ours);
      const next = await saveProgress(wt, task.branch, files, join(scratch, `index-${saves++}`), `crew(${task.id}): work in progress [skip ci]`, tree);
      if (!next) return;
      tree = next;
      this.send({ type: 'saved', taskId: task.id, lease: task.lease });
    };
    // One at a time: when the network stalls, saves would pile up, and the finished work would wait behind them.
    let busy = false;
    const saver = setInterval(() => {
      if (busy) return;
      busy = true;
      saving = save()
        .catch((e) => this.log(`${task.id}: progress not saved: ${(e as Error).message.slice(0, 160)}`))
        .finally(() => (busy = false));
    }, this.o.saveMs ?? 45_000);

    try {
      this.activity(worker.id, task.id, { kind: 'start', text: task.title, at: Date.now() });
      this.log(`${worker.name} (${PROVIDER_NAMES[worker.provider]}) starts ${task.id}`);
      const tools = !!this.o.mcp && worker.provider !== 'custom' && worker.provider !== 'mock';
      const inbox = (this.waiting.get(worker.id) ?? []).map((m) => `${m.from.name}: ${m.text}`);
      this.waiting.delete(worker.id);
      // Stopped while the files were being prepared: do not start the CLI at all.
      const result: RunResult = run.abort.signal.aborted ? { ok: false, text: '', error: 'Stopped.' } : await getDriver(worker.provider).run({
        ...this.runDefaults(),
        commands: strictest(this.o.profile.commands, setup?.commands),
        cwd: wt,
        prompt: task.repair ? fixPrompt(task, this.brief.text) : workerPrompt(task, { name: worker.name, role: worker.role, instructions: setup?.instructions, brief: this.brief.text, tools, skills, inbox }),
        connectors: [...this.o.profile.connectors, ...(tools ? [this.crewTools(wt, box.dir)] : [])],
        ...this.brain(worker.provider, worker.model ?? task.model, worker.effort),
        scratch,
        task,
        signal: run.abort.signal,
        timeoutMs: this.o.taskTimeoutMs ?? 45 * 60_000,
        onActivity: (a) => this.onRunActivity(run, a),
      });
      clearInterval(saver);
      await saving;
      this.pumpBox(run);
      const tokens = this.usage.add(worker.provider, result.usage);
      this.restIfOverCap(worker.provider);
      if (run.why === 'hub') return { ok: false, summary: '' };
      return { tokens, ...(await this.finish(run, result, wt, before, ours, save, () => tree !== undefined)) };
    } finally {
      clearInterval(saver);
      clearInterval(pump);
      await saving;
      run.box = undefined;
      await this.serial(() => git(this.repo, ['worktree', 'remove', '--force', wt], true));
      await removeDir(wt).catch(() => {});
      await removeDir(scratch).catch(() => {});
    }
  }

  private async makeWorktree(task: Task, wt: string, before: Map<string, Buffer | null>): Promise<void> {
    await git(this.repo, ['fetch', '--prune', 'origin']);
    await git(this.repo, ['worktree', 'remove', '--force', wt], true);
    await removeDir(wt);
    await git(this.repo, ['worktree', 'prune']);
    const from = task.from ? (await git(this.repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${task.from}`], true)).trim() : '';
    await git(this.repo, ['worktree', 'add', '--detach', wt, from || `origin/${this.integration}`]);
    if (!from) return;
    if (task.repair) {
      try {
        await git(wt, [...(await identity(wt)), 'merge', '--no-ff', '--no-commit', `origin/${this.integration}`]);
      } catch (e) {
        // A conflict is what the worker is here for. Anything else must not look like one.
        if (!(await git(wt, ['ls-files', '--unmerged'])).trim()) throw e;
      }
      // Remember the merged state so only the worker's own out-of-scope edits are undone.
      for (const f of await changedFiles(wt)) before.set(f, existsSync(join(wt, f)) ? await readFile(join(wt, f)) : null);
      return;
    }
    // Someone else's saved progress, on top of what was merged since. If the two do not fit,
    // carry on from the progress alone; the merge step sorts it out later.
    await git(wt, ['-c', 'user.name=Forge Crew', '-c', 'user.email=crew@forge.local', 'merge', '--no-edit', `origin/${this.integration}`], true);
    if ((await git(wt, ['ls-files', '--unmerged'])).trim()) await git(wt, ['merge', '--abort'], true);
  }

  /** Check, commit and push what the worker left behind. */
  private async finish(run: Run, result: RunResult, wt: string, before: Map<string, Buffer | null>, ours: (f: string) => boolean, save: () => Promise<void>, hasSaved: () => boolean): Promise<Omit<ResultMessage, 'type' | 'taskId' | 'lease'>> {
    const { task, worker } = run;
    const provider = worker.provider;
    const summary = result.text.slice(0, 600);
    const aborted = run.abort.signal.aborted;
    if (!result.ok || aborted) {
      await save().catch((e) => this.log(`${task.id}: progress not saved: ${(e as Error).message.slice(0, 160)}`));
      const saved = hasSaved();
      if (run.why === 'person' || run.why === 'leave') return { ok: false, stopped: true, leaving: run.why === 'leave', saved, summary, error: 'Stopped by its person.', provider };
      if (run.why === 'loop') return { ok: false, saved, summary, error: `It repeated the same step ${LOOP_LIMIT} times.`, provider };
      if (isLimitError(result)) return { ok: false, limited: true, until: result.limitUntil ?? parseReset(`${result.error} ${result.text}`), saved, summary, error: result.error ?? 'Usage limit reached.', provider };
      return { ok: false, saved, summary, error: result.error ?? 'The AI tool reported an error.', provider };
    }

    const reverted = (await changedFiles(wt)).filter((f) => !ours(f) && !before.has(f));
    await revertFiles(wt, reverted);
    // Out-of-scope edits to files that were already part of the merge go back to the merged version.
    for (const [f, buf] of before) {
      if (ours(f)) continue;
      const now = existsSync(join(wt, f)) ? await readFile(join(wt, f)) : null;
      if ((now === null) === (buf === null) && (!now || !buf || now.equals(buf))) continue;
      if (buf === null) await rm(join(wt, f), { force: true });
      else await writeFile(join(wt, f), buf);
      reverted.push(f);
    }
    await git(wt, ['add', '-A']);
    // Notes travel even if the project ignores dot folders.
    if (existsSync(join(wt, '.crew', 'notes', `${task.id}.md`))) await git(wt, ['add', '-f', '--', `.crew/notes/${task.id}.md`]);
    const report = reverted.filter((f) => !INTERNAL_FILES.includes(f));
    const staged = (await git(wt, ['diff', '--cached', '--name-only'])).split('\n').filter(Boolean);

    if (task.repair) {
      const markers = (await git(wt, ['grep', '--cached', '-l', '-E', '-e', '^(<<<<<<<|>>>>>>>) '], true)).trim();
      if (markers) return { ok: false, summary: '', error: `Conflict markers are still in: ${markers.split('\n').join(', ')}`, reverted: report, provider };
      await commit(wt, `crew(${task.id}): resolve conflicts`, ['--allow-empty']);
    } else if (staged.length) await commit(wt, `crew(${task.id}): ${task.title}\n\nRun by ${PROVIDER_NAMES[provider]} on ${this.o.profile.name}'s laptop.`);
    else if (!task.from) {
      // A check that waits for others may find nothing to change; a task that builds may not.
      if (task.dependsOn.length) return { ok: true, summary, provider, reverted: report };
      return { ok: false, summary, error: 'The AI tool finished without changing any of its files.', reverted: report, provider };
    }
    await git(wt, ['push', '--force', 'origin', `HEAD:refs/heads/${task.branch}`]);
    const sha = (await git(wt, ['rev-parse', 'HEAD'])).trim();
    const files = staged.length ? `\nFiles: ${staged.slice(0, 12).join(', ')}${staged.length > 12 ? ` and ${staged.length - 12} more` : ''}` : '';
    return { ok: true, summary: summary + files, commit: sha, reverted: report, provider };
  }

  private async skillsFor(wt: string, only?: string[]): Promise<SkillInfo[]> {
    const team = await teamSkills(wt);
    const chosen = (this.o.profile.skills ?? []).filter((s) => !only || only.includes(s));
    const local = chosen.length ? (await localSkills()).filter((s) => chosen.includes(s.name) && !team.some((t) => t.name === s.name)) : [];
    return [...team, ...local];
  }

  private crewTools(worktree: string, box: string): Connector {
    const m = this.o.mcp!;
    return { name: 'crew', command: m.command, args: [...m.args, '--repo', worktree, '--box', box], internalEnv: m.env ?? {}, toolTimeoutSec: 150 };
  }

  /** Tasks running here right now. */
  running = () => [...this.runs.values()].filter((r) => r.accepted).map((r) => ({ taskId: r.task.id, worker: r.worker }));

  /** Stop work in good order: save it, tell the hub, then go. */
  async leave(ms = 6000): Promise<void> {
    this.closing = true;
    for (const r of this.runs.values()) {
      r.why = 'leave';
      r.abort.abort();
    }
    const end = Date.now() + ms;
    while (this.runs.size && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  }

  close(): void {
    this.closing = true;
    for (const r of this.runs.values()) {
      r.why = 'quit';
      r.abort.abort();
    }
    for (const j of this.jobs.values()) j.abort();
    for (const t of this.held.values()) clearTimeout(t);
    this.lostHub();
    this.link.close();
  }

  /** Vanish without a goodbye, as when the battery dies. For tests. */
  cut(): void {
    this.link.cut();
    this.close();
  }
}
