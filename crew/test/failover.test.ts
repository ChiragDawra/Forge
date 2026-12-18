// Work keeps moving when a laptop hits a usage limit or drops off the network.
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Agent } from '../src/core/agent.js';
import { drivers } from '../src/core/drivers/index.js';
import { Hub } from '../src/core/hub.js';
import { newPasscode, newTeamCode } from '../src/core/protocol.js';
import { startRelay } from '../src/core/relay.js';
import { makeRemote, sh, waitFor } from './helpers.js';

async function setup() {
  const { root, remote } = makeRemote();
  const relay = await startRelay({ port: 0, host: '127.0.0.1' });
  const url = `ws://127.0.0.1:${relay.port}`;
  const team = newTeamCode();
  const pass = newPasscode();
  const logs: string[] = [];
  const hub = new Hub({ relay: url, team, passcode: pass, remote, workdir: join(root, 'owner'), log: (l) => logs.push(l) });
  await hub.start();
  const agent = (name: string, approve: () => Promise<boolean> = async () => true) =>
    new Agent({ relay: url, team, passcode: pass, workdir: mkdtempSync(join(tmpdir(), `crew-${name}-`)), profile: { name, connectors: [] }, providers: [{ id: 'mock', version: 'mock' }], approve });
  return { root, remote, relay, hub, agent, logs };
}

describe('failover', () => {
  it('hands a task to another laptop with its partial work when a CLI hits its usage limit', async () => {
    const { root, remote, relay, hub, agent, logs } = await setup();
    const a = agent('Asha');
    await a.start();
    await waitFor(() => hub.members.size === 1);
    const b = agent('Ben');

    const original = drivers.mock.run;
    drivers.mock.run = async (i) => {
      if (i.scratch.includes('crew-Asha-')) {
        mkdirSync(dirname(join(i.cwd, 'src/app.js')), { recursive: true });
        writeFileSync(join(i.cwd, 'src/app.js'), '// part 1 by Asha\n');
        return { ok: false, text: '', error: "You've hit your usage limit. Resets at 9pm." };
      }
      const before = readFileSync(join(i.cwd, 'src/app.js'), 'utf8');
      writeFileSync(join(i.cwd, 'src/app.js'), before + '// part 2 by Ben\n');
      return { ok: true, text: 'finished the rest' };
    };
    try {
      const finished = new Promise((r) => hub.once('finished', r));
      await hub.run({ contracts: 'c', tasks: [{ id: 'app', title: 'App', prompt: 'p', owns: ['src/app.js'], dependsOn: [], assignee: 'Asha' }] });
      await waitFor(() => logs.some((l) => /hit a usage limit on app/.test(l)));
      await b.start(); // Ben joins later and picks the task up
      await finished;
      expect(hub.tasks[0].state).toBe('merged');
      expect(hub.members.get(hub.tasks[0].assignee!)!.name).toBe('Ben');
      const check = join(root, 'check');
      sh(root, 'clone', '-b', 'crew/integration', remote, check);
      expect(readFileSync(join(check, 'src/app.js'), 'utf8')).toBe('// part 1 by Asha\n// part 2 by Ben\n');
    } finally {
      drivers.mock.run = original;
      a.close();
      b.close();
      hub.close();
      await relay.close();
    }
  });

  it('moves unfinished tasks off a laptop that goes offline', async () => {
    const { relay, hub, agent, logs } = await setup();
    let offered = 0;
    const a = agent('Asha', () => {
      offered++;
      return new Promise(() => {}); // never answers, then disappears
    });
    await a.start();
    await waitFor(() => hub.members.size === 1);
    const b = agent('Ben');
    await b.start();
    await waitFor(() => hub.members.size === 2);
    try {
      const finished = new Promise((r) => hub.once('finished', r));
      await hub.run({ contracts: 'c', tasks: [{ id: 'x', title: 'X', prompt: 'p', owns: ['x.js'], dependsOn: [], assignee: 'Asha' }] });
      await waitFor(() => offered === 1);
      a.close();
      await finished;
      expect(logs.join('\n')).toMatch(/x moved off Asha/);
      expect(hub.tasks[0].state).toBe('merged');
      expect(hub.members.get(hub.tasks[0].assignee!)!.name).toBe('Ben');
    } finally {
      b.close();
      hub.close();
      await relay.close();
    }
  });
});
