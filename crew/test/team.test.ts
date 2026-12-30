// The main role moves when its laptop disappears, and never sits in two places.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lanAddress } from '../src/core/net.js';
import { makeInvite, parseInvite } from '../src/core/protocol.js';
import { savedTeams, Team, type TeamOptions } from '../src/core/team.js';
import type { TunnelEvents } from '../src/core/tunnel.js';
import { checkout, makeRemote, MOCK, profile, task, tmp, waitFor, withMock } from './helpers.js';

const open: Team[] = [];
afterEach(async () => {
  for (const t of open.splice(0)) await t.close();
});
const keep = (t: Team) => (open.push(t), t);

// Whoever is faster may take over. These tests need to know who it is, so the next in line gets a head start
// that is long enough for a computer where every git command takes half a second.
const timings = { checkMs: 250, pollMs: 100, graceMs: 300, stepMs: 10_000, challengeMs: 900 };
const options = (name: string, more: Partial<TeamOptions> = {}): TeamOptions => ({
  profile: profile(name), providers: MOCK, approve: async () => true, home: tmp(`home-${name}-`), port: 0, listen: '127.0.0.1', address: () => '127.0.0.1', timings, hub: { graceMs: 600, retryMs: 100 }, saveMs: 200, boxMs: 50, joinMs: 500, ...more,
});

async function three(own: Partial<typeof timings> = {}, graceMs = 600) {
  const { root, remote } = makeRemote();
  const more = { timings: { ...timings, ...own }, hub: { graceMs, retryMs: 100 } };
  const asha = keep(await Team.host(options('Asha', more), { name: 'Shop', remote }));
  const ben = keep(await Team.join(options('Ben', more), { invite: asha.invite() }));
  const cleo = keep(await Team.join(options('Cleo', more), { invite: asha.invite() }));
  await waitFor(() => cleo.agent.state!.members.length === 3 && ben.agent.state!.members.length === 3);
  return { root, remote, asha, ben, cleo };
}
/** Pretends to be cloudflared. The test decides when an address works and when the program stops. */
function fakeTunnels() {
  const all: { port: number; on: TunnelEvents; closed: boolean }[] = [];
  const tunnel: TeamOptions['tunnel'] = (port, on) => {
    const t = { port, on, closed: false };
    all.push(t);
    return { started: Promise.resolve(), close: () => void (t.closed = true) };
  };
  return { all, tunnel };
}
const relayOf = (t: Team) => decodeURIComponent(t.invite().match(/relay=([^&]+)/)![1]);
const noted = async (t: Team) => (await (t as any).store().read()).beacon;

const hubs = (...t: Team[]) => t.filter((x) => x.hub).length;

