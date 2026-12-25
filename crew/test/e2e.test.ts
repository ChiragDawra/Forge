// Full runs: a relay, a hub, several laptops with the practice agent, and a bare git remote.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProviderInfo } from '../src/core/protocol.js';
import { checkout, finished, setup, sh, task, waitFor, withMock } from './helpers.js';

describe('end to end with the practice agent', () => {
  it('plans once, runs in dependency order, throws away stray edits, merges, and shares one brief', async () => {
    const s = await setup();
    const order: string[] = [];
    const approve = async (r: any) => (r.kind === 'task' && order.push(r.task.id), true);
    const asha = await s.laptop('Asha', { autoApprove: false }, { approve });
    const ben = await s.laptop('Ben', { autoApprove: false }, { approve });

    s.hub.setCaptain({ member: asha.id, provider: 'mock' });
    const { plan, problems } = await s.hub.plan('Build a tiny calculator');
    expect(problems).toEqual([]);
    expect(plan.tasks.map((t) => t.id)).toEqual(['api', 'ui']);
    expect(s.hub.phase).toBe('review');
    expect(s.hub.captainCalls).toBe(1);

    const end = finished(s.hub);
    await s.hub.run(plan);
    await end;
    expect(s.hub.tasks.map((t) => t.state)).toEqual(['merged', 'merged']);
    expect(order).toEqual(['api', 'ui']);
    expect(s.hub.captainCalls).toBe(1); // everything after the plan was plain code

    const check = checkout(s.root, s.remote);
    expect(existsSync(join(check, 'src/api.js'))).toBe(true);
    expect(existsSync(join(check, 'src/ui.js'))).toBe(true);
    expect(readFileSync(join(check, 'CREW_CONTRACTS.md'), 'utf8')).toMatch(/add\(a, b\)/);
    expect(existsSync(join(check, 'STRAY-api.txt'))).toBe(false);
    expect(s.logs.join('\n')).toMatch(/threw away changes outside its files: STRAY-api.txt/);
    expect(existsSync(join(check, '.crew/notes/api.md'))).toBe(true);

    // The same context everywhere: on every laptop and in the repository.
    await waitFor(() => /ui by/.test(asha.brief.text) && asha.brief.text === ben.brief.text);
    expect(asha.brief.text).toContain('Built src/api.js');
    expect(readFileSync(join(check, '.crew/brief.md'), 'utf8')).toContain('Built src/ui.js');
    // main was not touched.
    expect(sh(check, 'log', '--oneline', 'origin/main').trim().split('\n')).toHaveLength(1);
    await s.close();
  });

  it('gives each worker the newest brief, with the notes of what was merged before it', async () => {
    const s = await setup();
    await s.laptop('Asha');
    const prompts: Record<string, string> = {};
    // What the main laptop sent last when it handed out each task, however slow this computer is.
    const link = (s.hub as unknown as { link: { broadcast(m: { type: string; text?: string }): void; send(to: string, m: { type: string; task?: { id: string } }): void } }).link;
    const [broadcast, send] = [link.broadcast.bind(link), link.send.bind(link)];
    const known: Record<string, string> = {};
    let last = '';
    link.broadcast = (m) => (m.type === 'brief' && (last = m.text!), broadcast(m));
    link.send = (to, m) => (m.type === 'offer' && (known[m.task!.id] = last), send(to, m));
    await withMock(
      (i, original) => {
        if (i.task) prompts[i.task.id] = i.prompt;
        return original(i);
      },
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'Ports: 4000', tasks: [task('api', ['api.js']), task('ui', ['ui.js'], { dependsOn: ['api'] })] });
        await end;
      },
    );
    expect(known.api).toContain('Ports: 4000');
    expect(known.ui).toContain('api by Asha: Built api.js.');
    expect(prompts.ui.startsWith('# Team brief')).toBe(true);
    expect(prompts.ui).toContain('Ports: 4000');
    expect(prompts.ui).toContain('api by Asha: Built api.js.');
    expect(prompts.api).not.toContain('Built api.js');
    await s.close();
  });

  it('hires workers when there is more to do than hands, up to the limit of the laptop', async () => {
    const s = await setup();
    const a = await s.laptop('Asha', { maxWorkers: 3 });
    let now = 0;
    let most = 0;
    await withMock(
      async (i, original) => {
        most = Math.max(most, ++now);
        await waitFor(() => most === 3); // nobody goes on before three work at the same time
        const r = await original(i);
        now--;
        return r;
      },
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'c', tasks: ['a', 'b', 'c', 'd'].map((x) => task(x, [`${x}.js`])) });
        await waitFor(() => a.workers.length === 3);
        expect(new Set(a.workers.map((w) => w.name)).size).toBe(3);
        await end;
      },
    );
    expect(most).toBe(3);
    await waitFor(() => a.workers.length === 1); // hired workers leave when the work is over
    await s.close();
  });

  it('uses the provider and model the plan asked for, and several providers in one team', async () => {
    const s = await setup();
    const two: ProviderInfo[] = [{ id: 'mock', version: 'mock' }, { id: 'custom', version: 'x' }];
    const { drivers } = await import('../src/core/drivers/index.js');
    const original = drivers.custom.run;
    const seen: string[] = [];
    drivers.custom.run = async (i) => {
      seen.push(`${i.task!.id} ${i.model}`);
      writeFileSync(join(i.cwd, 'b.js'), 'b\n');
      return { ok: true, text: 'ok' };
    };
    await s.laptop('Asha', { maxWorkers: 2 }, { providers: two });
    const end = finished(s.hub);
    await s.hub.run({ contracts: 'c', tasks: [task('a', ['a.js'], { provider: 'mock' }), task('b', ['b.js'], { provider: 'custom', model: 'small' })] });
    await end;
    drivers.custom.run = original;
    expect(seen).toEqual(['b small']);
    expect(s.hub.tasks.map((t) => [t.id, t.provider, t.state])).toEqual([['a', 'mock', 'merged'], ['b', 'custom', 'merged']]);
    await s.close();
  });

  it('lets a laptop divide a large task among its own workers', async () => {
    const s = await setup();
    await s.laptop('Asha', { maxWorkers: 3 });
    process.env.CREW_MOCK_PARTS = JSON.stringify([
      { id: 'left', title: 'Left', prompt: 'p', owns: ['src/left.js'], dependsOn: [] },
      { id: 'right', title: 'Right', prompt: 'p', owns: ['src/right.js'], dependsOn: [] },
      { id: 'join', title: 'Join', prompt: 'p', owns: ['src/index.js'], dependsOn: ['left', 'right'] },
    ]);
    // Two standing workers, so one is free when the task arrives.
    s.hub.members.values().next().value!.workers.length;
    const agent = await s.laptop('Ben', { maxWorkers: 3, workers: [{ name: 'Ada', provider: 'mock' }, { name: 'Lin', provider: 'mock' }] });
    try {
      const end = finished(s.hub);
      await s.hub.run({ contracts: 'c', tasks: [task('app', ['src/**'], { split: true, assignee: 'Ben' }), task('docs', ['docs.md'], { dependsOn: ['app'] })] });
      await end;
      expect(s.hub.tasks.map((t) => [t.id, t.state])).toEqual([['app', 'merged'], ['app-left', 'merged'], ['app-right', 'merged'], ['app-join', 'merged'], ['docs', 'merged']]);
      expect(s.hub.tasks[1].parent).toBe('app');
      expect(agent.id).toBeTruthy();
      expect(existsSync(join(checkout(s.root, s.remote), 'src/index.js'))).toBe(true);
    } finally {
      delete process.env.CREW_MOCK_PARTS;
    }
    await s.close();
  });

  it('carries decisions and finished work into the next goal, on new branches', async () => {
    const s = await setup();
    const a = await s.laptop('Asha');
    let end = finished(s.hub);
    await s.hub.run({ contracts: 'first', tasks: [task('api', ['api.js'])] });
    await end;
    end = finished(s.hub);
    await s.hub.run({ contracts: 'second', tasks: [task('api', ['api2.js'])] });
    expect(s.hub.tasks[0].branch).toBe('crew/g2-api');
    await end;
    await waitFor(() => a.brief.text.includes('second'));
    expect(a.brief.text).toContain('Built api.js');
    expect(existsSync(join(checkout(s.root, s.remote), 'api2.js'))).toBe(true);
    await s.close();
  });
});
