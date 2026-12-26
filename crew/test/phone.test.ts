// The phone page against the real app: a real relay, real git, the practice agent, and the same
// code that runs in the browser (src/web/remote.ts), only with the WebSocket of Node.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { Profile } from '../src/core/connectors.js';
import { phoneAccess } from '../src/core/identity.js';
import { PAGE_HEADERS, pageOf, phoneText, phoneUrl, readPhoneUrl, relayOf, WEBSITE } from '../src/core/phone.js';
import { deriveKeys, newId, newPasscode, newTeamCode, open as openOnLaptop, seal as sealOnLaptop } from '../src/core/protocol.js';
import { startRelay } from '../src/core/relay.js';
import type { AppEvent, Boot, TeamView } from '../src/desktop/api.js';
import { Session, type SessionOptions } from '../src/desktop/session.js';
import { newDevice, open as openBox, passwordKey, roomKeys, seal, sign } from '../src/web/crypto.js';
import { Remote, SignInError, webAddress, type Saved } from '../src/web/remote.js';
import { makeRemote, MOCK, tmp, waitFor } from './helpers.js';

beforeAll(() => {
  process.env.FORGE_CREW_HOME = tmp('phone-home-');
  process.env.CREW_MOCK_MS = '10';
});

const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of closing.splice(0).reverse()) await c();
});

const PASSWORD = 'correct horse';

function laptop(name: string, more: Partial<Profile> = {}, options: Partial<SessionOptions> = {}) {
  const home = tmp(`phone-${name}-`);
  writeFileSync(join(home, 'profile.json'), JSON.stringify({ memberId: newId(), name, connectors: [], ...more }));
  const s = new Session({
    version: '1.0.0',
    detect: async () => MOCK,
    home,
    results: join(home, 'results'),
    team: { port: 0, listen: '127.0.0.1', address: () => '127.0.0.1', timings: { checkMs: 250, pollMs: 100, graceMs: 300, stepMs: 700, challengeMs: 900 }, hub: { graceMs: 600, retryMs: 100 }, saveMs: 200, boxMs: 50 },
    ...options,
  });
  closing.push(() => s.quit());
  let view: TeamView | null = null;
  s.on('event', (e: AppEvent) => e.type === 'team' && (view = e.view));
  return { s, home, view: () => view, profile: () => JSON.parse(readFileSync(join(home, 'profile.json'), 'utf8')) as Profile };
}

function phone(device = 'iPhone') {
  const events: AppEvent[] = [];
  let kept: Saved | null = null;
  const links: string[] = [];
  const r = new Remote({ device, keep: (s) => (kept = s), socket: (u) => new WebSocket(u) as unknown as globalThis.WebSocket, openLink: (u) => links.push(u) });
  r.on((e) => events.push(e));
  closing.push(() => (r as unknown as { drop(): void }).drop());
  const last = <T extends AppEvent['type']>(type: T) => events.filter((e): e is Extract<AppEvent, { type: T }> => e.type === type).at(-1);
  return { r, events, links, kept: () => kept, view: () => last('team')?.view ?? null, asks: () => last('asks')?.asks ?? [], boot: () => last('boot')?.boot as Boot | undefined, out: () => last('signed-out')?.reason };
}

/** What the link or the QR code on the laptop holds. */
const where = (v: TeamView) => ({ relay: v.state.relay, team: v.code, pass: v.passcode });

async function hosted(name = 'Asha', more: Partial<Profile> = {}) {
  const { root, remote } = makeRemote();
  const l = laptop(name, more);
  await l.s.boot();
  await l.s.setPhone(PASSWORD);
  await l.s.host({ name: 'Shop', remote, connect: 'lan' });
  await waitFor(() => !!l.view()?.state.members[0]?.online);
  return { ...l, root, remote };
}

async function signedIn(l: { view: () => TeamView | null }, who: string, device?: string) {
  const p = phone(device);
  await p.r.signIn({ ...where(l.view()!), who, password: PASSWORD });
  return p;
}

const code = (p: Promise<unknown>) => p.then(() => 'in', (e) => (e instanceof SignInError ? e.code : `not a sign-in error: ${e}`));

