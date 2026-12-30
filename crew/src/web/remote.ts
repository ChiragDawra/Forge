// The team, seen from a phone. It offers the window the same calls as the app on a laptop (CrewApi),
// so both show the same screens. Orders and messages go to the main laptop; what concerns the
// person's own laptop is passed on to it. How signing in works is described in src/core/phone.ts.
import { makeInvite, normalizeTeamCode, phoneText, type PhoneNews } from '../core/phone.js';
import type { AgentToHub, CrewCommand, HubToAgent, Message, RelayIn, RelayOut, TeamState } from '../core/protocol.js';
import type { LinkStatus } from '../core/team.js';
import type { AppEvent, Ask, Boot, CrewBridge, HostOptions, Profile, SkillInfo, TeamView } from '../desktop/api.js';
import { deviceFrom, newDevice, open, passwordKey, roomKeys, seal, sign, toBase64Url, type RoomKeys, type SignKey } from './crypto.js';

/** What a phone keeps to come back without the password. */
export interface Saved {
  relay: string;
  /** Another address of the same team, for when the first one does not answer: at home and on the way. */
  other?: string;
  team: string;
  pass: string;
  member: string;
  /** As the person typed it. */
  who: string;
  /** Secret half of the phone's own key. */
  secret: string;
}

export interface SignIn {
  relay: string;
  team: string;
  pass: string;
  /** Name or member id. */
  who: string;
  password: string;
}

export interface RemoteOptions {
  /** What this phone is called in the list on the laptop. */
  device: string;
  /** Called with what to keep, or null to forget it. */
  keep?: (s: Saved | null) => void;
  socket?: (url: string) => WebSocket;
  openLink?: (url: string) => void;
}

/** Why somebody could not sign in, in words, and a code for the form. */
export class SignInError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

const PING_MS = 10_000;
/** An address in another network does not refuse, it stays silent. */
const REACH_MS = 12_000;
const NOBODY = 'No answer from that address. Is the app open on the main laptop, and is this phone on the same Wi-Fi?';
const onlyThere = async (): Promise<never> => {
  throw new Error('That is only possible in the app on a laptop.');
};

/** The repository of the team as a web page, if it is on a server that has one. */
export function webAddress(remote: string, branch: string): string | undefined {
  const m = remote.match(/^(?:https:\/\/(?:[^@/]*@)?|git@|ssh:\/\/git@)(github\.com|gitlab\.com|codeberg\.org)[/:](.+?)(?:\.git)?\/?$/);
  if (!m) return undefined;
  return `https://${m[1]}/${m[2]}/${m[1] === 'github.com' ? 'tree' : m[1] === 'gitlab.com' ? '-/tree' : 'src/branch'}/${branch}`;
}

export class Remote implements CrewBridge {
  /** Tells the window that it runs on the phone page (renderer/bridge.ts). */
  readonly web = true;
  /** Why this phone was signed out, for a screen that comes up later. */
  over = '';
  private listeners = new Set<(e: AppEvent) => void>();
  private ws?: WebSocket;
  private keys?: RoomKeys;
  private device?: SignKey;
  private saved?: Saved;
  /** Only while the person signs in. */
  private trying?: SignIn & { ok: () => void; no: (e: SignInError) => void };

  private peer = '';
  private heard = 0;
  private tries = 0;
  private retry?: ReturnType<typeof setTimeout>;
  private beat?: ReturnType<typeof setInterval>;
  private reach?: ReturnType<typeof setTimeout>;
  private ready = false;
  private link: LinkStatus = 'reconnecting';
  private words = 'Connecting';

