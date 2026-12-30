// Small parts that everything else leans on.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { toolActivity, toolKind } from '../src/core/activity.js';
import { BeaconStore, type Beacon } from '../src/core/beacon.js';
import { changedFiles, checkRemote, createLocalRemote, removeDir, revertFiles } from '../src/core/git.js';
import { addEntry, BRIEF_MAX, newLedger, renderBrief } from '../src/core/ledger.js';
import { DEFAULT_REST_MS, parseReset } from '../src/core/limits.js';
import { pickName } from '../src/core/names.js';
import { newTask } from '../src/core/plan.js';
import { newTeamCode } from '../src/core/protocol.js';
import { firstAnswering, lanAddresses, whySilent } from '../src/core/net.js';
import { lookupWith } from '../src/core/lookup.js';
import { makeInvite, parseInvite } from '../src/core/protocol.js';
import { WebSocket, WebSocketServer } from 'ws';
import { newName, startTunnel, tunnelUrl, type TunnelEvents } from '../src/core/tunnel.js';
import { nextMidnight, UsageBook } from '../src/core/usage.js';
import { makeRemote, sh, tmp } from './helpers.js';

describe('deleting a folder', () => {
  it('works while somebody still writes into it', async () => {
    const dir = tmp();
    let n = 0;
    const write = () => {
      mkdirSync(join(dir, 'objects'), { recursive: true });
      for (let i = 0; i < 20; i++) writeFileSync(join(dir, 'objects', `f${n++}`), 'x');
    };
    write();
    const writer = setInterval(write, 1);
    setTimeout(() => clearInterval(writer), 400);
    await removeDir(dir);
    clearInterval(writer);
    expect(existsSync(dir)).toBe(false);
  });
});