describe('the same keys in the browser and on the laptop', () => {
  it('opens and seals messages both ways, and gets the same key for the relay', async () => {
    const [team, pass] = [newTeamCode(), newPasscode()];
    const node = deriveKeys(team, pass);
    const web = await roomKeys(team, pass);
    expect(web.auth).toBe(node.auth);
    const value = { text: 'Grüße 👋 नमस्ते', big: 'x'.repeat(200_000) };
    expect(openOnLaptop(node.enc, seal(web.enc, value))).toEqual(value);
    expect(openBox(web.enc, sealOnLaptop(node.enc, value))).toEqual(value);
    const other = await roomKeys(team, `${pass}x`);
    expect(() => openBox(other.enc, sealOnLaptop(node.enc, value))).toThrow();
  });

  it('turns the password into the key the laptop published', async () => {
    const member = newId();
    // The same letter can be typed as one character or as two.
    expect((await passwordKey(member, 'cafe\u0301 geheim')).pub).toBe(phoneAccess(member, 'caf\u00e9 geheim').pub);
    expect((await passwordKey(member, 'another one')).pub).not.toBe(phoneAccess(member, 'caf\u00e9 geheim').pub);
    expect((await passwordKey(newId(), 'caf\u00e9 geheim')).pub).not.toBe(phoneAccess(member, 'caf\u00e9 geheim').pub);
  });
});

describe('addresses and links', () => {
  it('keeps everything secret behind the #', () => {
    const l = { relay: 'wss://a-b.trycloudflare.com', team: 'K7QX-M2PD', pass: 'a&b=c#d', who: 'Asha K' };
    // Online teams use the website, whose address never changes. It cannot reach a team in the local network.
    const online = phoneUrl({ ...l, relay: 'wss://a-b.trycloudflare.com' }, 'https://crew.example/');
    expect(online.startsWith('https://crew.example/#')).toBe(true);
    expect(readPhoneUrl(online.slice(online.indexOf('#')))).toEqual({ ...l, relay: 'wss://a-b.trycloudflare.com' });
    expect(phoneUrl({ ...l, relay: 'ws://192.168.1.4:7420' }, 'https://crew.example').startsWith('http://192.168.1.4:7420/#')).toBe(true);
    const url = phoneUrl(l);
    expect(url.split('#')[0]).toBe('https://a-b.trycloudflare.com/');
    expect(readPhoneUrl(new URL(url).hash)).toEqual({ ...l, relay: undefined });
    expect(pageOf('ws://192.168.1.4:7420/')).toBe('http://192.168.1.4:7420');
  });

  it('understands an address however it is typed', () => {
    expect(relayOf('https://x.example.com/')).toBe('wss://x.example.com');
    expect(relayOf('x.example.com')).toBe('wss://x.example.com');
    expect(relayOf('192.168.1.4:7420', false)).toBe('ws://192.168.1.4:7420');
    expect(relayOf('ws://10.0.0.2:7420')).toBe('ws://10.0.0.2:7420');
  });

  it('finds the branch on the git server', () => {
    expect(webAddress('https://github.com/a/b.git', 'crew/integration')).toBe('https://github.com/a/b/tree/crew/integration');
    expect(webAddress('git@github.com:a/b.git', 'main')).toBe('https://github.com/a/b/tree/main');
    expect(webAddress('https://token@gitlab.com/a/b', 'main')).toBe('https://gitlab.com/a/b/-/tree/main');
    expect(webAddress('/tmp/remote.git', 'main')).toBeUndefined();
  });
});

