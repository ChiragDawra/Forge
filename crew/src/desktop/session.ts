// The app behind the window: one profile, at most one open team, and the questions waiting for
// this laptop's person. No Electron in here, so it is tested like the rest of the core.
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ApprovalRequest } from '../core/agent.js';
import { cleanWorkers, CONNECTOR_CATALOG, crewHome, loadProfile, saveProfile, strictest, validateConnector, writeJson, type Profile } from '../core/connectors.js';
import { detectProviders, withChoices } from '../core/drivers/index.js';
import { killAll } from '../core/drivers/spawn.js';
import { checkRemote, git } from '../core/git.js';
import { phoneAccess } from '../core/identity.js';
import { MIN_PASSWORD, PHONE_SETTINGS, type PhoneMethod } from '../core/phone.js';
import { MAX_WORKERS, newId, type CrewCommand, type ProviderInfo } from '../core/protocol.js';
import { localSkills, removeSkill, saveSkill } from '../core/skills.js';
import { forgetTeam, savedTeams, Team, type TeamOptions } from '../core/team.js';
import { meetingServer } from '../core/online.js';
import { hasTunnel } from '../core/tunnel.js';
import { UsageBook } from '../core/usage.js';
import type { AppEvent, Ask, Boot, CrewApi, HostOptions, TeamView } from './api.js';

export interface SessionOptions {
  version: string;
  mcp?: TeamOptions['mcp'];
  /** Offer the practice agent next to real tools. */
  mock?: boolean;
  home?: string;
  /** Folder with the built phone page. */
  page?: string;
  /** Where "Open the result" puts projects. */
  results?: string;
  team?: Partial<TeamOptions>;
  /** Programs can be found from here on: an app from the Dock first has to learn the PATH. */
  ready?: Promise<unknown>;
  /** Finds the AI tools of this laptop. */
  detect?: () => Promise<ProviderInfo[]>;
  openPath?: (path: string) => void;
  openLink?: (url: string) => void;
  pickFolder?: () => Promise<string | null>;
}

const PRACTICE_PLAN = {
  contracts: '# Contracts\n\n- Plain JavaScript modules, no build step.\n- `src/store.js` exports `items` and `total(cart)`.\n- `src/ui/list.js` and `src/ui/cart.js` export `render(root)`.\n- Start with `npx serve`.',
  hires: [],
  tasks: [
    { id: 'setup', title: 'Set up the project', prompt: 'Create package.json and index.html.', owns: ['package.json', 'index.html'], dependsOn: [] },
    { id: 'store', title: 'Store and prices', prompt: 'Write src/store.js.', owns: ['src/store.js'], dependsOn: ['setup'], role: 'backend' },
    { id: 'list', title: 'Item list', prompt: 'Write src/ui/list.js.', owns: ['src/ui/list.js'], dependsOn: ['setup'], role: 'frontend' },
    { id: 'cart', title: 'Shopping cart', prompt: 'Write src/ui/cart.js.', owns: ['src/ui/cart.js'], dependsOn: ['setup'], role: 'frontend' },
    { id: 'style', title: 'Colors and layout', prompt: 'Write style.css.', owns: ['style.css'], dependsOn: ['setup'], role: 'designer' },
    { id: 'check', title: 'Run it and fix what does not fit', prompt: 'Check everything together.', owns: ['test/shop.test.js'], dependsOn: ['store', 'list', 'cart', 'style'], role: 'tester' },
  ],
};

/** The main laptop may belong to somebody else and passes this on, so connector commands stay here. */
const forPhone = (b: Boot): Boot => ({ ...b, profile: { ...b.profile, connectors: b.profile.connectors.map((c) => ({ name: c.name })), customCommand: undefined }, teams: [], keys: [], catalog: [] });

/** Emits 'event' with an AppEvent. */
export class Session extends EventEmitter implements CrewApi {
  private profile?: Profile;
  private tools: ProviderInfo[] = [];
  private tunnel = false;
  private hasGit = true;
  private looking?: Promise<void>;
  private team?: Team;
  private isPractice = false;
  /** What the pretend agents were told for a practice run, to take back afterwards. */
  private script: string[] = [];
  private asks: (Ask & { done: (ok: boolean) => void })[] = [];
  private timer?: NodeJS.Timeout;
  private opening = false;