describe('the brief', () => {
  const people = [{ id: 'm1', name: 'Asha' }];

  it('shows goal, contracts, decisions, finished work and who does what', () => {
    const l = newLedger('Build a shop', 'Port 4000');
    addEntry(l, { kind: 'decision', by: 'Ada', text: 'Use\nSQLite' });
    addEntry(l, { kind: 'done', by: 'Asha', taskId: 'api', text: 'Built /cart' });
    const text = renderBrief(l, [newTask({ id: 'ui', title: 'Cart page', prompt: 'p', owns: ['src/ui/**'], state: 'running', assignee: 'm1' })], people);
    expect(text).toContain('Goal: Build a shop');
    expect(text).toContain('Port 4000');
    expect(text).toContain('- Use SQLite (Ada)');
    expect(text).toContain('- api by Asha: Built /cart');
    expect(text).toContain('- ui: Cart page [src/ui/**] Asha is on it');
    expect(renderBrief(newLedger(), [], people)).toBe('');
  });

  it('never grows past its limit, keeps the newest, and is the same for the same input', () => {
    const l = newLedger('g'.repeat(5000), 'c'.repeat(20_000));
    for (let i = 0; i < 300; i++) addEntry(l, { kind: i % 2 ? 'done' : 'decision', by: 'x', taskId: `t${i}`, text: `entry ${i} ${'y'.repeat(500)}` });
    const tasks = Array.from({ length: 60 }, (_, i) => newTask({ id: `w${i}`, title: 'z'.repeat(200), prompt: '', owns: ['a'.repeat(300)] }));
    const text = renderBrief(l, tasks, people);
    expect(text.length).toBeLessThanOrEqual(BRIEF_MAX);
    expect(text).toContain('entry 299');
    expect(text).not.toContain('entry 1 ');
    expect(text).toMatch(/Full text: CREW_CONTRACTS\.md/);
    expect(text).toMatch(/## Other tasks/); // no section pushes another out
    expect(renderBrief(l, tasks, people)).toBe(text);
    expect(l.entries.length).toBe(200);
  });
});

describe('limits', () => {
  const now = new Date(2026, 11, 25, 14, 0).getTime();
  it('reads when a limit ends', () => {
    expect(parseReset('Try again in 2h 15m', now) - now).toBe(135 * 60_000);
    expect(parseReset('try again in 35 minutes', now) - now).toBe(35 * 60_000);
    expect(new Date(parseReset('limit reached, resets at 9pm', now)).getHours()).toBe(21);
    expect(new Date(parseReset('resets 9:30', now)).getDate()).toBe(26); // already past today
    expect(parseReset(`limit|${Math.floor(now / 1000) + 3600}`, now) - now).toBeCloseTo(3_600_000, -4);
    expect(parseReset('usage limit reached', now) - now).toBe(DEFAULT_REST_MS);
    expect(parseReset('in 400 days', now) - now).toBe(7 * 24 * 3_600_000);
  });
});

describe('activity', () => {
  it('names what a tool does and shortens paths', () => {
    expect(['Bash', 'write_file', 'Grep', 'Read', 'mcp__crew__crew_send', 'apply_patch', 'WebSearch', 'TodoWrite'].map(toolKind)).toEqual(['run', 'edit', 'search', 'read', 'message', 'edit', 'search', 'edit']);
    expect(toolActivity('Edit', { file_path: '/w/src/a.ts' }, '/w')).toMatchObject({ kind: 'edit', text: 'src/a.ts', file: 'src/a.ts' });
    expect(toolActivity('Read', { file_path: '/private/w/src/a.ts' }, '/w').file).toBe('src/a.ts');
    expect(toolActivity('Bash', { command: 'a\n'.repeat(500) }, '/w').text.length).toBeLessThanOrEqual(140);
  });
});

describe('names, usage, tunnel', () => {
  it('gives free names that stay the same', () => {
    const a = pickName('m1:1', []);
    expect(pickName('m1:1', [])).toBe(a);
    expect(pickName('m1:1', [a.toUpperCase()])).not.toBe(a);
    const all: string[] = [];
    for (let i = 0; i < 80; i++) all.push(pickName(`x${i}`, all));
    expect(new Set(all).size).toBe(80);
  });

  it('counts tokens per day, keeps them over a restart, and knows the cap', async () => {
    const path = join(tmp(), 'usage.json');
    const a = new UsageBook(path);
    a.add('claude', { input: 900, output: 100 });
    a.add('claude');
    await a.flush();
    const b = new UsageBook(path);
    expect(b.today()).toEqual({ claude: { input: 900, output: 100, runs: 2 } });
    expect([b.overCap('claude', { claude: 1000 }), b.overCap('claude', { claude: 1001 }), b.overCap('claude')]).toEqual([true, false, false]);
    writeFileSync(path, JSON.stringify({ date: '2001-01-01', providers: { claude: { input: 5, output: 5, runs: 1 } } }));
    expect(new UsageBook(path).today()).toEqual({});
    expect(new Date(nextMidnight()).getHours()).toBe(0);
  });

  it('waits until the name of a new tunnel exists, and asks another way where the first is not allowed', async () => {
    const waits = { again: 1, later: 1, all: 400 };
    const error = (code: string) => Object.assign(new Error(code), { code });
    const silent = async () => Promise.reject(error('ETIMEOUT'));
    let n = 0;
    const late = async () => {
      if (++n < 6) throw error('ENOTFOUND');
      return ['104.16.0.1'];
    };
    expect(await newName('x.trycloudflare.com', () => false, [late], waits)).toEqual(['104.16.0.1']);
    expect(n).toBe(6);
    // "Not yet" is an answer, however often it comes, so it must not lead to the next way.
    n = 0;
    const never = async () => Promise.reject(error('ENOTFOUND'));
    expect(await newName('x.trycloudflare.com', () => false, [never, late], { ...waits, all: 40 })).toEqual([]);
    expect(n).toBe(0);
    let empty = 0;
    const https = async () => (++empty < 3 ? [] : ['104.16.0.2']);
    expect(await newName('x.trycloudflare.com', () => false, [silent, https], waits)).toEqual(['104.16.0.2']);
    expect(await newName('x.trycloudflare.com', () => false, [silent, silent], waits)).toEqual([]);
    expect(await newName('x.trycloudflare.com', () => true, [late], waits)).toEqual([]);
  });

  it('opens more addresses when the first takes long, and keeps the one that works first', async () => {
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const run = (more: number[]) => {
      const all: { on: TunnelEvents; closed: boolean }[] = [];
      const said: string[] = [];
      const t = startTunnel(1, { online: (u) => said.push(u), lost: (why) => said.push(why) }, (_port, on) => {
        const x = { on, closed: false };
        all.push(x);
        return { started: Promise.resolve(), close: () => void (x.closed = true) };
      }, more);
      return { all, said, close: t.close };
    };
    const a = run([10, 20, 5000]);
    await pause(80);
    expect(a.all.length).toBe(3);
    a.all[0].on.lost('first', false); // two are left, so nothing is lost yet
    a.all[1].on.online('wss://second');
    expect([a.said, a.all.map((x) => x.closed)]).toEqual([['wss://second'], [false, false, true]]);
    a.all[2].on.online('wss://third');
    a.all[1].on.lost('stopped', false);
    expect(a.said).toEqual(['wss://second', 'stopped']);

    const b = run([10]);
    b.close();
    await pause(40);
    expect([b.said, b.all.map((x) => x.closed)]).toEqual([[], [true]]);
  });

  it('says why the program for going online does not run', async () => {
    const path = process.env.PATH;
    const start = () => new Promise<{ why: string; missing: boolean; error: string }>((done) => {
      const t = startTunnel(1, { online: () => {}, lost: (why, missing) => void t.started.catch((e: Error) => done({ why, missing, error: e.message })) });
    });
    const dir = tmp();
    try {
      process.env.PATH = dir;
      const none = await start();
      expect(none).toMatchObject({ missing: true, error: none.why });
      expect(none.why).toMatch(/brew install cloudflared/);
      if (process.platform === 'win32') return;
      const fake = (text: string) => writeFileSync(join(dir, 'cloudflared'), `#!/bin/sh\necho "${text}" >&2\nexit 1\n`, { mode: 0o755 });
      fake('quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed');
      expect(await start()).toMatchObject({ missing: false, why: expect.stringMatching(/no new addresses/) });
      fake('dial tcp: no route to host');
      expect(await start()).toMatchObject({ missing: false, why: expect.stringMatching(/internet connection/) });
    } finally {
      process.env.PATH = path;
    }
  });

  it('explains an invite that nobody answers', () => {
    const why = (relay: string, mine = '192.168.29.185') => whySilent(relay, mine);
    expect(why('ws://192.168.1.18:7420')).toMatch(/only on the owner's own network \(192\.168\.1\.x\).*another one \(192\.168\.29\.x\).*Go online/);
    expect(why('ws://192.168.1.18:7420', '127.0.0.1')).toMatch(/on no network/);
    expect(why('ws://192.168.29.7:7420')).toMatch(/same network.*Is Forge Crew open there\?/);
    expect(why('wss://a-b-c-d.trycloudflare.com')).toMatch(/newest link/);
    for (const other of ['wss://relay.example.com', 'ws://8.8.8.8:1', 'ws://10.example.com']) expect(why(other)).toMatch(/^Nobody answers at/);
    for (const none of ['ws://127.0.0.1:1', 'ws://localhost:1', 'nonsense']) expect(why(none)).toBeUndefined();
  });

  it('carries further addresses in an invite, and keeps the old form readable', () => {
    const link = makeInvite('wss://a.example', 'K7QX-M2PD', 'p', ['ws://10.0.0.2:7420', 'wss://a.example', 'ws://10.0.0.2:7420']);
    expect(parseInvite(link).also).toEqual(['ws://10.0.0.2:7420']);
    expect(parseInvite(`${link}&also=http%3A%2F%2Fevil`).also).toEqual(['ws://10.0.0.2:7420']);
    expect(parseInvite(makeInvite('ws://10.0.0.2:7420', 'K7QX-M2PD', 'p'))).not.toHaveProperty('also');
  });

  it('names every address of the local network, and no VPN or virtual machine', () => {
    const at = (address: string) => [{ address, family: 'IPv4', internal: false } as any];
    expect(lanAddresses({ utun3: at('10.9.9.9'), vmnet8: at('192.168.99.1'), en0: at('192.168.1.5'), en7: at('10.0.0.7'), lo0: at('127.0.0.1'), en9: at('8.8.8.8') })).toEqual(['192.168.1.5', '10.0.0.7']);
  });

  it('takes the address that answers, and none when none does', async () => {
    const probe = async (url: string) => (await new Promise((r) => setTimeout(r, url === 'slow' ? 40 : 5)), url !== 'dead');
    expect(await firstAnswering(['dead', 'slow', 'fast'], 100, probe)).toBe('fast');
    expect(await firstAnswering(['dead'], 100, probe)).toBeUndefined();
    expect(await firstAnswering([], 100, probe)).toBeUndefined();
  });

  it('reaches a new tunnel name that the system does not know yet', async () => {
    const unknown = ((_h: string, _o: unknown, done: (e: Error) => void) => done(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }))) as any;
    const asked: string[] = [];
    const lookup = lookupWith(unknown, async (host) => (asked.push(host), ['127.0.0.1']));
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => server.once('listening', r));
    const open = (host: string) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(`ws://${host}:${(server.address() as { port: number }).port}`, { lookup } as object);
        ws.on('open', () => (ws.close(), resolve('open')));
        ws.on('error', (e) => resolve(e.message));
      });
    expect(await open('new-name.trycloudflare.com')).toBe('open');
    expect(await open('new-name.example.com')).toMatch(/ENOTFOUND/);
    expect(asked).toEqual(['new-name.trycloudflare.com']);
    server.close();
  });

  it('finds the tunnel address and not the API address', () => {
    expect(tunnelUrl('dial https://api.trycloudflare.com/tunnel ... |  https://funny-four-word-name.trycloudflare.com  |')).toBe('funny-four-word-name.trycloudflare.com');
    expect(tunnelUrl('https://api.trycloudflare.com/tunnel')).toBeUndefined();
  });
});