describe('the main laptop disappears', () => {
  it('the next in line takes over, the other follows, and running work goes on', async () => {
    // Cleo needs a moment to find the new meeting point, and must not lose its task meanwhile.
    const { root, remote, asha, ben, cleo } = await three({}, 10_000);
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let runs = 0;
    await withMock(
      async (i, original) => {
        if (i.task?.id === 'long') {
          runs++;
          await gate;
        }
        return original(i);
      },
      async () => {
        await asha.hub!.run({ contracts: 'c', tasks: [task('long', ['long.js'], { assignee: 'Cleo' }), task('later', ['later.js'], { dependsOn: ['long'] })] });
        await waitFor(() => cleo.agent.state!.tasks[0]?.state === 'running');
        asha.cut(); // relay, hub and foreman die together
        await waitFor(() => !!ben.hub && cleo.agent.connected && ben.agent.connected, 40_000, 'Ben to take over');
        expect(ben.hub!.epoch).toBe(2);
        expect(cleo.hub).toBeUndefined();
        expect(cleo.status).toMatchObject({ link: 'online', host: false });
        release();
        await waitFor(() => ben.hub!.phase === 'finished', 60_000);
        expect(runs).toBe(1); // Cleo kept its task the whole time
        expect(ben.hub!.tasks.map((t) => t.state)).toEqual(['merged', 'merged']);
        const dir = checkout(root, remote);
        expect(existsSync(join(dir, 'long.js')) && existsSync(join(dir, 'later.js'))).toBe(true);
      },
    );
  }, 150_000);

  it('when two try at the same moment, exactly one takes over and the other follows it', async () => {
    const { asha, ben, cleo } = await three({ stepMs: 0 });
    asha.cut();
    await waitFor(() => hubs(ben, cleo) > 0 && ben.agent.connected && cleo.agent.connected, 40_000, 'one of them to take over');
    expect(hubs(ben, cleo)).toBe(1);
    const [main, other] = ben.hub ? [ben, cleo] : [cleo, ben];
    expect(main.hub!.epoch).toBe(2);
    expect(other.agent.state!.hub).toBe(main.memberId);
  });

  it('work of the lost laptop moves to the others, with what it had saved', async () => {
    const { root, remote, asha, ben } = await three();
    await withMock(
      async (i, original) => {
        if (!i.scratch.includes('home-Asha-')) {
          writeFileSync(join(i.cwd, 'app.js'), readFileSync(join(i.cwd, 'app.js'), 'utf8') + 'whole\n');
          return { ok: true, text: 'ok' };
        }
        writeFileSync(join(i.cwd, 'app.js'), 'half\n');
        await new Promise((r) => i.signal!.addEventListener('abort', r));
        return original(i);
      },
      async () => {
        await asha.hub!.run({ contracts: 'c', tasks: [task('app', ['app.js'], { assignee: 'Asha' })] });
        await waitFor(() => !!ben.agent.state!.tasks[0]?.saved);
        asha.cut();
        await waitFor(() => ben.hub?.phase === 'finished', 60_000);
        expect(readFileSync(join(checkout(root, remote), 'app.js'), 'utf8')).toBe('half\nwhole\n');
      },
    );
  }, 150_000);

  it('comes back as a member after sleeping through the takeover, and merges nothing meanwhile', async () => {
    const { asha, ben, cleo } = await three();
    // Asleep: the process stops, so its checks stop, and its sockets die.
    const check = asha.check.bind(asha);
    (asha as any).check = async () => {};
    await (asha as any).place.relay.close();
    const relayLost = (asha as any).relayLost;
    (asha as any).moving = true; // it cannot react either
    await waitFor(() => !!ben.hub && cleo.agent.connected, 40_000, 'Ben to take over');
    expect(await (asha as any).stillMine().catch(() => false)).toBeDefined();
    // Awake again.
    (asha as any).check = check;
    (asha as any).moving = false;
    await asha.wake();
    expect(asha.hub).toBeUndefined();
    await waitFor(() => asha.agent.connected, 10_000);
    expect(hubs(asha, ben, cleo)).toBe(1);
    expect(asha.agent.state!.hub).toBe(ben.memberId);
    expect(typeof relayLost).toBe('function');
    // The owner stays the owner and can take the role back.
    await asha.command({ do: 'handover', to: asha.memberId });
    await waitFor(() => !!asha.hub && !ben.hub && ben.agent.connected && cleo.agent.connected, 15_000);
    expect(hubs(asha, ben, cleo)).toBe(1);
  });

  it('does not take over from a main laptop that is alive but out of reach', async () => {
    // The main laptop needs a few git commands to answer. In the app it has 22 seconds.
    const { asha, ben, cleo } = await three({ challengeMs: 8000 });
    // Ben's network blocks the relay, but git still works.
    (ben.agent.link as any).connect = () => Promise.reject(new Error('blocked'));
    (ben.agent.link as any).ws.terminate();
    await waitFor(() => ben.status.link === 'unreachable', 50_000);
    await new Promise((r) => setTimeout(r, 1500));
    expect(ben.hub).toBeUndefined();
    expect(asha.hub).toBeDefined();
    expect(cleo.agent.connected).toBe(true);
    expect(ben.status.text).toMatch(/same Wi-Fi/);
  }, 90_000);

  it('waits when it has no internet itself, instead of guessing', async () => {
    const { asha, ben } = await three();
    (ben as any).store().read = async () => {
      throw new Error('Could not resolve host');
    };
    (ben.agent.link as any).connect = () => Promise.reject(new Error('blocked'));
    (ben.agent.link as any).ws.terminate();
    await waitFor(() => ben.status.link === 'no-internet');
    await new Promise((r) => setTimeout(r, 2000));
    expect(ben.hub).toBeUndefined();
    expect(asha.hub).toBeDefined();
  });

  it('looks into git once at a time, however slow the server is', async () => {
    const { asha } = await three();
    const store = (asha as any).store();
    const read = store.read.bind(store);
    let now = 0;
    let most = 0;
    let looks = 0;
    store.read = async () => {
      looks++;
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 900)); // more than three times as long as the pause between two looks
      return read().finally(() => now--);
    };
    await waitFor(() => looks >= 3);
    expect(most).toBe(1);
  });

  it('opens a new meeting point when only the relay is lost', async () => {
    const { asha, ben, cleo } = await three();
    const before = asha.invite();
    await (asha as any).place.relay.close();
    await waitFor(() => asha.agent.connected && ben.agent.connected && cleo.agent.connected && asha.invite() !== before, 15_000);
    expect(asha.hub!.epoch).toBe(1);
    expect(hubs(asha, ben, cleo)).toBe(1);
  });
});

