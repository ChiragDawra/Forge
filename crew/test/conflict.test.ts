// A merge conflict is repaired by the laptop that owns the task, not by the orchestrator.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Agent } from '../src/core/agent.js';
import { drivers } from '../src/core/drivers/index.js';
import { Hub } from '../src/core/hub.js';
import { newPasscode, newTeamCode } from '../src/core/protocol.js';
import { startRelay } from '../src/core/relay.js';
import { makeRemote, sh, waitFor } from './helpers.js';

describe('conflict repair', () => {
  it('turns a merge conflict into a fix task for the same laptop, then merges', async () => {
    const { root, remote } = makeRemote();
    const relay = await startRelay({ port: 0, host: '127.0.0.1' });
    const url = `ws://127.0.0.1:${relay.port}`;
    const team = newTeamCode();
    const pass = newPasscode();
    const hub = new Hub({ relay: url, team, passcode: pass, remote, workdir: join(root, 'owner') });
    await hub.start();
    const agent = new Agent({ relay: url, team, passcode: pass, workdir: mkdtempSync(join(tmpdir(), 'crew-c-')), profile: { name: 'Asha', connectors: [] }, providers: [{ id: 'mock', version: 'mock' }], approve: async () => true });
    await agent.start();
    await waitFor(() => hub.members.size === 1);

    // While the task runs, someone else changes the same file on the integration branch.
    const original = drivers.mock.run;
    let sabotaged = false;
    drivers.mock.run = async (i) => {
      if (!sabotaged && !i.task?.fixOf) {
        sabotaged = true;
        const other = join(root, 'other');
        sh(root, 'clone', '-b', 'crew/integration', remote, other);
        writeFileSync(join(other, 'shared.js'), 'export const v = "theirs";\n');
        sh(other, 'add', '.');
        sh(other, '-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-m', 'someone else');
        sh(other, 'push', 'origin', 'crew/integration');
      }
      const r = await original(i);
      writeFileSync(join(i.cwd, 'shared.js'), `export const v = "${i.task?.fixOf ? 'resolved' : 'ours'}";\n`);
      return r;
    };
    try {
      const finished = new Promise((r) => hub.once('finished', r));
      await hub.run({ contracts: 'c', tasks: [{ id: 'one', title: 'One', prompt: 'p', owns: ['shared.js'], dependsOn: [] }] });
      await finished;
      expect(hub.tasks.map((t) => [t.id, t.state])).toEqual([
        ['one', 'merged'],
        ['one-fix1', 'merged'],
      ]);
      const check = join(root, 'check');
      sh(root, 'clone', '-b', 'crew/integration', remote, check);
      expect(readFileSync(join(check, 'shared.js'), 'utf8')).toContain('resolved');
    } finally {
      drivers.mock.run = original;
      agent.close();
      hub.close();
      await relay.close();
    }
  });
});
