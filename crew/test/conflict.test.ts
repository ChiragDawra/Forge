// A merge conflict is repaired by the laptop that made the change, not by the Captain.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkout, finished, setup, sh, task, withMock } from './helpers.js';

const someoneElse = (root: string, remote: string, n: number) => {
  const other = join(root, `other${n}`);
  sh(root, 'clone', '-b', 'crew/integration', remote, other);
  writeFileSync(join(other, 'shared.js'), `export const v = "theirs ${n}";\n`);
  sh(other, 'add', '.');
  sh(other, '-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-m', 'someone else');
  sh(other, 'push', 'origin', 'crew/integration');
};

describe('conflict repair', () => {
  it('gives the task back to the same laptop with the conflict in the files, then merges', async () => {
    const s = await setup();
    const asha = await s.laptop('Asha');
    await s.laptop('Ben');
    let sabotaged = false;
    let sawMarkers = false;
    await withMock(
      async (i, original) => {
        if (!sabotaged) {
          sabotaged = true;
          someoneElse(s.root, s.remote, 1);
        }
        const repair = !!i.task?.repair;
        if (repair) sawMarkers = readFileSync(join(i.cwd, 'shared.js'), 'utf8').includes('<<<<<<<');
        const r = await original(i);
        writeFileSync(join(i.cwd, 'shared.js'), `export const v = "${repair ? 'resolved' : 'ours'}";\n`);
        return r;
      },
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'c', tasks: [task('one', ['shared.js'], { assignee: 'Asha' })] });
        await end;
        expect(s.hub.tasks).toHaveLength(1);
        expect(s.hub.tasks[0]).toMatchObject({ id: 'one', state: 'merged', conflicts: 1, assignee: asha.id });
        expect(sawMarkers).toBe(true);
        expect(readFileSync(join(checkout(s.root, s.remote), 'shared.js'), 'utf8')).toContain('resolved');
      },
    );
    await s.close();
  });

  it('gives up after two repairs that leave markers behind', async () => {
    const s = await setup();
    await s.laptop('Asha');
    let n = 0;
    await withMock(
      async (i) => {
        if (!i.task?.repair) {
          someoneElse(s.root, s.remote, ++n);
          writeFileSync(join(i.cwd, 'shared.js'), 'export const v = "ours";\n');
        }
        return { ok: true, text: 'done' }; // leaves the markers in place
      },
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'c', tasks: [task('one', ['shared.js'])] });
        s.hub.captainCalls = 99; // no rescue in this test
        await end;
        expect(s.hub.tasks[0].state).toBe('failed');
        expect(s.hub.tasks[0].error).toMatch(/Conflict markers/);
      },
    );
    await s.close();
  });
});