describe('the page itself', () => {
  it('is served by the relay, with a strict policy, and nothing else from the disk is', async () => {
    const dir = tmp('page-');
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>crew</title>');
    writeFileSync(join(dir, 'assets', 'a-1.js'), 'console.log(1);'.repeat(50));
    writeFileSync(join(dir, 'secret.env'), 'no');
    const relay = await startRelay({ port: 0, host: '127.0.0.1', page: dir, log: () => {} });
    closing.push(() => relay.close());
    const at = `http://127.0.0.1:${relay.port}`;
    const page = await fetch(`${at}/`);
    expect(await page.text()).toContain('<title>crew</title>');
    expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(page.headers.get('cache-control')).toBe('no-cache');
    const js = await fetch(`${at}/assets/a-1.js`);
    expect(js.headers.get('content-encoding')).toBe('gzip');
    expect(js.headers.get('cache-control')).toContain('immutable');
    expect(await js.text()).toContain('console.log(1);');
    expect((await fetch(`${at}/`, { headers: { 'if-none-match': page.headers.get('etag')! } })).status).toBe(304);
    for (const bad of ['/secret.env', '/../package.json', '/%2e%2e/package.json', '/assets/', '/assets/../secret.env']) expect((await fetch(at + bad)).status, bad).toBe(404);
    expect((await fetch(at, { method: 'POST', body: 'x' })).status).toBe(405);
    expect(await (await fetch(`${at}/relay`)).text()).toBe('forge-crew relay ok\n');
  });

  it('sends phones of online teams to an encrypted website, or to none', () => {
    if (WEBSITE) expect(WEBSITE).toMatch(/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    const url = phoneUrl({ relay: 'wss://a-b.trycloudflare.com', team: 'ABCD-EFGH', pass: 'four small green words', who: 'Asha' }, WEBSITE);
    expect(new URL(url).origin).toBe(WEBSITE || 'https://a-b.trycloudflare.com');
    expect(new URL(url).search).toBe(''); // the passcode stays behind the #
    expect(readPhoneUrl(new URL(url).hash)).toMatchObject({ team: 'ABCD-EFGH', pass: 'four small green words', who: 'Asha' });
  });

  it('has the same strict policy on a website of your own', () => {
    const site = JSON.parse(readFileSync('vercel.json', 'utf8'));
    const sent = site.headers.find((h: { source: string }) => h.source === '/(.*)').headers;
    expect(Object.fromEntries(sent.map((h: { key: string; value: string }) => [h.key, h.value]))).toEqual(PAGE_HEADERS);
    const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
    expect(scripts[site.buildCommand.replace('npm run ', '')]).toContain('vite build');
  });
});

describe('signing in', () => {
  it('works with the name, however it is written, and with the id', async () => {
    const asha = await hosted();
    for (const who of ['Asha', ' asha ', asha.view()!.me]) {
      const p = await signedIn(asha, who);
      expect(p.r.signedIn).toBe(true);
      expect(p.view()).toMatchObject({ me: asha.view()!.me, remote: true, code: asha.view()!.code });
    }
  });

  it('shows no secret that only the owner’s laptop has', async () => {
    const asha = await hosted();
    const p = await signedIn(asha, 'Asha');
    await waitFor(() => !!p.boot());
    const seen = JSON.stringify(p.events);
    const mine = asha.profile();
    expect(mine.memberKey).toBeTruthy();
    expect(seen).not.toContain(mine.memberKey!);
    expect(seen).not.toContain(mine.phone!.pub);
    expect(p.view()!.state.ownerToken).toBe('');
  });

  it('says what is wrong: name, password, access switched off', async () => {
    const asha = await hosted();
    const at = where(asha.view()!);
    expect(await code(phone().r.signIn({ ...at, who: 'Nobody', password: PASSWORD }))).toBe('unknown');
    expect(await code(phone().r.signIn({ ...at, who: 'Asha', password: 'wrong password' }))).toBe('password');
    await asha.s.setPhone(null);
    await waitFor(() => !asha.profile().phone);
    expect(await code(phone().r.signIn({ ...at, who: 'Asha', password: PASSWORD }))).toBe('off');
  });

  it('says when the passcode is wrong and when nobody answers', async () => {
    const asha = await hosted();
    const at = where(asha.view()!);
    expect(await code(phone().r.signIn({ ...at, pass: 'nope-nope', who: 'Asha', password: PASSWORD }))).toBe('bad-join');
    expect(await code(phone().r.signIn({ ...at, relay: 'ws://127.0.0.1:9', who: 'Asha', password: PASSWORD }))).toBe('unreachable');
  });

  it('locks after five wrong passwords, also for the right one', async () => {
    const asha = await hosted();
    const at = where(asha.view()!);
    for (let i = 0; i < 5; i++) expect(await code(phone().r.signIn({ ...at, who: 'Asha', password: `wrong password ${i}` }))).toBe('password');
    expect(await code(phone().r.signIn({ ...at, who: 'Asha', password: PASSWORD }))).toBe('locked');
  });

  it('refuses a sign-in that was recorded on another connection', async () => {
    const asha = await hosted();
    const { relay, team, pass } = where(asha.view()!);
    const keys = await roomKeys(team, pass);
    const ws = new WebSocket(relay);
    closing.push(() => ws.close());
    const got: any[] = [];
    ws.on('message', (d) => {
      const m = JSON.parse(String(d));
      got.push(m.t === 'msg' ? openBox(keys.enc, m.data) : m);
    });
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ t: 'join', team, auth: keys.auth, name: 'thief' }));
    await waitFor(() => got.some((m) => m.t === 'joined'));
    const me = asha.view()!.me;
    const device = newDevice();
    const sig = sign(await passwordKey(me, PASSWORD), phoneText(team, 'another-connection', me, device.pub));
    ws.send(JSON.stringify({ t: 'msg', data: seal(keys.enc, { type: 'phone-login', member: me, device: device.pub, name: 'x', by: 'password', sig }) }));
    await waitFor(() => got.some((m) => m.type === 'phone-out'));
    expect(got.find((m) => m.type === 'phone-out').code).toBe('password');
    // Not signed in, so orders do nothing either.
    ws.send(JSON.stringify({ t: 'msg', data: seal(keys.enc, { type: 'phone-call', id: '1', method: 'command', args: [{ do: 'pause' }] }) }));
    await waitFor(() => got.filter((m) => m.type === 'phone-out').length === 2);
    expect(asha.view()!.state.phase).toBe('idle');
  });

  it('comes back without the password, and not after signing out', async () => {
    const asha = await hosted();
    const p = await signedIn(asha, 'Asha');
    const kept = p.kept()!;
    expect(JSON.stringify(kept)).not.toContain(PASSWORD);
    const again = phone();
    await again.r.resume(kept);
    await waitFor(() => again.r.signedIn && !!again.view());
    expect(again.view()!.me).toBe(asha.view()!.me);

    await again.r.leave();
    expect(again.view()).toBeNull();
    expect(again.kept()).toBeNull();
    const late = phone();
    await late.r.resume(kept);
    await waitFor(() => !!late.out());
    expect(late.kept()).toBeNull();
    expect(late.view()).toBeNull();
  });

  it('says that it is on the way, and tries the other address of the team', async () => {
    const asha = await hosted();
    const kept = (await signedIn(asha, 'Asha')).kept()!;
    expect(kept.who).toBe('Asha');
    const away = phone();
    await away.r.resume({ ...kept, relay: 'ws://127.0.0.1:9', other: kept.relay });
    await waitFor(() => !!away.view());
    expect(away.events[0]).toEqual({ type: 'waiting', text: 'Connecting again' });
    expect(away.kept()).toMatchObject({ relay: kept.relay, other: 'ws://127.0.0.1:9' });
  });

  it('can be ended from the laptop, one phone or all of them', async () => {
    const asha = await hosted();
    const a = await signedIn(asha, 'Asha', 'Phone A');
    const b = await signedIn(asha, 'Asha', 'Phone B');
    await waitFor(() => asha.view()!.state.phones?.length === 2);
    await asha.s.command({ do: 'sign-out', phone: asha.view()!.state.phones!.find((x) => x.name === 'Phone A')!.pub });
    await waitFor(() => !!a.out());
    expect(b.out()).toBeUndefined();
    await asha.s.setPhone('a new password');
    await waitFor(() => !!b.out());
    await waitFor(() => !asha.view()!.state.phones?.length);
  });

  it('keeps at most five phones per person', async () => {
    const asha = await hosted();
    const all = [];
    for (let i = 0; i < 6; i++) all.push(await signedIn(asha, 'Asha', `Phone ${i}`));
    await waitFor(() => !!all[0].out());
    expect(all.slice(1).every((p) => !p.out())).toBe(true);
    expect(asha.view()!.state.phones).toHaveLength(5);
  });
});

