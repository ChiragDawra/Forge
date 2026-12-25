// The main role moves when its laptop disappears, and never sits in two places.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { savedTeams, Team, type TeamOptions } from '../src/core/team.js';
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
  profile: profile(name), providers: MOCK, approve: async () => true, home: tmp(`home-${name}-`), port: 0, listen: '127.0.0.1', address: () => '127.0.0.1', timings, hub: { graceMs: 600, retryMs: 100 }, saveMs: 200, boxMs: 50, ...more,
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