describe('going online', () => {
  const slow = { ...timings, againMs: 40 };

  it('starts at once, works on the local network meanwhile, and moves when the address works', async () => {
    const { remote } = makeRemote();
    const { all, tunnel } = fakeTunnels();
    const asha = keep(await Team.host(options('Asha', { tunnel, timings: slow }), { name: 'Shop', remote, online: true }));
    const ben = keep(await Team.join(options('Ben'), { invite: asha.invite() }));
    expect(relayOf(asha)).toMatch(/^ws:\/\/127/);
    await waitFor(() => !!ben.agent.state?.internet?.since);
    expect(await noted(asha)).toMatchObject({ soon: true });
    // Pressing the button as well, even twice, must not start a second program: its new address would begin to wait all over again.
    await Promise.all([asha.goOnline(), asha.goOnline()]);
    expect(all.length).toBe(1);

    all[0].on.online('wss://one.trycloudflare.com');
    await waitFor(() => ben.agent.state?.via === 'tunnel');
    expect(relayOf(asha)).toBe('wss://one.trycloudflare.com');
    expect(ben.agent.state!.internet).toBeUndefined();
    expect(ben.agent.connected).toBe(true);
    await waitFor(async () => (await noted(asha)).relay === 'wss://one.trycloudflare.com');
    expect((await noted(asha)).soon).toBeUndefined();
  });

  it('gets a new address when the program stops, until the team closes', async () => {
    const { remote } = makeRemote();
    const { all, tunnel } = fakeTunnels();
    const asha = keep(await Team.host(options('Asha', { tunnel, timings: slow }), { name: 'Shop', remote }));
    expect(all.length).toBe(0);
    await asha.goOnline();
    all[0].on.online('wss://one.trycloudflare.com');
    expect(relayOf(asha)).toBe('wss://one.trycloudflare.com');
    all[0].on.lost('The tunnel stopped.', false);
    expect(relayOf(asha)).toMatch(/^ws:\/\/127/);
    await waitFor(() => all.length === 2);
    expect(asha.hub!.state().internet).toMatchObject({ since: expect.any(Number), failed: 'The tunnel stopped.' });
    all[0].on.online('wss://late.trycloudflare.com'); // a late word from the old one counts for nothing
    expect(relayOf(asha)).toMatch(/^ws:\/\/127/);
    all[1].on.online('wss://two.trycloudflare.com');
    expect(relayOf(asha)).toBe('wss://two.trycloudflare.com');
    all[1].on.lost('The tunnel stopped.', false);
    await asha.close();
    await new Promise((r) => setTimeout(r, 200));
    expect(all.length).toBe(2);
  });

  it('closes a program that is still waiting for its address', async () => {
    const { remote } = makeRemote();
    const { all, tunnel } = fakeTunnels();
    const asha = keep(await Team.host(options('Asha', { tunnel }), { name: 'Shop', remote, online: true }));
    await asha.close();
    expect(all.map((t) => t.closed)).toEqual([true]);
  });

  it('tells the person who pressed the button what is wrong, and does not go on by itself', async () => {
    const { remote } = makeRemote();
    let n = 0;
    const tunnel: TeamOptions['tunnel'] = (_port, on) => {
      n++;
      const started = Promise.reject(new Error('It is not there.'));
      started.catch(() => on.lost('It is not there.', true));
      return { started, close: () => {} };
    };
    const asha = keep(await Team.host(options('Asha', { tunnel, timings: slow }), { name: 'Shop', remote }));
    await expect(asha.goOnline()).rejects.toThrow('It is not there.');
    await new Promise((r) => setTimeout(r, 150));
    expect([n, asha.hub!.state().internet]).toEqual([1, undefined]);
  });

  it('takes over without waiting for the new internet address, and the others find it when it is there', async () => {
    const { remote } = makeRemote();
    const [a, b] = [fakeTunnels(), fakeTunnels()];
    const asha = keep(await Team.host(options('Asha', { tunnel: a.tunnel }), { name: 'Shop', remote, online: true }));
    const ben = keep(await Team.join(options('Ben', { tunnel: b.tunnel }), { invite: asha.invite() }));
    await waitFor(() => !!ben.agent.state?.internet?.since);
    asha.cut();
    await waitFor(() => !!ben.hub, 15_000);
    await waitFor(() => b.all.length === 1);
    expect(relayOf(ben)).toMatch(/^ws:\/\/127/);
    expect(await noted(ben)).toMatchObject({ soon: true });
    b.all[0].on.online('wss://ben.trycloudflare.com');
    await waitFor(async () => (await noted(ben)).relay === 'wss://ben.trycloudflare.com');
  });

  it('says what to do when the address of an invite is silent', async () => {
    const mine = lanAddress();
    if (mine.startsWith('127.')) return;
    await expect(Team.join(options('Eve', { address: () => mine }), { relay: `ws://${mine}:9`, team: 'K7QX-M2PD', passcode: 'x' })).rejects.toThrow(/Go online/);
  });
});

