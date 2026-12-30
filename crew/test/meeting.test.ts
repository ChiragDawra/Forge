// A team that is online through the shared meeting server, with people on the same Wi-Fi and far away.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseInvite } from '../src/core/protocol.js';
import { startRelay } from '../src/core/relay.js';
import { Team, type TeamOptions } from '../src/core/team.js';
import type { TunnelEvents } from '../src/core/tunnel.js';
import { makeInvite } from '../src/core/phone.js';
import { checkout, door, makeRemote, MOCK, profile, task, tmp, waitFor, withMock } from './helpers.js';

// Whoever goes silent is noticed after two and a half beats.
process.env.CREW_HEARTBEAT_MS ??= '400';

const open: { close(): unknown }[] = [];
afterEach(async () => {
  for (const t of open.splice(0)) await t.close();
});
const keep = <T extends { close(): unknown }>(t: T): T => (open.push(t), t);

/** The Cloudflare Worker when relay-worker/test.mjs runs this, else the built-in relay in its place. */
const server = async () => {
  const url = process.env.CREW_WORKER_URL;
  return url ? Number(new URL(url).port) : keep(await startRelay({ port: 0, host: '127.0.0.1' })).port;
};

const timings = { checkMs: 250, pollMs: 100, graceMs: 300, stepMs: 3000, challengeMs: 900, againMs: 100, lookMs: 100 };
/** The address of a laptop in another network: packets to it vanish. */
const FAR = '192.0.2.1';
const options = (name: string, meeting: string, more: Partial<TeamOptions> = {}): TeamOptions => ({
  profile: profile(name), providers: MOCK, approve: async () => true, home: tmp(`home-${name}-`), port: 0, listen: '127.0.0.1', address: () => FAR, timings, hub: { graceMs: 4000, retryMs: 100 }, saveMs: 200, boxMs: 50, joinMs: 3000, meeting, tunnel: () => ({ started: new Promise(() => {}), close: () => {} }), ...more,
});
const direct = (t: Team) => {
  const i = parseInvite(t.invite());
  const port = [i.relay, ...(i.also ?? [])].map((u) => new URL(u)).find((u) => u.hostname === FAR)!.port;
  return makeInvite(`ws://127.0.0.1:${port}`, t.code, t.passcode);
};
/** Counts every time somebody's connection to the team breaks. */
const breaks = (...ts: Team[]) => {
  const seen: string[] = [];
  for (const t of ts) for (const e of ['down', 'hub-left'] as const) t.agent.link.on(e, () => seen.push(`${t.agent.state!.members.find((m) => m.id === t.memberId)?.name} ${e}`));
  return seen;
};
const online = (t: Team) => t.agent.state?.via === 'tunnel' && !t.agent.state.internet;