describe('git helpers', () => {
  it('lists both sides of a rename and undoes every kind of change', async () => {
    const { root, remote } = makeRemote();
    const dir = join(root, 'w');
    sh(root, 'clone', '-q', remote, dir);
    sh(dir, 'mv', 'README.md', 'NEW.md');
    writeFileSync(join(dir, 'a b.txt'), 'x');
    const files = await changedFiles(dir);
    expect(files.sort()).toEqual(['NEW.md', 'README.md', 'a b.txt']);
    await revertFiles(dir, files);
    expect(sh(dir, 'status', '--porcelain')).toBe('');
  });

  it('makes a repository for solo teams and explains a missing one', async () => {
    const dir = await createLocalRemote(join(tmp(), 'project.git'));
    expect(await createLocalRemote(dir)).toBe(dir); // twice is fine
    expect(await checkRemote(dir)).toEqual({ ok: true, empty: false });
    expect(await checkRemote(join(dir, 'nope'))).toMatchObject({ ok: false });
  });
});

describe('beacon', () => {
  const b = (hub: string, epoch = 1): Beacon => ({ hub, epoch, relay: `ws://${hub}`, at: 1 });

  it('lets exactly one laptop win when several want the main role', async () => {
    const { remote } = makeRemote();
    const team = newTeamCode();
    const stores = Array.from({ length: 5 }, () => new BeaconStore(tmp('beacon-'), remote, team, 'pass'));
    expect(await stores[0].read()).toEqual({ sha: '' });
    expect(await stores[0].write(b('first'), '')).toBe(true);
    const { sha, beacon } = await stores[1].read();
    expect(beacon).toEqual(b('first'));
    const wins = await Promise.all(stores.slice(1).map((s, i) => s.write(b(`m${i}`, 2), sha)));
    expect(wins.filter(Boolean)).toHaveLength(1);
    const seen = await Promise.all(stores.map((s) => s.read()));
    expect(new Set(seen.map((s) => s.beacon!.hub)).size).toBe(1);
    expect(seen[0].beacon!.hub).toBe(`m${wins.indexOf(true)}`);
  });

  it('is unreadable without the passcode, and an unreachable server is an error, not "nobody"', async () => {
    const { remote } = makeRemote();
    await new BeaconStore(tmp(), remote, 'ABCD-EFGH', 'right').write(b('x'), '');
    const other = await new BeaconStore(tmp(), remote, 'ABCD-EFGH', 'wrong').read();
    expect(other.beacon).toBeUndefined();
    expect(other.sha).not.toBe('');
    await expect(new BeaconStore(tmp(), join(remote, 'gone'), 'ABCD-EFGH', 'right').read()).rejects.toThrow();
  });
});