describe('joining', () => {
  const link = (t: Team, relay: string, ...also: string[]) => makeInvite(relay, t.code, t.passcode, also);
  const hosted = async (name: string, more: Partial<TeamOptions> = {}) => keep(await Team.host(options(name, more), { name: 'Shop', remote: makeRemote().remote }));

  it('puts the direct address into the link of an online team, and uses it when the internet one is silent', async () => {
    const { all, tunnel } = fakeTunnels();
    const asha = keep(await Team.host(options('Asha', { tunnel }), { name: 'Shop', remote: makeRemote().remote, online: true }));
    all[0].on.online('ws://127.0.0.1:1'); // an internet address this laptop cannot reach
    expect(parseInvite(asha.invite())).toMatchObject({ relay: 'ws://127.0.0.1:1', also: [`ws://127.0.0.1:${all[0].port}`] });
    const ben = keep(await Team.join(options('Ben'), { invite: asha.invite() }));
    await waitFor(() => ben.agent.connected && asha.hub!.members.size === 2);
  });

  it('keeps trying through a bad moment instead of giving up at once', async () => {
    const asha = await hosted('Asha');
    const port = Number(new URL(parseInvite(asha.invite()).relay).port);
    let up = false;
    const door = createServer((c) => {
      if (!up) return void c.destroy();
      const to = connect(port, '127.0.0.1');
      c.pipe(to).pipe(c);
      c.on('error', () => to.destroy());
      to.on('error', () => c.destroy());
    });
    await new Promise<void>((r) => door.listen(0, '127.0.0.1', r));
    setTimeout(() => (up = true), 1500).unref();
    const started = Date.now();
    const ben = keep(await Team.join(options('Ben', { joinMs: 15_000 }), { invite: link(asha, `ws://127.0.0.1:${(door.address() as AddressInfo).port}`) }));
    expect(Date.now() - started).toBeGreaterThan(1400);
    await waitFor(() => ben.agent.connected);
    await ben.close();
    door.close();
  });

  it('passes over another team that sits at the same address', async () => {
    const [asha, stranger] = [await hosted('Asha'), await hosted('Sam')];
    const ben = keep(await Team.join(options('Ben'), { invite: link(asha, parseInvite(stranger.invite()).relay, parseInvite(asha.invite()).relay) }));
    await waitFor(() => asha.hub!.members.size === 2);
    expect([ben.code, stranger.hub!.members.size]).toEqual([asha.code, 1]);
  });
});