  private state?: TeamState;
  private brief = '';
  private history: Message[] = [];
  private asks: Ask[] = [];
  private lastBoot?: Boot;
  private laptop: Omit<Extract<PhoneNews, { type: 'laptop' }>, 'type'> = { practice: false, solo: false };
  private calls = new Map<string, { ok: (v: unknown) => void; no: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private n = 0;

  constructor(private o: RemoteOptions) {}

  on(fn: (e: AppEvent) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }
  private emit(e: AppEvent): void {
    for (const l of this.listeners) l(e);
  }

  get signedIn(): boolean {
    return !!this.state;
  }

  /* ---------------------------------------------------------------- in and out */

  async signIn(l: SignIn): Promise<void> {
    this.drop();
    const team = normalizeTeamCode(l.team);
    this.keys = await roomKeys(team, l.pass.trim());
    this.device = newDevice();
    this.saved = undefined;
    try {
      await new Promise<void>((ok, no) => {
        this.trying = { ...l, team, pass: l.pass.trim(), who: l.who.trim(), ok, no };
        this.connect(l.relay);
      });
    } catch (e) {
      this.drop();
      throw e;
    } finally {
      this.trying = undefined;
    }
  }

  /** Come back with what this phone kept. Shows the team as soon as it answers. */
  async resume(s: Saved): Promise<void> {
    this.saved = s;
    this.device = deviceFrom(s.secret);
    this.keys = await roomKeys(s.team, s.pass);
    this.connect(s.relay);
  }

  /** Sign out: the team forgets this phone, and this phone forgets the team. */
  async leave(): Promise<void> {
    if (this.ready && this.device) await Promise.race([this.command({ do: 'sign-out', phone: this.device.pub }).catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
    this.signedOut();
  }

  private signedOut(reason?: string): void {
    this.drop();
    this.saved = undefined;
    this.device = undefined;
    this.o.keep?.(null);
    this.emit({ type: 'asks', asks: [] });
    this.emit({ type: 'team', view: null });
    this.over = reason ?? '';
    if (reason) this.emit({ type: 'signed-out', reason });
  }

  private drop(): void {
    clearTimeout(this.retry);
    clearTimeout(this.reach);
    clearInterval(this.beat);
    const ws = this.ws;
    this.ws = undefined;
    ws?.close();
    this.ready = false;
    this.tries = 0;
    this.state = undefined;
    this.asks = [];
    this.history = [];
    this.lastBoot = undefined;
    this.failCalls('Signed out.');
  }

  /* ---------------------------------------------------------------- the connection */

  private get at(): { relay: string; team: string } {
    return this.saved ?? this.trying!;
  }

  private connect(relay = this.at.relay): void {
    clearTimeout(this.retry);
    clearInterval(this.beat);
    const old = this.ws;
    this.ws = undefined;
    old?.close();
    this.ready = false;
    let ws: WebSocket;
    try {
      ws = (this.o.socket ?? ((u) => new WebSocket(u)))(`${relay.replace(/\/+$/, '')}/t/${this.at.team}`);
    } catch {
      // A page that came over https may not talk to a plain ws:// address.
      return this.failed('This page cannot reach that address. Open the newest link from your laptop.', 'address');
    }
    this.ws = ws;
    this.heard = Date.now();
    ws.onopen = () => this.raw({ t: 'join', team: this.at.team, auth: this.keys!.auth, name: this.o.device });
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      this.heard = Date.now();
      if (e.data === 'pong') return;
      try {
        this.onFrame(JSON.parse(String(e.data)) as RelayOut);
      } catch {
        /* not for us, or made with another passcode */
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.failed(NOBODY, 'unreachable');
    };
    ws.onerror = () => {}; // onclose follows
    clearTimeout(this.reach);
    this.reach = setTimeout(() => this.ws === ws && ws.readyState !== 1 && this.failed(NOBODY, 'unreachable'), REACH_MS);
    this.beat = setInterval(() => {
      if (Date.now() - this.heard > PING_MS * 2.5) return this.failed('The connection was lost.', 'unreachable');
      if (ws.readyState === 1) ws.send('ping');
    }, PING_MS);
  }

  /** Phones freeze pages in the background. Coming back should not wait for the next try. */
  wake(): void {
    if (!this.saved) return;
    if (this.ws?.readyState === 1 && Date.now() - this.heard < PING_MS * 1.5) return this.ws.send('ping');
    this.tries = 0;
    this.connect();
  }

  private failed(why: string, code: string): void {
    clearInterval(this.beat);
    const ws = this.ws;
    this.ws = undefined;
    ws?.close();
    this.ready = false;
    this.failCalls('The connection was lost. Try again when it is back.');
    if (this.trying) return this.trying.no(new SignInError(why, code));
    if (!this.saved) return;
    const { relay, other } = this.saved;
    if (other) this.saved = { ...this.saved, relay: other, other: relay };
    const wait = Math.min(8000, 500 * 2 ** Math.min(this.tries++, 4));
    this.retry = setTimeout(() => this.connect(), wait);
    this.show('reconnecting', code === 'address' ? why : this.tries > 4 ? 'No connection to the team. If it moved to another laptop, open the new link from there' : 'Connecting again');
  }

  private failCalls(why: string): void {
    for (const c of this.calls.values()) (clearTimeout(c.timer), c.no(new Error(why)));
    this.calls.clear();
  }

  private raw(m: RelayIn): void {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
  }
  private send(m: AgentToHub): void {
    this.raw({ t: 'msg', data: seal(this.keys!.enc, m) });
  }

  private onFrame(m: RelayOut): void {
    switch (m.t) {
      case 'joined':
        this.peer = m.id;
        if (m.hub) this.introduce();
        else this.waitForHub();
        return;
      case 'hub-back':
        return this.introduce();
      case 'hub-left':
        this.ready = false;
        this.failCalls('The main laptop left. Try again in a moment.');
        return this.waitForHub();
      case 'error':
        return this.failed(m.message, m.code);
      case 'msg':
        return this.onMessage(open<HubToAgent>(this.keys!.enc, m.data));
    }
  }

  private waitForHub(): void {
    if (this.trying) return this.trying.no(new SignInError('The main laptop is not connected right now. Open Forge Crew there, then try again.', 'no-hub'));
    this.show('reconnecting', 'The main laptop is gone. The team picks the next one');
  }

  private introduce(): void {
    if (this.trying) return this.send({ type: 'phone-find', who: this.trying.who });
    if (this.saved) this.login(this.saved.member, 'device', this.device!);
  }

  private login(member: string, by: 'password' | 'device', key: SignKey): void {
    this.send({ type: 'phone-login', member, device: this.device!.pub, name: this.o.device, by, sig: sign(key, phoneText(this.at.team, this.peer, member, this.device!.pub)) });
  }

  /* ---------------------------------------------------------------- what the main laptop says */

  private onMessage(m: HubToAgent): void {
    switch (m.type) {
      case 'phone-found': {
        const t = this.trying;
        const peer = this.peer;
        if (t) void passwordKey(m.member, t.password).then((key) => this.trying === t && this.peer === peer && this.login(m.member, 'password', key));
        return;
      }
      case 'phone-in': {
        const { relay, team, pass, who } = this.trying ?? this.saved!;
        this.saved = { relay, other: this.saved?.other, team, pass, who, member: m.member, secret: toBase64Url(this.device!.secret) };
        this.o.keep?.(this.saved);
        this.ready = true;
        this.tries = 0;
        this.brief = m.brief.text;
        this.history = m.history;
        this.state = m.state;
        this.learn(m.state.relay);
        this.trying?.ok();
        return this.show('online', 'Connected');
      }
      case 'phone-out':
        if (this.trying) return this.trying.no(new SignInError(m.reason, m.code));
        return this.signedOut(m.reason);
      case 'phone-result': {
        const c = this.calls.get(m.id);
        this.calls.delete(m.id);
        clearTimeout(c?.timer);
        if (m.ok) c?.ok(m.value);
        else c?.no(new Error(m.error ?? 'That did not work.'));
        return;
      }
      case 'phone-news':
        return this.onNews(m.news);
      case 'moved':
        if (!this.saved || m.relay === this.saved.relay) return;
        this.saved = { ...this.saved, relay: m.relay, other: undefined };
        this.o.keep?.(this.saved);
        this.tries = 0;
        return this.connect();
    }
    if (!this.ready) return; // everything below is for the whole team, and this phone is not in yet
    switch (m.type) {
      case 'state':
        if (this.state && m.state.epoch < this.state.epoch) return;
        this.state = m.state;
        this.learn(m.state.relay);
        return this.changed();
      case 'brief':
        this.brief = m.text;
        return this.changed();
      case 'activity':
        return this.emit({ type: 'activity', member: m.member, worker: m.worker, taskId: m.taskId, a: m.a });
      case 'log':
        return this.emit({ type: 'log', line: m.line, at: Date.now() });
      case 'msg':
        this.history = [...this.history, m.message].slice(-300);
        this.emit({ type: 'message', m: m.message, to: m.deliverTo });
        return this.changed();
    }
  }

  /** The team says where it can be reached. That may be another way than the one this phone took. */
  private learn(relay: string): void {
    const s = this.saved;
    if (!s || relay === s.relay || relay === s.other || /^ws:\/\/(127\.|localhost)/.test(relay)) return;
    this.saved = { ...s, other: relay };
    this.o.keep?.(this.saved);
  }

  private onNews(news: PhoneNews): void {
    if (news.type === 'boot') {
      this.lastBoot = news.boot as Boot;
      this.emit({ type: 'boot', boot: this.lastBoot });
    } else if (news.type === 'asks') {
      this.asks = news.asks as Ask[];
      this.emit({ type: 'asks', asks: this.asks });
    } else {
      this.laptop = { problem: news.problem, practice: news.practice, solo: news.solo };
      this.changed();
    }
  }

  private show(link: LinkStatus, words: string): void {
    this.link = link;
    this.words = words;
    if (this.state) this.changed();
    else this.emit({ type: 'waiting', text: words });
  }

  private changed(): void {
    const view = this.view();
    if (view) this.emit({ type: 'team', view });
  }

  private view(): TeamView | null {
    if (!this.state || !this.saved) return null;
    const { team, pass, member } = this.saved;
    const s = this.state;
    return {
      state: { ...s, ownerToken: '' },
      me: member,
      status: { link: this.link, text: this.words, host: s.hub === member, via: s.via, problem: this.laptop.problem },
      code: team,
      passcode: pass,
      invite: makeInvite(s.relay, team, pass),
      solo: this.laptop.solo,
      practice: this.laptop.practice,
      remote: true,
      brief: this.brief,
      history: this.history,
    };
  }

  /* ---------------------------------------------------------------- CrewApi */

  private call<T>(method: string, args: unknown[], ms = 130_000): Promise<T> {
    if (!this.ready) return Promise.reject(new Error('Not connected to the team right now.'));
    const id = String(++this.n);
    return new Promise<T>((ok, no) => {
      const timer = setTimeout(() => (this.calls.delete(id), no(new Error('The main laptop did not answer.'))), ms);
      this.calls.set(id, { ok: ok as (v: unknown) => void, no, timer });
      this.send({ type: 'phone-call', id, method, args });
    });
  }

  async current(): Promise<{ view: TeamView | null; asks: Ask[] }> {
    return { view: this.view(), asks: this.asks };
  }
  /** Before the laptop has told us, or while it is off, there is only the name. */
  async boot(): Promise<Boot> {
    const name = this.state?.members.find((m) => m.id === this.saved?.member)?.name ?? '';
    return this.lastBoot ?? { profile: { name, connectors: [] }, found: [], looking: false, teams: [], tunnel: false, meeting: false, git: true, keys: [], platform: 'web', version: '', catalog: [], phone: true };
  }
  command = (c: CrewCommand) => this.call<void>('command', [c], c.do === 'plan' ? 45 * 60_000 : 90_000);
  say = (to: string, text: string, replyTo?: string) => this.call<void>('say', [to, text, replyTo]);
  detect = () => this.call<Boot>('detect', []);
  saveProfile = (p: Profile) => this.call<Boot>('saveProfile', [p]);
  answer = (id: string, ok: boolean) => this.call<void>('answer', [id, ok]);
  stopTask = (id: string) => this.call<void>('stopTask', [id]);
  goOnline = () => this.call<void>('goOnline', []);
  checkAgain = () => this.call<void>('checkAgain', []);
  skills = () => this.call<SkillInfo[]>('skills', []);
  saveSkill = (name: string, content: string) => this.call<SkillInfo[]>('saveSkill', [name, content]);
  removeSkill = (name: string) => this.call<SkillInfo[]>('removeSkill', [name]);
  shareSkill = (name: string) => this.call<void>('shareSkill', [name]);

  /** On a laptop this opens a folder; here it opens the branch on the git server. */
  async openResult(): Promise<string> {
    const url = this.state && webAddress(this.state.remote, this.state.integration);
    if (!url) throw new Error('This team keeps its repository on a laptop, so the result can only be opened there.');
    this.o.openLink?.(url);
    return url;
  }
  async openLink(url: string): Promise<void> {
    if (/^https:\/\//.test(url)) this.o.openLink?.(url);
  }

  checkRepo = onlyThere;
  pickFolder = onlyThere;
  host = onlyThere as (o: HostOptions) => Promise<void>;
  practice = onlyThere;
  join = onlyThere;
  open = onlyThere;
  forget = onlyThere;
  openWifi = onlyThere;
  setPhone = onlyThere;
}