  constructor(private o: SessionOptions) {
    super();
  }

  private get home() {
    return this.o.home ?? crewHome();
  }
  private get profileFile() {
    return join(this.home, 'profile.json');
  }

  private tell(e: AppEvent): void {
    this.emit('event', e);
    const agent = this.team?.agent;
    if (!agent?.phones) return;
    if (e.type === 'boot') agent.news({ type: 'boot', boot: forPhone(e.boot) });
    else if (e.type === 'asks') agent.news(e);
  }

  /* ---------------------------------------------------------------- this laptop */

  private get toolsFile() {
    return join(this.home, 'tools.json');
  }

  /** Asks every AI tool for its version and models. That takes seconds, so nobody waits for it at the start. */
  private look(): Promise<void> {
    this.looking ??= (async () => {
      try {
        await this.o.ready;
        [this.tools, this.tunnel, this.hasGit] = await Promise.all([
          this.o.detect?.() ?? detectProviders(!!this.o.mock, {}, undefined, true),
          hasTunnel(),
          git(homedir(), ['--version']).then(() => true, () => false),
        ]);
        await writeJson(this.toolsFile, { tools: this.tools, tunnel: this.tunnel }).catch(() => {});
      } finally {
        this.looking = undefined;
      }
      this.applyProfile();
      this.tell({ type: 'boot', boot: await this.snapshot() });
    })();
    return this.looking;
  }

  private get found(): ProviderInfo[] {
    return withChoices(this.tools, this.profile?.models, this.profile?.customCommand);
  }

  private async snapshot(): Promise<Boot> {
    return {
      profile: { ...this.profile!, memberKey: undefined, phone: undefined },
      found: this.found,
      looking: !!this.looking,
      teams: (await savedTeams(this.home)).map(({ team, name, host, solo, usedAt }) => ({ team, name, host, solo, usedAt })),
      tunnel: this.tunnel || !!meetingServer(),
      meeting: !!meetingServer(),
      git: this.hasGit,
      keys: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'].filter((k) => process.env[k]),
      platform: process.platform,
      version: this.o.version,
      catalog: CONNECTOR_CATALOG,
      phone: !!this.profile!.phone,
    };
  }

  async boot(): Promise<Boot> {
    if (!this.profile) {
      this.profile = await loadProfile(this.profileFile);
      // What was here last time, until the new answers are in.
      const last = await readFile(this.toolsFile, 'utf8').then((s) => JSON.parse(s) as { tools: ProviderInfo[]; tunnel: boolean }).catch(() => null);
      if (Array.isArray(last?.tools)) [this.tools, this.tunnel] = [last.tools, !!last.tunnel];
      void this.look().catch(() => {});
    }
    return this.snapshot();
  }

  async detect(): Promise<Boot> {
    this.profile ??= await loadProfile(this.profileFile);
    await this.look();
    return this.snapshot();
  }

  /** Tools this laptop offers to the team. */
  private providers(): ProviderInfo[] {
    return this.found.filter((p) => !this.profile?.off?.includes(p.id));
  }

  private applyProfile(): void {
    if (this.team && !this.isPractice) this.team.agent.setProfile(this.profile!, this.providers());
  }

  async saveProfile(p: Profile): Promise<Boot> {
    if (!p.name?.trim()) throw new Error('Type your name.');
    for (const c of p.connectors) {
      const err = validateConnector(c);
      if (err) throw new Error(`${c.name}: ${err}`);
    }
    this.profile = { ...p, ...(p.workers ? { workers: cleanWorkers(p.workers) } : {}), name: p.name.trim().slice(0, 40), memberId: this.profile?.memberId ?? p.memberId, memberKey: this.profile?.memberKey, phone: this.profile?.phone };
    await saveProfile(this.profile, this.profileFile);
    this.applyProfile();
    const boot = await this.snapshot();
    this.tell({ type: 'boot', boot });
    return boot;
  }

