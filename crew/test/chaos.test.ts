// Everything goes wrong at once: connections are cut, the meeting server drops out, people keep joining, and the
// main laptop dies. In the end everybody is in the same team and every task was merged once.
// CREW_CHAOS=5 runs five other sequences instead of the usual two.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startRelay } from '../src/core/relay.js';
import { Team, type TeamOptions } from '../src/core/team.js';
import { checkout, door, makeRemote, MOCK, profile, task, tmp, waitFor, withMock } from './helpers.js';

process.env.CREW_HEARTBEAT_MS ??= '400';

const open: { close(): unknown }[] = [];
afterEach(async (c) => {
  if (process.env.CREW_CHAOS_LOG) writeFileSync(join(process.env.CREW_CHAOS_LOG, `${c.task.name.replace(/\W+/g, '-')}.log`), diary.join('\n'));
  diary.length = 0;
  began = Date.now();
  for (const t of open.splice(0)) await t.close();
});
const keep = <T extends { close(): unknown }>(t: T): T => (open.push(t), t);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The same numbers every time for the same seed, so a failure can be repeated. */
const dice = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

/** What every laptop said, written down when CREW_CHAOS_LOG names a folder. */
const diary: string[] = [];
let began = Date.now();

const timings = { checkMs: 300, pollMs: 100, graceMs: 500, stepMs: 1500, challengeMs: 1200, againMs: 200, lookMs: 500 };
const options = (name: string, meeting: string, address: string): TeamOptions => ({
  profile: profile(name), providers: MOCK, approve: async () => true, home: tmp(`home-${name}-`), port: 0, listen: '127.0.0.1', address: () => address, timings, hub: { graceMs: 6000, retryMs: 100 }, saveMs: 300, boxMs: 50, joinMs: 15_000, meeting, log: (l) => diary.push(`${((Date.now() - began) / 1000).toFixed(2)} ${name}: ${l}`), tunnel: () => ({ started: new Promise(() => {}), close: () => {} }),
});

async function storm(seed: number, address: string, kill: boolean) {
  const roll = dice(seed);
  const story = { push: (what: string) => void (events.push(what), diary.push(`${((Date.now() - began) / 1000).toFixed(2)} ---- ${what}`)) };
  const events: string[] = [];
  const server = keep(await startRelay({ port: 0, host: '127.0.0.1' }));
  const way = keep(await door(server.port));
  const { root, remote } = makeRemote();
  const asha = keep(await Team.host(options('Asha', way.url, address), { name: 'Shop', remote, online: true }));
  await waitFor(() => asha.agent.state?.via === 'tunnel');
  const invite = asha.invite();
  const team: Team[] = [asha];
  const join_ = async (n: string) => void team.push(keep(await Team.join(options(n, way.url, address), { invite })));
  await Promise.all(['Ben', 'Cleo', 'Dan'].map(join_));
  const files = Array.from({ length: 12 }, (_, i) => `f${i}`);
  await withMock(
    async (i, original) => (i.task && (await pause(150 + roll() * 900)), original(i)),
    async () => {
      await asha.hub!.run({ contracts: 'c', tasks: files.map((f, i) => task(f, [`${f}.js`], i > 7 ? { dependsOn: [files[i - 8]] } : {})) });
      const joining: Promise<void>[] = [];
      const names = ['Eve', 'Finn', 'Gita', 'Hugo'];
      for (let n = 0; n < 14; n++) {
        const what = roll();
        const who = team[Math.floor(roll() * team.length)];
        if (what < 0.35) {
          story.push('cut one');
          (who.agent.link as unknown as { ws?: { terminate(): void } }).ws?.terminate();
        } else if (what < 0.6) {
          const mode = roll() < 0.5 ? 'shut' : 'dead';
          story.push(`server ${mode}`);
          way.set(mode);
          await pause(200 + roll() * 900);
          way.set('shut'); // what was swallowed never comes back
          way.set('open');
        } else if (names.length) {
          story.push('join');
          joining.push(join_(names.shift()!));
        } else {
          story.push('nudge');
          void who.wake();
        }
        if (kill && n === 7) {
          story.push('main laptop dies');
          team.splice(team.indexOf(asha), 1);
          asha.cut();
        }
        await pause(roll() * 400);
      }
      await Promise.all(joining);
      while (names.length) await join_(names.shift()!);
      const hub = () => team.filter((t) => t.hub);
      const say = () => `${events.join(', ')}\n${team.map((t) => `${t.agent.id.slice(0, 4)} hub=${!!t.hub} ${t.status.link} ${t.agent.link.url} ready=${t.agent.link.ready}`).join('\n')}\n${hub()[0]?.hub?.tasks.map((t) => `${t.id}:${t.state} ${t.lease} ${[...hub()[0].hub!.members.values()].find((m) => m.id === t.assignee)?.name ?? '-'}`).join('\n')}\n${team.map((t) => `${t.agent.state!.members.find((m) => m.id === t.memberId)?.name}: ${[...(t.agent as any).runs.keys()]} / ${[...(t.agent as any).unconfirmed.keys()]}`).join('\n')}`;
      await waitFor(() => hub().length === 1 && team.every((t) => t.agent.connected && t.agent.state!.hub === hub()[0].memberId), 45_000, 'one team').catch((e) => Promise.reject(new Error(`${e.message}\n${say()}`)));
      await waitFor(() => hub()[0]?.hub?.phase === 'finished', 45_000, 'the end of the work').catch((e) => Promise.reject(new Error(`${e.message}\n${say()}`)));
      const main = hub()[0].hub!;
      expect(main.tasks.filter((t) => t.state !== 'merged').map((t) => `${t.id} ${t.state}: ${t.error ?? ''}`)).toEqual([]);
      expect([...main.members.values()].filter((m) => m.online).length).toBe(team.length);
    },
  );
  const dir = checkout(root, remote);
  expect(files.filter((f) => !existsSync(join(dir, `${f}.js`)))).toEqual([]);
}

describe('a very bad day', () => {
  const extra = Number(process.env.CREW_CHAOS ?? 0);
  const from = Number(process.env.CREW_CHAOS_FROM ?? 100);
  const seeds = extra ? Array.from({ length: extra }, (_, i) => from + i) : [7, 8];
  for (const seed of seeds) it(`ends well (sequence ${seed})`, () => storm(seed, seed % 4 < 2 ? '127.0.0.1' : '192.0.2.1', seed % 2 === 0), 120_000);
});
