// Full run: a relay, an owner hub, two member laptops with the mock CLI,
// a bare git remote. Checks planning, ownership, dependency order and merging.
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Agent } from '../src/core/agent.js';
import { Hub } from '../src/core/hub.js';
import { newPasscode, newTeamCode } from '../src/core/protocol.js';
import { startRelay } from '../src/core/relay.js';
import { makeRemote, sh, waitFor } from './helpers.js';

const cleanups: (() => unknown)[] = [];
afterAll(async () => {
  for (const c of cleanups.reverse()) await c();
});

describe('end to end with mock providers', () => {
  it('plans once, runs tasks on two laptops in dependency order, reverts stray edits and merges', async () => {
    const { root, remote } = makeRemote();
    const relay = await startRelay({ port: 0, host: '127.0.0.1' });
    cleanups.push(() => relay.close());
    const url = `ws://127.0.0.1:${relay.port}`;
    const team = newTeamCode();
    const pass = newPasscode();
    const logs: string[] = [];

    const hub = new Hub({ relay: url, team, passcode: pass, remote, workdir: join(root, 'owner'), log: (l) => logs.push(l) });
    await hub.start();
    cleanups.push(() => hub.close());

    const order: string[] = [];
    const mk = (name: string) =>
      new Agent({
        relay: url,
        team,
        passcode: pass,
        workdir: mkdtempSync(join(tmpdir(), `crew-${name}-`)),
        profile: { name, connectors: [] },
        providers: [{ id: 'mock', version: 'mock' }],
        approve: async (r) => {
          if (r.kind === 'task') order.push(r.task.id);
          return true;
        },
        log: (l) => logs.push(`${name}: ${l}`),
      });
    const asha = mk('Asha');
    const ben = mk('Ben');
    await asha.start();
    await ben.start();
    cleanups.push(() => asha.close(), () => ben.close());
    await waitFor(() => hub.members.size === 2);

    const ashaId = [...hub.members.values()].find((m) => m.name === 'Asha')!.id;
    hub.setOrchestrator(ashaId, 'mock');
    const { plan, problems } = await hub.plan('Build a tiny calculator');
    expect(problems).toEqual([]);
    expect(plan.tasks.map((t) => t.id)).toEqual(['api', 'ui']);

    const finished = new Promise((r) => hub.once('finished', r));
    await hub.run(plan);
    await finished;

    expect(hub.tasks.map((t) => t.state)).toEqual(['merged', 'merged']);
    expect(order).toEqual(['api', 'ui']); // ui waited for api to merge
    // Work went to both laptops.
    expect(new Set(hub.tasks.map((t) => t.assignee)).size).toBe(2);

    const check = join(root, 'check');
    sh(root, 'clone', '-b', 'crew/integration', remote, check);
    expect(existsSync(join(check, 'src/api.js'))).toBe(true);
    expect(existsSync(join(check, 'src/ui.js'))).toBe(true);
    expect(readFileSync(join(check, 'CREW_CONTRACTS.md'), 'utf8')).toMatch(/add\(a, b\)/);
    expect(existsSync(join(check, 'STRAY-api.txt'))).toBe(false);
    expect(existsSync(join(check, 'STRAY-ui.txt'))).toBe(false);
    expect(logs.join('\n')).toMatch(/threw away changes outside its files: STRAY-api.txt/);
    // main was not touched.
    expect(sh(check, 'log', '--oneline', 'origin/main').trim().split('\n')).toHaveLength(1);
  });
});