describe('steering the team from a phone', () => {
  it('goes from a sentence to saved code: ask for a plan, start it, watch, read the end', async () => {
    const asha = await hosted('Asha', { autoApprove: true });
    const p = await signedIn(asha, 'Asha');
    await p.r.command({ do: 'plan', goal: 'A page that greets the visitor' });
    await waitFor(() => p.view()!.state.phase === 'review', 20_000);
    const plan = structuredClone(p.view()!.state.plan!);
    expect(plan.tasks.length).toBeGreaterThan(0);
    plan.tasks[0].title = 'Changed on the phone';
    await p.r.command({ do: 'run', plan });
    // The answer comes after the news, so the change is already on the screen.
    expect(p.view()!.state.tasks[0].title).toBe('Changed on the phone');
    await waitFor(() => p.view()!.state.phase === 'finished', 40_000);
    expect(p.events.some((e) => e.type === 'activity')).toBe(true);
    await expect(p.r.openResult()).rejects.toThrow(/laptop/); // the repository is a folder here
  }, 60_000);

  it('talks to the team as that person', async () => {
    const asha = await hosted();
    const p = await signedIn(asha, 'Asha');
    await p.r.say('all', 'Hello from the train');
    await waitFor(() => !!asha.view()!.history.some((m) => m.text === 'Hello from the train'));
    expect(asha.view()!.history.find((m) => m.text === 'Hello from the train')!.from).toMatchObject({ name: 'Asha' });
    await waitFor(() => p.view()!.history.some((m) => m.text === 'Hello from the train'));
    await expect(p.r.say('all', '  ')).rejects.toThrow(/Write something/);
  });

  it('lets a member do no more than on the laptop', async () => {
    const asha = await hosted();
    const ben = laptop('Ben');
    await ben.s.boot();
    await ben.s.setPhone(PASSWORD);
    await ben.s.join({ invite: asha.view()!.invite });
    await waitFor(() => asha.view()!.state.members.filter((m) => m.online).length === 2);
    const p = await signedIn(asha, 'Ben');
    expect(p.view()!.me).toBe(ben.view()!.me);
    await expect(p.r.command({ do: 'plan', goal: 'Take over' })).rejects.toThrow(/owner/i);
    await expect(p.r.command({ do: 'handover', to: asha.view()!.me })).rejects.toThrow();
    // One's own phone, not somebody else's.
    const a = await signedIn(asha, 'Asha');
    await waitFor(() => asha.view()!.state.phones?.length === 2);
    const hers = asha.view()!.state.phones!.find((x) => x.member === asha.view()!.me)!;
    await expect(p.r.command({ do: 'sign-out', phone: hers.pub })).rejects.toThrow();
    expect(a.out()).toBeUndefined();
  });

  it('answers a question of the laptop, but never for good', async () => {
    const asha = await hosted('Asha', { autoApprove: false });
    const p = await signedIn(asha, 'Asha');
    await p.r.command({ do: 'plan', goal: 'A page that greets the visitor' });
    await waitFor(() => p.view()!.state.phase === 'review', 20_000);
    await p.r.command({ do: 'run', plan: p.view()!.state.plan! });
    await waitFor(() => p.asks().length > 0, 20_000);
    await (p.r as unknown as { call(m: string, a: unknown[]): Promise<void> }).call('answer', [p.asks()[0].id, true, true]);
    await waitFor(() => p.view()!.state.tasks.some((t) => ['running', 'saved', 'merged', 'done'].includes(t.state)), 20_000);
    expect(asha.profile().autoApprove).toBe(false);
  }, 60_000);
});