describe('coming and going', () => {
  it('passes the main role on when the main laptop leaves in good order', async () => {
    const { asha, ben, cleo } = await three();
    await asha.leave();
    await waitFor(() => !!ben.hub && [ben, cleo].every((t) => t.agent.connected && t.agent.state!.epoch === 2), 10_000);
    expect(ben.agent.state!.members.find((m) => m.id === asha.memberId)!.online).toBe(false);
  });

  it('lets everyone leave one after the other without waiting for someone who is gone', async () => {
    const { asha, ben, cleo } = await three();
    const back: string[] = [];
    for (const t of [ben, cleo]) t.on('log', (l: string) => /Asha's laptop is back/.test(l) && back.push(l));
    for (const t of [asha, ben, cleo]) {
      const at = Date.now();
      await t.leave();
      expect(Date.now() - at).toBeLessThan(6000);
    }
    expect(back).toEqual([]);
  });

  it('continues a solo team after a restart, and lists it', async () => {
    const o = options('Asha', { port: 0 });
    let t = keep(await Team.host(o, { name: 'Mine' }));
    expect(t.solo).toBe(true);
    await t.command({ do: 'plan', goal: 'Build it' });
    await t.command({ do: 'run', plan: t.agent.state!.plan! });
    await waitFor(() => t.hub!.phase === 'finished');
    await t.leave();
    const [saved] = await savedTeams(o.home);
    expect(saved).toMatchObject({ name: 'Mine', host: true, solo: true });
    // As if the app had been killed right after a merge, before that was written down.
    const file = join(o.home!, 'teams', saved.team, 'state.json');
    const state = JSON.parse(readFileSync(file, 'utf8'));
    expect(state.tasks.map((x: any) => x.state)).toEqual(['merged', 'merged']);
    state.tasks[1].state = 'done';
    writeFileSync(file, JSON.stringify(state));
    t = keep(await Team.open(o, saved));
    await waitFor(() => t.agent.connected);
    expect(t.hub!.epoch).toBe(2);
    await waitFor(() => t.agent.state!.tasks.every((x) => x.state === 'merged'));
    expect(t.agent.state!.goal).toBe('Build it');
    await t.command({ do: 'add-task', task: { title: 'More', prompt: 'p', owns: ['more.js'] } });
    await waitFor(() => t.agent.state!.tasks.at(-1)!.state === 'merged');
  });

  it('a member that restarts finds the team where it is now', async () => {
    const { asha, ben, cleo } = await three();
    const [saved] = await savedTeams((cleo as any).home);
    const o = (cleo as any).o as TeamOptions;
    await cleo.close();
    asha.cut();
    await waitFor(() => !!ben.hub, 15_000);
    const again = keep(await Team.open(o, saved));
    await waitFor(() => again.agent.connected, 10_000);
    expect(again.agent.state!.hub).toBe(ben.memberId);
  });

  it('explains a wrong passcode and a closed team', async () => {
    const { remote } = makeRemote();
    const asha = keep(await Team.host(options('Asha'), { name: 'x', remote }));
    const relay = asha.invite().match(/relay=([^&]+)/)![1];
    await expect(Team.join(options('Eve'), { relay: decodeURIComponent(relay), team: asha.code, passcode: 'nope' })).rejects.toThrow(/passcode is wrong/);
    await expect(Team.join(options('Eve'), { invite: asha.invite(false) })).rejects.toThrow(/Ask the owner for the passcode/);
    const link = asha.invite();
    await asha.close();
    await expect(Team.join(options('Eve'), { invite: link })).rejects.toThrow(/Could not connect/);
  });
});

describe('who takes over knows less than the others', () => {
  it('learns from them what the old main laptop said last, and nobody loses work', async () => {
    const { root, remote, asha, ben, cleo } = await three({}, 10_000);
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const runs: string[] = [];
    await withMock(
      async (i, original) => {
        if (i.task) runs.push(i.task.id);
        if (i.task?.id === 'long') await gate;
        return original(i);
      },
      async () => {
        // Ben is next in line, and has heard nothing since before the work began.
        const old = structuredClone(ben.agent.state!);
        await asha.hub!.run({ contracts: 'c', tasks: [task('long', ['long.js'], { assignee: 'Cleo' }), task('later', ['later.js'], { dependsOn: ['long'] })] });
        await waitFor(() => cleo.agent.state!.tasks[0]?.state === 'running' && ben.agent.state!.tasks.length === 2);
        asha.cut();
        ben.agent.state = old;
        await waitFor(() => !!ben.hub && cleo.agent.connected && ben.agent.connected && ben.hub.tasks.length === 2, 40_000, 'Ben to take over and learn');
        release();
        await waitFor(() => ben.hub!.phase === 'finished', 60_000);
        expect(ben.hub!.tasks.map((t) => t.state)).toEqual(['merged', 'merged']);
      },
    );
    expect(runs).toEqual(['long', 'later']);
    const dir = checkout(root, remote);
    expect(existsSync(join(dir, 'long.js')) && existsSync(join(dir, 'later.js'))).toBe(true);
  }, 90_000);

  it('finds in git what the old main laptop merged without telling anybody', async () => {
    const { asha, ben, cleo } = await three({}, 10_000);
    const runs: string[] = [];
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    await withMock(
      async (i, original) => {
        if (i.task) runs.push(i.task.id);
        if (i.task?.id === 'b') await gate;
        return original(i);
      },
      async () => {
        await asha.hub!.run({ contracts: 'c', tasks: [task('a', ['a.js'], { assignee: 'Cleo' }), task('b', ['b.js'], { assignee: 'Asha' })] });
        await waitFor(() => runs.includes('b') && [ben, cleo].every((t) => t.agent.state!.tasks.length === 2));
        const old = [ben, cleo].map((t) => structuredClone({ ...t.agent.state!, tasks: t.agent.state!.tasks.map((x) => (x.id === 'a' ? { ...x, state: 'ready' as const, assignee: undefined } : x)) }));
        await waitFor(() => asha.hub!.tasks[0].state === 'merged');
        asha.cut();
        [ben, cleo].forEach((t, i) => (t.agent.state = old[i]));
        release();
        await waitFor(() => ben.hub?.phase === 'finished', 60_000);
        expect(ben.hub!.tasks.map((t) => [t.id, t.state])).toEqual([['a', 'merged'], ['b', 'merged']]);
      },
    );
    expect(runs.filter((r) => r === 'a').length).toBe(1);
  }, 90_000);

  it('finds the plan in git when the main laptop died before anybody heard of it', async () => {
    const { asha, ben, cleo } = await three({}, 10_000);
    const old = [ben, cleo].map((t) => structuredClone(t.agent.state!));
    expect(old.every((s) => !s.tasks.length)).toBe(true);
    const runs: string[] = [];
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    await withMock(
      async (i, original) => {
        if (i.task) runs.push(i.task.id);
        await gate;
        return original(i);
      },
      async () => {
        await asha.hub!.run({ contracts: 'c', tasks: [task('a', ['a.js'], { assignee: 'Cleo' }), task('b', ['b.js'], { dependsOn: ['a'] })] });
        await waitFor(() => runs.includes('a'));
        asha.cut();
        [ben, cleo].forEach((t, i) => (t.agent.state = old[i]));
        await waitFor(() => !!ben.hub && ben.hub.tasks.length === 2, 40_000, 'Ben to find the plan');
        release();
        await waitFor(() => ben.hub!.phase === 'finished', 60_000);
        expect(ben.hub!.tasks.map((t) => [t.id, t.state])).toEqual([['a', 'merged'], ['b', 'merged']]);
      },
    );
    // Cleo was working on it already, and simply went on.
    expect(runs).toEqual(['a', 'b']);
  }, 90_000);
});