  async checkRepo(url: string) {
    if (!url.trim()) return { ok: false, empty: false, error: 'Paste the address of the repository.' };
    return checkRemote(url.trim());
  }

  async pickFolder(): Promise<string | null> {
    return (await this.o.pickFolder?.()) ?? null;
  }

  /* ---------------------------------------------------------------- ways in and out */

  private options(): TeamOptions {
    return {
      profile: this.profile!,
      providers: this.providers(),
      approve: (r, s) => this.approve(r, s),
      usage: new UsageBook(join(this.home, 'usage.json')),
      mcp: this.o.mcp,
      home: this.home,
      page: this.o.page,
      onPhone: (method, args) => this.onPhone(method, args),
      log: (line) => this.tell({ type: 'log', line, at: Date.now() }),
      ...this.o.team,
    };
  }

  private async enter(open: () => Promise<Team>, practice = false): Promise<void> {
    if (this.team || this.opening) throw new Error('Leave the open team first.');
    this.opening = true;
    try {
      await this.boot();
      // Practice needs no AI tool, so it does not wait for them.
      if (!practice) await this.looking;
      await this.o.ready;
      if (!(await git(homedir(), ['--version']).then(() => true, () => false))) throw new Error('Git is not installed on this laptop. Install it from git-scm.com, then press Check again.');
      const team = await open();
      this.team = team;
      this.isPractice = practice;
      team.on('state', () => this.changed());
      team.on('status', () => (this.changed(), this.tellPhones()));
      team.on('phones', (n: number) => n && void this.greetPhones());
      team.on('log', (line: string) => this.tell({ type: 'log', line, at: Date.now() }));
      team.on('activity', (member, worker, taskId, a) => this.tell({ type: 'activity', member, worker, taskId, a }));
      team.on('message', (m, to) => {
        this.tell({ type: 'message', m, to });
        this.changed();
      });
      this.tell({ type: 'team', view: this.view() });
    } finally {
      this.opening = false;
    }
  }

  async host(o: HostOptions): Promise<void> {
    if (o.connect === 'server' && !/^wss?:\/\/.+/.test(o.relay?.trim() ?? '')) throw new Error('The address of the meeting server starts with wss:// or ws://.');
    await this.enter(() => Team.host(this.options(), { name: o.name, remote: o.remote, alone: o.alone, online: o.connect === 'online', relay: o.connect === 'server' ? o.relay!.trim() : undefined }));
  }

  /** The whole app with pretend agents: real git, real scheduling, no AI and no tokens. */
  async practice(): Promise<void> {
    const script = { CREW_MOCK_MS: '900', CREW_MOCK_CHAT: '1', CREW_MOCK_PLAN: JSON.stringify(PRACTICE_PLAN) };
    this.script = Object.keys(script).filter((k) => process.env[k] === undefined);
    for (const k of this.script) process.env[k] = script[k as keyof typeof script];
    await this.enter(() => {
      const o = this.options();
      return Team.host(
        { ...o, providers: [{ id: 'mock', version: 'practice', models: ['practice-fast', 'practice-careful'], efforts: { 'practice-careful': ['low', 'high'] } }], usage: undefined, profile: { ...o.profile, autoApprove: true, connectors: [], maxWorkers: 4, workers: [{ name: '', provider: 'mock' }, { name: '', provider: 'mock' }, { name: '', provider: 'mock' }] } },
        { name: 'Practice', alone: true },
      );
    }, true);
  }