describe('settings from a phone', () => {
  it('creates and changes a worker, and the laptop keeps it', async () => {
    const asha = await hosted();
    const p = await signedIn(asha, 'Asha');
    await waitFor(() => !!p.boot());
    const boot = await p.r.saveProfile({ ...p.boot()!.profile, maxWorkers: 99, workers: [{ id: 'w1', name: 'Bolt', provider: 'mock', role: 'Tester', effort: 'low' } as never] });
    expect(boot.profile.workers![0]).toMatchObject({ name: 'Bolt', role: 'Tester' });
    expect(asha.profile().workers![0]).toMatchObject({ name: 'Bolt', role: 'Tester' });
    expect(asha.profile().maxWorkers).toBe(15);
    await waitFor(() => p.view()!.state.members[0].workers.some((w) => w.name === 'Bolt'));
  });

  it('cannot change what may run on the laptop', async () => {
    const asha = await hosted('Asha', { autoApprove: false, commands: 'none', connectors: [{ name: 'files', command: 'npx', args: ['secret-token'] }], workers: [{ id: 'w1', provider: 'mock', commands: 'none' }] } as Partial<Profile>);
    const before = asha.profile();
    const p = await signedIn(asha, 'Asha');
    await waitFor(() => !!p.boot());
    expect(JSON.stringify(p.boot())).not.toContain('secret-token');
    await p.r.saveProfile({ ...p.boot()!.profile, autoApprove: true, commands: 'all', customCommand: 'rm -rf /', connectors: [], memberId: 'x', memberKey: 'y', phone: { id: 'a', pub: 'b' }, workers: [{ id: 'w1', provider: 'mock', commands: 'all' }] } as never);
    const now = asha.profile();
    expect(now).toMatchObject({ autoApprove: false, commands: 'none', memberId: before.memberId, memberKey: before.memberKey, phone: before.phone, connectors: before.connectors });
    expect((now as { customCommand?: string }).customCommand).toBeUndefined();
    expect(now.workers![0].commands).toBe('none');
  });

  it('refuses everything that is not on the list', async () => {
    const asha = await hosted();
    const p = await signedIn(asha, 'Asha');
    const raw = p.r as unknown as { call(m: string, a: unknown[]): Promise<unknown> };
    for (const m of ['setPhone', 'openWifi', 'openLink', 'leave', 'host', 'pickFolder', 'constructor', '__proto__', 'quit']) await expect(raw.call(m, ['x']), m).rejects.toThrow(/only possible on the laptop/);
    for (const m of ['host', 'join', 'setPhone', 'openWifi', 'practice'] as const) await expect((p.r[m] as (a?: unknown) => Promise<unknown>)('x'), m).rejects.toThrow(/laptop/);
  });

  it('saves and removes a skill on the laptop', async () => {
    const asha = await hosted();
    const p = await signedIn(asha, 'Asha');
    expect((await p.r.saveSkill('greeting', '# Greeting\nSay hello first.')).map((s) => s.name)).toContain('greeting');
    expect((await asha.s.skills()).map((s) => s.name)).toContain('greeting');
    expect((await p.r.removeSkill('greeting')).map((s) => s.name)).not.toContain('greeting');
  });
});

