// The main laptop's side of the phone page: who may sign in, which phones are signed in, and who
// answers what they ask. Orders and messages count as if they came from the person's laptop; what
// concerns that laptop itself is passed on to it, and it decides what a phone may change there.
import { checkText } from './identity.js';
import { MAX_PHONES, PHONE_METHODS, phoneText, type PhoneAccess, type PhoneInfo, type PhoneOut, type PhoneToHub } from './phone.js';
import { newId, type AgentToHub, type CrewCommand, type HubToAgent } from './protocol.js';

/** What the hub does for this part. */
export interface PhonesHost {
  team: string;
  send(peer: string, m: HubToAgent): void;
  /** By id or by name. */
  find(who: string): { id: string; name: string } | undefined;
  /** The connection of somebody's laptop, while it has one. */
  laptopOf(member: string): string | undefined;
  welcome(): Pick<Extract<HubToAgent, { type: 'phone-in' }>, 'state' | 'brief' | 'history'>;
  command(member: string, c: CrewCommand): Promise<void>;
  say(member: string, to: string, text: string, replyTo?: string): void;
  /** Tell everyone the new state, soon or at once. */
  changed(): void;
  flush(): void;
  log(line: string): void;
}

const MAX_TRIES = 5;
const LOCK_MS = 60_000;
const CALL_MS = 120_000;
const KEY = /^[\w-]{43}$/;

export class Phones {
  /** Signed in, connected or not. Part of the team's state. */
  list: PhoneInfo[] = [];
  private access = new Map<string, PhoneAccess>();
  /** Connected right now, by the relay's number. */
  private here = new Map<string, { member: string; pub: string }>();
  private wrong = new Map<string, { n: number; since: number }>();
  private calls = new Map<string, { peer: string; id: string; member: string; timer: NodeJS.Timeout }>();

  constructor(private host: PhonesHost) {}

  /** A laptop said hello or changed its settings. Without `a` its person cannot sign in from a phone. */
  setAccess(member: string, a: PhoneAccess | undefined): void {
    const ok = a && typeof a.id === 'string' && KEY.test(a.pub) ? { id: a.id, pub: a.pub } : undefined;
    if (ok) this.access.set(member, ok);
    else this.access.delete(member);
    this.drop((p) => p.member === member && p.set !== ok?.id, 'The password was changed or switched off on your laptop.');
    this.count(member);
  }

  /** Returns true when the message was from a phone. */
  onMessage(peer: string, m: AgentToHub): boolean {
    if (m.type === 'phone-find') this.onFind(peer, m);
    else if (m.type === 'phone-login') this.onLogin(peer, m);
    else if (m.type === 'phone-call') this.onCall(peer, m);
    else return false;
    return true;
  }

  onLeave(peer: string): void {
    const p = this.here.get(peer);
    if (!p) return;
    this.here.delete(peer);
    this.count(p.member);
  }

  /** The person signs one of their phones out. */
  signOut(member: string, pub: string): void {
    if (!this.list.some((p) => p.member === member && p.pub === pub)) throw new Error('That phone is not signed in any more.');
    this.drop((p) => p.member === member && p.pub === pub, 'This phone was signed out.');
  }

  /** An answer or news from the laptop of `member`. */
  fromLaptop(member: string, m: Extract<AgentToHub, { type: 'phone-result' | 'phone-news' }>): void {
    if (m.type === 'phone-news') {
      for (const [peer, p] of this.here) if (p.member === member) this.host.send(peer, { type: 'phone-news', news: m.news });
      return;
    }
    const c = this.calls.get(m.id);
    if (!c || c.member !== member) return;
    clearTimeout(c.timer);
    this.calls.delete(m.id);
    this.host.send(c.peer, { type: 'phone-result', id: c.id, ok: m.ok, value: m.value, error: m.error });
  }

  close(): void {
    for (const c of this.calls.values()) clearTimeout(c.timer);
    this.calls.clear();
  }

  /* ---------------------------------------------------------------- signing in */

  private out(peer: string, code: PhoneOut, reason: string): void {
    this.host.send(peer, { type: 'phone-out', code, reason });
  }

  private onFind(peer: string, m: Extract<PhoneToHub, { type: 'phone-find' }>): void {
    const who = String(m.who ?? '').trim().slice(0, 64);
    const member = this.host.find(who);
    if (member) this.host.send(peer, { type: 'phone-found', member: member.id, name: member.name });
    else this.out(peer, 'unknown', `Nobody called "${who}" is in this team. Use your name as the app on your laptop shows it.`);
  }