  async join(o: { invite?: string; relay?: string; team?: string; pass?: string }): Promise<void> {
    const invite = o.invite?.trim();
    const relay = o.relay?.trim() ?? '';
    if (!invite && !/^wss?:\/\//.test(relay)) throw new Error('The address starts with ws:// or wss://. It is easier to paste the invite link.');
    const w = invite ? { invite } : { relay, team: o.team?.trim() ?? '', passcode: o.pass?.trim() ?? '' };
    await this.enter(() => Team.join(this.options(), w));
  }

  async open(code: string): Promise<void> {
    const saved = (await savedTeams(this.home)).find((t) => t.team === code);
    if (!saved) throw new Error('That team is not on this laptop any more.');
    await this.enter(() => Team.open(this.options(), saved));
  }

  async forget(code: string): Promise<Boot> {
    if (this.team?.code === code) throw new Error('Leave the team first.');
    await forgetTeam(code, this.home);
    return this.snapshot();
  }

  async leave(): Promise<void> {
    const team = this.team;
    if (!team) return;
    this.team = undefined;
    for (const a of this.asks.splice(0)) a.done(false);
    const { code } = team;
    await team.leave();
    // Practice teams are not worth keeping.
    if (this.isPractice) await forgetTeam(code, this.home).catch(() => {});
    for (const k of this.script.splice(0)) delete process.env[k];
    this.isPractice = false;
    this.tell({ type: 'asks', asks: [] });
    this.tell({ type: 'team', view: null });
    this.tell({ type: 'boot', boot: await this.snapshot() });
  }

  /** The app is closing. */
  async quit(): Promise<void> {
    await this.leave().catch(() => {});
    killAll();
  }

  async wake(): Promise<void> {
    await this.team?.wake();
  }

  /** Something runs on this laptop, so it should not fall asleep. */
  get busy(): boolean {
    return !!this.team && (this.team.agent.running().length > 0 || (!!this.team.hub && ['planning', 'running'].includes(this.team.hub.phase)));
  }

  /* ---------------------------------------------------------------- what the window shows */

  private changed(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const view = this.view();
      if (view) this.tell({ type: 'team', view });
    }, 40);
  }

  private view(): TeamView | null {
    const t = this.team;
    if (!t?.agent.state) return null;
    return {
      state: { ...t.agent.state, ownerToken: '' },
      me: t.memberId,
      status: t.status,
      code: t.code,
      passcode: t.passcode,
      invite: t.invite(),
      solo: t.solo,
      practice: this.isPractice,
      brief: t.agent.brief.text,
      history: t.agent.history,
    };
  }

  async current() {
    return { view: this.view(), asks: this.openAsks() };
  }

  private openAsks = (): Ask[] => this.asks.map(({ id, at, req }) => ({ id, at, req }));

  private approve(req: ApprovalRequest, signal: AbortSignal): Promise<boolean> {
    if (this.profile?.autoApprove) return Promise.resolve(true);
    return new Promise((resolve) => {
      const id = newId();
      const done = (ok: boolean) => {
        this.asks = this.asks.filter((a) => a.id !== id);
        resolve(ok);
        this.tell({ type: 'asks', asks: this.openAsks() });
      };
      this.asks.push({ id, at: Date.now(), req, done });
      signal.addEventListener('abort', () => done(false), { once: true });
      this.tell({ type: 'asks', asks: this.openAsks() });
      this.emit('ask', req);
    });
  }

  async answer(id: string, ok: boolean, always = false): Promise<void> {
    if (ok && always) {
      await this.saveProfile({ ...this.profile!, autoApprove: true });
      for (const a of [...this.asks]) a.done(true);
    } else this.asks.find((a) => a.id === id)?.done(ok);
  }

  /* ---------------------------------------------------------------- this person's phones */

  async setPhone(password: string | null): Promise<Boot> {
    await this.boot();
    if (password !== null && password.trim().length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters.`);
    this.profile = { ...this.profile!, phone: password === null ? undefined : phoneAccess(this.profile!.memberId!, password) };
    await saveProfile(this.profile, this.profileFile);
    this.team?.agent.setPhone(this.profile.phone);
    const boot = await this.snapshot();
    this.tell({ type: 'boot', boot });
    return boot;
  }

  private tellPhones(): void {
    this.team?.agent?.news({ type: 'laptop', problem: this.team.status.problem, practice: this.isPractice, solo: this.team.solo });
  }

  private async greetPhones(): Promise<void> {
    this.tellPhones();
    this.team?.agent.news({ type: 'asks', asks: this.openAsks() });
    this.team?.agent.news({ type: 'boot', boot: forPhone(await this.snapshot()) });
  }

  /** What a phone may do on this laptop. The main laptop checked the sign-in; the limits are checked here. */
  private async onPhone(method: string, args: unknown[]): Promise<unknown> {
    const [a, b] = args;
    switch (method as PhoneMethod) {
      case 'boot':
        return forPhone(await this.boot());
      case 'detect':
        return forPhone(await this.detect());
      case 'saveProfile':
        return forPhone(await this.saveProfile(this.phoneSettings(a as Partial<Profile>)));
      case 'answer':
        return this.answer(String(a), b === true); // "always" is only for the laptop itself
      case 'stopTask':
        return this.stopTask(String(a));
      case 'goOnline':
        return this.goOnline();
      case 'checkAgain':
        return this.checkAgain();
      case 'skills':
        return this.skills();
      case 'saveSkill':
        return this.saveSkill(String(a), String(b));
      case 'removeSkill':
        return this.removeSkill(String(a));
      case 'shareSkill':
        return this.shareSkill(String(a));
      default:
        throw new Error('That is only possible on the laptop.');
    }
  }

  private phoneSettings(wanted: Partial<Profile>): Profile {
    const now = this.profile!;
    const next: Record<string, unknown> = { ...now };
    for (const k of PHONE_SETTINGS) if (wanted && k in wanted) next[k] = wanted[k];
    const p = next as unknown as Profile;
    // A phone can take commands away from a worker, not give it more.
    p.workers = p.workers?.map((w) => {
      const c = strictest(now.workers?.find((x) => x.id === w.id)?.commands ?? 'all', w.commands ?? 'all');
      return { ...w, commands: c === 'all' ? undefined : c };
    });
    if (p.maxWorkers !== undefined) p.maxWorkers = Math.min(MAX_WORKERS, Math.max(1, Math.round(Number(p.maxWorkers)) || 1));
    return p;
  }

  /* ---------------------------------------------------------------- the open team */

  private get open_(): Team {
    if (!this.team) throw new Error('No team is open.');
    return this.team;
  }

  async command(c: CrewCommand): Promise<void> {
    await this.open_.command(c);
  }
  async say(to: string, text: string, replyTo?: string): Promise<void> {
    this.open_.agent.say(to, text, replyTo);
  }
  async stopTask(taskId: string): Promise<void> {
    this.open_.agent.stopTask(taskId);
  }
  async goOnline(): Promise<void> {
    await this.open_.goOnline();
  }
  async openWifi(): Promise<void> {
    await this.open_.openWifi();
  }
  async checkAgain(): Promise<void> {
    await this.open_.agent.checkAgain();
    this.changed();
  }

  async openResult(): Promise<string> {
    const s = this.open_.agent.state!;
    const name = s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
    const base = this.o.results ?? join(homedir(), 'ForgeCrew');
    const dir = join(base, `${name}-${s.team.toLowerCase()}`);
    await mkdir(base, { recursive: true });
    if (!existsSync(join(dir, '.git'))) await git(base, ['clone', '--branch', s.integration, s.remote, dir]);
    else {
      await git(dir, ['fetch', 'origin']);
      try {
        await git(dir, ['merge', '--ff-only', `origin/${s.integration}`]);
      } catch {
        throw new Error(`You changed files in ${dir}, so the newest work was not copied over them. Commit or move your changes, then try again.`);
      }
    }
    this.o.openPath?.(dir);
    return dir;
  }

  /* ---------------------------------------------------------------- skills */

  skills = () => localSkills();

  async saveSkill(name: string, content: string) {
    await saveSkill(name, content);
    if (this.profile && !this.profile.skills?.includes(name)) await this.saveProfile({ ...this.profile, skills: [...(this.profile.skills ?? []), name] });
    return localSkills();
  }

  async removeSkill(name: string) {
    await removeSkill(name);
    return localSkills();
  }

  async shareSkill(name: string): Promise<void> {
    const s = (await localSkills()).find((x) => x.name === name);
    if (!s) throw new Error('That skill is not on this laptop any more.');
    await this.open_.command({ do: 'share-skill', name, content: await readFile(s.path, 'utf8') });
  }

  async openLink(url: string): Promise<void> {
    if (/^https:\/\//.test(url)) this.o.openLink?.(url);
  }
}