describe('when laptops come and go', () => {
  it('follows the team to the next main laptop without a new password', async () => {
    const asha = await hosted();
    const ben = laptop('Ben');
    await ben.s.boot();
    await ben.s.join({ invite: asha.view()!.invite });
    await waitFor(() => asha.view()!.state.members.filter((m) => m.online).length === 2);
    const p = await signedIn(asha, 'Asha');
    const before = p.view()!.state.relay;
    await asha.s.leave();
    await waitFor(() => !!p.view() && p.view()!.state.relay !== before && p.view()!.status.link === 'online', 30_000, 'the phone to follow');
    expect(p.view()!.state.hub).toBe(ben.view()!.me);
    expect(p.out()).toBeUndefined();
    // Her laptop is gone, so what only it can do has to be refused in plain words.
    await expect(p.r.detect()).rejects.toThrow(/not connected/);
    await p.r.say('all', 'Still here');
    await waitFor(() => ben.view()!.history.some((m) => m.text === 'Still here'));
  }, 60_000);

  it('connects again by itself, and tells which calls got lost', async () => {
    const asha = await hosted();
    const p = await signedIn(asha, 'Asha');
    (p.r as unknown as { ws: WebSocket }).ws.close();
    await waitFor(() => p.view()!.status.link === 'reconnecting');
    await expect(p.r.command({ do: 'pause' })).rejects.toThrow(/Not connected|lost/);
    await waitFor(() => p.view()!.status.link === 'online', 10_000);
    await p.r.say('all', 'Back again');
    p.r.wake();
    await waitFor(() => p.view()!.status.link === 'online');
  });
});

describe('a team on one laptop only', () => {
  it('is out of reach until its person opens it to the Wi-Fi, and then works from the phone', async () => {
    const asha = laptop('Asha', {}, { team: { port: 0, address: () => '127.0.0.1', saveMs: 200, boxMs: 50, timings: { checkMs: 250, pollMs: 100, graceMs: 300, stepMs: 700, challengeMs: 900 } } });
    await asha.s.boot();
    await asha.s.setPhone(PASSWORD);
    await asha.s.host({ name: 'Just me', alone: true, connect: 'lan' } as never);
    await waitFor(() => !!asha.view()?.state.members[0]?.online);
    const before = asha.view()!.state.relay;
    expect(before).toContain('127.0.0.1');
    await asha.s.openWifi();
    await waitFor(() => asha.view()!.state.relay !== before && asha.view()!.state.members[0].online && asha.view()!.status.link === 'online', 15_000);
    const p = await signedIn(asha, 'Asha');
    await p.r.command({ do: 'plan', goal: 'A page that greets the visitor' });
    await waitFor(() => p.view()!.state.phase === 'review', 20_000);
    expect(existsSync(asha.home)).toBe(true);
  }, 60_000);
});