  private onLogin(peer: string, m: Extract<PhoneToHub, { type: 'phone-login' }>): void {
    const member = this.host.find(String(m.member));
    const device = String(m.device);
    if (!member || member.id !== m.member || !KEY.test(device)) return this.out(peer, 'unknown', 'This team does not know you. Sign in again.');
    const text = phoneText(this.host.team, peer, member.id, device);

    if (m.by === 'device') {
      const known = this.list.some((p) => p.pub === device && p.member === member.id);
      if (!known || !checkText(device, text, m.sig)) return this.out(peer, 'signed-out', 'This phone is not signed in any more. Type your password again.');
    } else {
      const access = this.access.get(member.id);
      if (!access) return this.out(peer, 'off', this.host.laptopOf(member.id) ? 'Phone access is off. Switch it on in the app on your laptop: Toolbox, Phone.' : 'Your laptop has to be connected to the team the first time you sign in here.');
      const now = Date.now();
      const w = this.wrong.get(member.id);
      const tries = w && now - w.since < LOCK_MS ? w : { n: 0, since: now };
      if (tries.n >= MAX_TRIES) return this.out(peer, 'locked', 'Too many wrong passwords. Wait a minute, then try again.');
      if (!checkText(access.pub, text, m.sig)) {
        this.wrong.set(member.id, { n: tries.n + 1, since: now });
        return this.out(peer, 'password', 'That password is wrong.');
      }
      this.wrong.delete(member.id);
      const name = String(m.name ?? '').trim().slice(0, 40) || 'Phone';
      this.list = [...this.list.filter((p) => p.pub !== device), { pub: device, member: member.id, name, set: access.id, at: now }];
      const mine = this.list.filter((p) => p.member === member.id);
      const old = new Set(mine.slice(0, Math.max(0, mine.length - MAX_PHONES)));
      this.drop((p) => old.has(p), 'You signed in on other phones, so this one was signed out.');
      this.host.log(`${member.name} signed in from a phone (${name})`);
    }

    this.here.set(peer, { member: member.id, pub: device });
    this.host.send(peer, { type: 'phone-in', member: member.id, ...this.host.welcome() });
    this.count(member.id);
    this.host.changed();
  }

  private drop(which: (p: PhoneInfo) => boolean, reason: string): void {
    const gone = this.list.filter(which);
    if (!gone.length) return;
    this.list = this.list.filter((p) => !gone.includes(p));
    for (const [peer, p] of this.here)
      if (gone.some((g) => g.pub === p.pub && g.member === p.member)) {
        this.here.delete(peer);
        this.out(peer, 'signed-out', reason);
      }
    for (const id of new Set(gone.map((g) => g.member))) this.count(id);
    this.host.changed();
  }

  /** The laptop sends news only while somebody looks. */
  private count(member: string): void {
    const laptop = this.host.laptopOf(member);
    if (laptop) this.host.send(laptop, { type: 'phones', n: [...this.here.values()].filter((p) => p.member === member).length });
  }

  /* ---------------------------------------------------------------- what a phone asks */

  private onCall(peer: string, m: Extract<PhoneToHub, { type: 'phone-call' }>): void {
    const from = this.here.get(peer);
    if (!from) return this.out(peer, 'signed-out', 'This phone is not signed in any more. Type your password again.');
    const id = String(m.id);
    const args = Array.isArray(m.args) ? m.args : [];
    const reply = (ok: boolean, error?: string) => this.host.send(peer, { type: 'phone-result', id, ok, error });

    if (m.method === 'command') {
      // The new state goes first, so the phone already sees the effect when the answer comes.
      void this.host.command(from.member, args[0] as CrewCommand).then(
        () => (this.host.flush(), reply(true)),
        (e) => (this.host.flush(), reply(false, String((e as Error).message ?? e))),
      );
      return;
    }
    if (m.method === 'say') {
      const [to, text, replyTo] = args;
      if (typeof to !== 'string' || typeof text !== 'string' || !text.trim()) return reply(false, 'Write something first.');
      this.host.say(from.member, to, text, typeof replyTo === 'string' ? replyTo : undefined);
      return reply(true);
    }
    if (!(PHONE_METHODS as readonly string[]).includes(m.method)) return reply(false, 'That is only possible on the laptop.');
    const laptop = this.host.laptopOf(from.member);
    if (!laptop) return reply(false, 'Your laptop is not connected right now, and only it can do that.');
    const call = newId();
    const timer = setTimeout(() => this.calls.delete(call) && reply(false, 'Your laptop did not answer.'), CALL_MS);
    timer.unref();
    this.calls.set(call, { peer, id, member: from.member, timer });
    this.host.send(laptop, { type: 'phone-call', id: call, method: m.method, args });
  }
}