describe('online through the meeting server', () => {
  it('is online within a second, with one link for people nearby and far away', async () => {
    const way = keep(await door(await server()));
    const { root, remote } = makeRemote();
    const asha = keep(await Team.host(options('Asha', way.url), { name: 'Shop', remote }));
    expect(asha.agent.state!.via).toBe('lan');
    const early = asha.invite(); // sent before the button was pressed
    const at = Date.now();
    await asha.goOnline();
    await waitFor(() => online(asha));
    expect(Date.now() - at).toBeLessThan(1000);
    expect(parseInvite(asha.invite())).toMatchObject({ relay: way.url, also: [expect.stringMatching(/^ws:\/\/192\.0\.2\.1:/)] });

    const [ben, cleo, dan] = (await Promise.all([Team.join(options('Ben', way.url), { invite: asha.invite() }), Team.join(options('Cleo', way.url), { invite: direct(asha) }), Team.join(options('Dan', way.url), { invite: early })])).map(keep);
    expect([ben, cleo, dan].map((t) => t.agent.link.url === way.url)).toEqual([true, false, true]);
    await asha.hub!.run({ contracts: 'c', tasks: ['a', 'b', 'c', 'd'].map((x) => task(x, [`${x}.js`])) });
    await waitFor(() => asha.hub!.phase === 'finished', 30_000);
    expect(new Set(asha.hub!.tasks.map((t) => t.assignee)).size).toBe(4);
    const dir = checkout(root, remote);
    expect(['a', 'b', 'c', 'd'].every((f) => existsSync(join(dir, `${f}.js`)))).toBe(true);
  });

  it('nobody notices when others join while work runs', async () => {
    const way = keep(await door(await server()));
    const asha = keep(await Team.host(options('Asha', way.url), { name: 'Shop', remote: makeRemote().remote, online: true }));
    await waitFor(() => online(asha));
    const first = (await Promise.all([Team.join(options('Ben', way.url), { invite: asha.invite() }), Team.join(options('Cleo', way.url), { invite: direct(asha) })])).map(keep);
    const broken = breaks(asha, ...first);
    let runs = 0;
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    await withMock(
      async (i, original) => {
        if (i.task) {
          runs++;
          await gate;
        }
        return original(i);
      },
      async () => {
        await asha.hub!.run({ contracts: 'c', tasks: ['a', 'b', 'c'].map((x) => task(x, [`${x}.js`])) });
        await waitFor(() => runs === 3);
        const names = ['D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'];
        const more = (await Promise.all(names.map((n, i) => Team.join(options(n, way.url), { invite: i % 2 ? asha.invite() : direct(asha) })))).map(keep);
        await waitFor(() => [asha, ...first, ...more].every((t) => t.agent.connected && t.agent.state!.members.filter((m) => m.online).length === 11), 20_000, 'all eleven');
        release();
        await waitFor(() => asha.hub!.phase === 'finished', 30_000);
      },
    );
    expect([broken, runs]).toEqual([[], 3]);
  });

  it('keeps people nearby together when the meeting server breaks, and gets the others back after it', async () => {
    const way = keep(await door(await server()));
    const asha = keep(await Team.host(options('Asha', way.url), { name: 'Shop', remote: makeRemote().remote, online: true }));
    await waitFor(() => online(asha));
    const near = keep(await Team.join(options('Ben', way.url), { invite: direct(asha) }));
    const away = keep(await Team.join(options('Cleo', way.url), { invite: asha.invite() }));
    const broken = breaks(asha, near);
    way.set('shut');
    await waitFor(() => !away.agent.connected);
    await new Promise((r) => setTimeout(r, 1200));
    way.set('open');
    await waitFor(() => away.agent.connected, 15_000, 'Cleo to be back');
    expect([broken, asha.hub!.epoch, !!asha.hub, online(asha)]).toEqual([[], 1, true, true]);
  });

  it('meets at the same place again when the main laptop dies', async () => {
    const way = keep(await door(await server()));
    const asha = keep(await Team.host(options('Asha', way.url), { name: 'Shop', remote: makeRemote().remote, online: true }));
    await waitFor(() => online(asha));
    const ben = keep(await Team.join(options('Ben', way.url), { invite: asha.invite() }));
    const cleo = keep(await Team.join(options('Cleo', way.url), { invite: asha.invite() }));
    const invite = asha.invite();
    await waitFor(() => cleo.agent.state!.members.length === 3 && ben.agent.state!.members.length === 3);
    asha.cut();
    await waitFor(() => !!ben.hub && online(ben) && ben.agent.connected && cleo.agent.connected && cleo.agent.state!.epoch === 2, 20_000, 'Ben to take over');
    expect([cleo.hub, cleo.agent.link.url]).toEqual([undefined, way.url]);
    // The link from before still leads to the team.
    const dan = keep(await Team.join(options('Dan', way.url), { invite }));
    expect(dan.agent.state!.hub).toBe(ben.memberId);
  });

  it('takes its seat back when a laptop that slept through a takeover claims it', async () => {
    const port = await server();
    const [own, way] = [keep(await door(port)), keep(await door(port))];
    const slow = { ...timings, checkMs: 60_000 }; // Asha finds out only when somebody tells
    const { remote } = makeRemote();
    const asha = keep(await Team.host(options('Asha', own.url, { timings: slow }), { name: 'Shop', remote, online: true }));
    await waitFor(() => online(asha));
    const there = makeInvite(way.url, asha.code, asha.passcode);
    const ben = keep(await Team.join(options('Ben', way.url), { invite: there }));
    await waitFor(() => ben.agent.state!.members.length === 2);
    own.set('dead');
    await waitFor(() => !!ben.hub && online(ben) && ben.agent.connected, 30_000, 'Ben to take over');
    own.set('shut');
    own.set('open'); // Asha is awake again, and still thinks that the team is hers
    await waitFor(() => !asha.hub && asha.agent.connected && asha.agent.state!.epoch === ben.hub!.epoch, 30_000, 'Asha to be a member');
    expect([!!ben.hub, ben.hub!.members.size, [...ben.hub!.members.values()].every((m) => m.online)]).toEqual([true, 2, true]);
  }, 60_000);

  it('opens a tunnel when the meeting server is down, and moves everybody there', async () => {
    const way = keep(await door(await server()));
    const made: { port: number; on: TunnelEvents }[] = [];
    const tunnel: TeamOptions['tunnel'] = (port, on) => (made.push({ port, on }), { started: Promise.resolve(), close: () => {} });
    way.set('shut');
    const asha = keep(await Team.host(options('Asha', way.url, { tunnel }), { name: 'Shop', remote: makeRemote().remote, online: true }));
    await waitFor(() => made.length === 1);
    const lane = keep(await door(made[0].port));
    made[0].on.online(lane.url);
    await waitFor(() => online(asha));
    expect(parseInvite(asha.invite()).relay).toBe(lane.url);
    const ben = keep(await Team.join(options('Ben', way.url), { invite: asha.invite() }));
    expect(ben.agent.link.url).toBe(lane.url);
  });
});
