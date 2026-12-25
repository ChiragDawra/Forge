// Work keeps moving when an AI tool hits its limit, a worker hangs, or a laptop disappears.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkout, finished, setup, sh, task, waitFor, withMock } from './helpers.js';

const put = (cwd: string, path: string, text: string) => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), text);
};
const isAsha = (scratch: string) => scratch.includes('crew-Asha-');

describe('failover of work', () => {
  it('hands a task on with its saved work when an AI tool hits its usage limit', async () => {
    const s = await setup();
    const asha = await s.laptop('Asha');
    await withMock(
      async (i) => {
        if (isAsha(i.scratch)) {
          put(i.cwd, 'src/app.js', '// part 1 by Asha\n');
          return { ok: false, text: '', error: "You've hit your usage limit. Resets in 2h." };
        }
        put(i.cwd, 'src/app.js', readFileSync(join(i.cwd, 'src/app.js'), 'utf8') + '// part 2 by Ben\n');
        return { ok: true, text: 'finished the rest' };
      },
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'c', tasks: [task('app', ['src/app.js'], { assignee: 'Asha' })] });
        await waitFor(() => s.logs.some((l) => /reached its limit on app; handing it on with its saved progress/.test(l)));
        const rest = s.hub.state().rests[0];
        expect(rest).toMatchObject({ member: asha.id, provider: 'mock' });
        expect(Math.round((rest.until - Date.now()) / 60_000)).toBe(120); // read from the message
        const ben = await s.laptop('Ben'); // joins later and picks it up
        await end;
        expect(s.hub.tasks[0]).toMatchObject({ state: 'merged', assignee: ben.id, attempts: 0 });
        expect(readFileSync(join(checkout(s.root, s.remote), 'src/app.js'), 'utf8')).toBe('// part 1 by Asha\n// part 2 by Ben\n');
      },
    );
    await s.close();
  });

  it('moves unfinished tasks off a laptop that goes offline before its person answered', async () => {
    const s = await setup();
    let offered = 0;
    const asha = await s.laptop('Asha', { autoApprove: false }, { approve: () => (offered++, new Promise(() => {})) });
    const ben = await s.laptop('Ben');
    const end = finished(s.hub);
    await s.hub.run({ contracts: 'c', tasks: [task('x', ['x.js'], { assignee: 'Asha' })] });
    await waitFor(() => offered === 1);
    asha.close();
    await end;
    expect(s.logs.join('\n')).toMatch(/x moved off Asha/);
    expect(s.hub.tasks[0]).toMatchObject({ state: 'merged', assignee: ben.id });
    await s.close();
  });

  it('continues from the saved progress of a laptop that died in the middle of a task', async () => {
    const s = await setup();
    const asha = await s.laptop('Asha');
    await withMock(
      async (i) => {
        if (isAsha(i.scratch)) {
          put(i.cwd, 'src/app.js', 'half\n');
          put(i.cwd, 'secret.txt', 'not mine\n');
          await new Promise((r) => i.signal!.addEventListener('abort', r)); // still busy when the battery dies
          return { ok: false, text: '', error: 'gone' };
        }
        put(i.cwd, 'src/app.js', readFileSync(join(i.cwd, 'src/app.js'), 'utf8') + 'whole\n');
        return { ok: true, text: 'ok' };
      },
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'c', tasks: [task('app', ['src/app.js'])] });
        await waitFor(() => !!s.hub.tasks[0].saved);
        const wip = checkout(s.root, s.remote, 'crew/app');
        expect(readFileSync(join(wip, 'src/app.js'), 'utf8')).toBe('half\n');
        expect(existsSync(join(wip, 'secret.txt'))).toBe(false); // only its own files are saved
        expect(sh(wip, 'log', '-1', '--format=%s')).toContain('[skip ci]');
        asha.cut();
        await waitFor(() => s.hub.tasks[0].from === 'crew/app');
        await s.laptop('Ben');
        await end;
        expect(readFileSync(join(checkout(s.root, s.remote), 'src/app.js'), 'utf8')).toBe('half\nwhole\n');
      },
    );
    await s.close();
  });

  it('lets a laptop that only blinked keep its task', async () => {
    const s = await setup({ graceMs: 5000 });
    const asha = await s.laptop('Asha');
    await s.laptop('Ben');
    let runs = 0;
    let release = () => {};
    await withMock(
      async (i, original) => {
        runs++;
        await new Promise<void>((r) => (release = r));
        return original(i);
      },
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'c', tasks: [task('app', ['app.js'], { assignee: 'Asha' })] });
        await waitFor(() => runs === 1);
        (asha.link as any).ws.terminate(); // Wi-Fi drops for a moment
        await waitFor(() => !s.hub.members.get(asha.id)!.online);
        release(); // and the work finishes while it is away
        await end;
        expect(runs).toBe(1);
        expect(s.hub.tasks[0]).toMatchObject({ state: 'merged', assignee: asha.id, lease: 1 });
      },
    );
    await s.close();
  });

  it('stops a worker that repeats itself and one that goes silent, then lets someone else try', async () => {
    const s = await setup();
    await s.laptop('Asha', { maxWorkers: 2 });
    let first = true;
    await withMock(
      async (i, original) => {
        if (!first) return original(i);
        first = false;
        for (let n = 0; n < 40 && !i.signal!.aborted; n++) {
          i.onActivity!({ kind: 'run', text: 'npm test', at: Date.now() });
          await new Promise((r) => setTimeout(r, 5));
        }
        return { ok: false, text: '', error: 'Stopped.' };
      },
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'c', tasks: [task('app', ['app.js'])] });
        await end;
        expect(s.logs.join('\n')).toMatch(/repeated the same step 12 times/);
        expect(s.hub.tasks[0]).toMatchObject({ state: 'merged', attempts: 1 });
      },
    );
    await s.close();
  });

  it('asks the Captain to rewrite a task that failed twice, once', async () => {
    const s = await setup();
    await s.laptop('Asha');
    const prompts: string[] = [];
    await withMock(
      async (i, original) => {
        if (i.schema) return original(i);
        prompts.push(i.task!.prompt);
        return i.task!.prompt === 'Try a simpler way.' ? original(i) : { ok: false, text: '', error: 'it does not compile' };
      },
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'c', tasks: [task('app', ['app.js'])] });
        await end;
        expect(prompts).toEqual(['Do app', 'Do app', 'Try a simpler way.']);
        expect(s.hub.tasks[0]).toMatchObject({ state: 'merged', rescued: true });
        expect(s.hub.captainCalls).toBe(1);
      },
    );
    await s.close();
  });

  it('uses another AI tool as Captain when the chosen one is out', async () => {
    const s = await setup();
    const asha = await s.laptop('Asha');
    const ben = await s.laptop('Ben');
    s.hub.setCaptain({ member: asha.id, provider: 'mock' });
    await withMock(
      (i, original) => (isAsha(i.scratch) ? Promise.resolve({ ok: false, text: '', error: 'usage limit reached' }) : original(i)),
      async () => {
        const { plan } = await s.hub.plan('Build it');
        expect(plan.tasks).toHaveLength(2);
        expect(s.logs.join('\n')).toMatch(/Ben's Practice agent steps in as Captain/);
        expect(s.hub.captain!.member).toBe(asha.id); // the owner's choice stays for next time
        expect(s.hub.captainLine().map((c) => c.member)).toEqual([ben.id]); // while Asha's rests
      },
    );
    await s.close();
  });

  it('keeps finished work and merges it when the git server is back', async () => {
    const s = await setup({ retryMs: 150 });
    await s.laptop('Asha');
    const { renameSync } = await import('node:fs');
    const end = finished(s.hub);
    let hid = false;
    s.hub.on('update', (st) => {
      if (!hid && st.tasks[0]?.state === 'done') hid = true;
    });
    // Hide the remote just before the merge, as if the network dropped.
    const original = (s.hub as any).mergeTask.bind(s.hub);
    let calls = 0;
    (s.hub as any).mergeTask = async (t: unknown) => {
      if (++calls === 1) {
        renameSync(s.remote, `${s.remote}.away`);
        setTimeout(() => renameSync(`${s.remote}.away`, s.remote), 400);
        throw new Error('unable to access remote: Could not resolve host');
      }
      return original(t);
    };
    await s.hub.run({ contracts: 'c', tasks: [task('app', ['app.js'])] });
    await end;
    expect(calls).toBeGreaterThan(1);
    expect(s.hub.tasks[0].state).toBe('merged');
    await s.close();
  });
});
