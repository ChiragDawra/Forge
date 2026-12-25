// Workers a person builds: types, effort, own instructions, breaks, and a full house of 15.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanWorkers, loadProfile, saveProfile, strictest, type WorkerSetup } from '../src/core/connectors.js';
import { codexArgs, codexChoices } from '../src/core/drivers/codex.js';
import { claudeArgs } from '../src/core/drivers/claude.js';
import { drivers } from '../src/core/drivers/index.js';
import { opencodeChoices } from '../src/core/drivers/opencode.js';
import type { RunInput } from '../src/core/drivers/types.js';
import { effortsFor, MAX_WORKERS } from '../src/core/providers.js';
import { WORKER_TYPES } from '../src/core/worker-types.js';
import { setup, tmp, waitFor } from './helpers.js';

const real = drivers.mock.run;
const old = { ...process.env };
afterEach(() => {
  drivers.mock.run = real;
  process.env = { ...old };
});
/** See what each run was asked for, and hold it until released. */
function watch(ms = 0) {
  const runs: RunInput[] = [];
  drivers.mock.run = async (i) => {
    runs.push(i);
    if (ms) await new Promise((r) => setTimeout(r, ms));
    return real(i);
  };
  return runs;
}
const plan = (n: number, more: object = {}) => ({ contracts: 'c', tasks: Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}`, title: `Task ${i + 1}`, prompt: `Write file ${i + 1}.`, owns: [`f${i + 1}.js`], dependsOn: [], ...more })) });
const MOCK2 = [{ id: 'mock' as const, version: 'mock', models: ['practice-fast', 'practice-careful'], efforts: { 'practice-careful': ['low', 'high'] } }];

describe('settings of a worker', () => {
  it('gives every worker an id that stays when others are removed', () => {
    const first = cleanWorkers([{ name: 'Ada', provider: 'mock' }, { name: 'Lin', provider: 'mock' }, { id: 'x9', name: 'Kai', provider: 'mock' }]);
    expect(first.map((w) => w.id)).toEqual(['1', '2', 'x9']);
    const later = cleanWorkers([...first.slice(1), { name: 'New', provider: 'mock' }]);
    expect(later.map((w) => [w.id, w.name])).toEqual([['2', 'Lin'], ['x9', 'Kai'], ['3', 'New']]);
    expect(new Set(cleanWorkers([{ id: 'a', name: '', provider: 'mock' }, { id: 'a', name: '', provider: 'mock' }]).map((w) => w.id)).size).toBe(2);
  });
  it('keeps to the limits and saves everything it was given', async () => {
    const file = join(tmp(), 'p.json');
    const w: WorkerSetup = { id: 'k1', name: 'Ada', provider: 'codex', model: 'gpt-6-luna', effort: 'high', role: 'tester', instructions: ' Test first. ', commands: 'none', skills: ['x'], off: true };
    await saveProfile({ ...(await loadProfile(file)), workers: [w, ...Array.from({ length: 30 }, () => ({ name: '', provider: 'mock' as const }))] }, file);
    const back = (await loadProfile(file)).workers!;
    expect(back).toHaveLength(MAX_WORKERS);
    expect(back[0]).toEqual({ ...w, instructions: 'Test first.' });
    expect(cleanWorkers([{ name: 'x'.repeat(99), provider: 'mock', instructions: 'y'.repeat(9999) }])[0]).toMatchObject({ name: 'x'.repeat(20), instructions: 'y'.repeat(4000) });
  });
  it('can only be stricter than the laptop', () => {
    expect([strictest('all', 'none'), strictest('none', 'all'), strictest('dev', undefined), strictest(undefined, 'all'), strictest('all', 'dev')]).toEqual(['none', 'none', 'dev', 'dev', 'dev']);
  });
  it('has complete types to start from', () => {
    expect(new Set(WORKER_TYPES.map((t) => t.id)).size).toBe(WORKER_TYPES.length);
    for (const t of WORKER_TYPES) expect(t.role && t.about && t.instructions.length > 60 && t.instructions.length < 4000).toBeTruthy();
  });
});

describe('models and effort of each tool', () => {
  it('Codex: the visible models, best first, each with its own levels', () => {
    const c = codexChoices(JSON.stringify({ models: [
      { slug: 'small', visibility: 'list', priority: 9, supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'low' }] },
      { slug: 'secret', visibility: 'hide', priority: 1, supported_reasoning_levels: [{ effort: 'low' }] },
      { slug: 'big', visibility: 'list', priority: 2, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'ultra' }] },
    ] }));
    expect(c.models).toEqual(['big', 'small']);
    expect(c.efforts).toEqual({ big: ['low', 'medium', 'ultra'], small: ['low', 'medium'], '': ['low', 'medium'] });
    expect(effortsFor(c, 'big')).toContain('ultra');
    expect(effortsFor(c)).toEqual(['low', 'medium']);
  });
  it('OpenCode: levels come from the details of each model', () => {
    const c = opencodeChoices('paid/one\n{\n  "id": "one",\n  "variants": {\n    "max": {},\n    "low": {}\n  }\n}\nopencode/big-pickle\n{\n  "variants": {}\n}\n');
    expect(c.models).toEqual(['opencode/big-pickle', 'paid/one']);
    expect(c.efforts).toEqual({ 'paid/one': ['low', 'max'] });
    expect(opencodeChoices('a/b\nc/d\n').models).toEqual(['a/b', 'c/d']);
  });
  it('is passed on in the words of each tool', () => {
    const i = { cwd: '.', prompt: 'p', scratch: '.', model: 'm', effort: 'high' };
    expect(codexArgs(i, 'out').join(' ')).toMatch(/--ephemeral --skip-git-repo-check -o out --ignore-user-config -m m --effort high -$/);
    expect(codexArgs({ ...i, ownSetup: true }, 'out')).not.toContain('--ignore-user-config');
    expect(claudeArgs(i, []).join(' ')).toMatch(/--model m --effort high/);
  });
});

describe('workers in a team', () => {
  it('get their own role, instructions, model, effort and limits; teammates do not see the private part', async () => {
    const runs = watch();
    const s = await setup();
    const a = await s.laptop('Asha', { commands: 'dev', skills: ['one', 'two'], efforts: { mock: 'high' }, workers: [{ name: 'Tess', provider: 'mock', model: 'practice-careful', role: 'tester', effort: 'low', instructions: 'Always count to ten.', commands: 'none' }] }, { providers: MOCK2 });
    await waitFor(() => s.hub.members.size === 1);
    await s.hub.run(plan(1));
    await waitFor(() => s.hub.phase === 'finished');
    expect(runs[0]).toMatchObject({ model: 'practice-careful', effort: 'low', commands: 'none' });
    expect(runs[0].prompt).toMatch(/You are Tess[^\n]*Your role: tester\.\n\nStanding instructions[^\n]*\nAlways count to ten\./);
    expect(a.state!.members[0].workers[0]).toEqual({ id: `${a.id}:1`, name: 'Tess', provider: 'mock', model: 'practice-careful', role: 'tester', effort: 'low' });
    expect(JSON.stringify(a.state)).not.toContain('count to ten');
    await s.close();
  });

  it('leaves out a level the model does not know, and uses the usual one of the laptop', async () => {
    const runs = watch();
    const s = await setup();
    await s.laptop('Asha', { efforts: { mock: 'high' }, maxWorkers: 2, workers: [{ name: 'A', provider: 'mock', model: 'practice-fast', effort: 'low' }, { name: 'B', provider: 'mock', model: 'practice-careful' }] }, { providers: MOCK2 });
    await waitFor(() => s.hub.members.size === 1);
    await s.hub.run(plan(2));
    await waitFor(() => s.hub.phase === 'finished');
    expect(new Map(runs.map((r) => [r.model, r.effort]))).toEqual(new Map([['practice-fast', undefined], ['practice-careful', 'high']]));
    await s.close();
  });

  it('15 on one laptop work at the same time, and all of it is merged', async () => {
    const runs = watch(1500);
    const s = await setup();
    const a = await s.laptop('Asha', { maxWorkers: 15, workers: Array.from({ length: 15 }, () => ({ name: '', provider: 'mock' as const })) });
    await waitFor(() => s.hub.members.size === 1);
    expect(new Set(a.workers.map((w) => w.name.toLowerCase())).size).toBe(15);
    await s.hub.run(plan(20));
    await waitFor(() => a.running().length === 15, 30_000, '15 running');
    await waitFor(() => s.hub.phase === 'finished', 90_000, 'the end');
    expect(s.hub.tasks.every((t) => t.state === 'merged')).toBe(true);
    expect(runs).toHaveLength(20);
    await s.close();
  }, 120_000);

  it('a paused worker gets nothing; without hiring the Captain adds nobody', async () => {
    watch(150);
    const s = await setup();
    const a = await s.laptop('Asha', { maxWorkers: 6, hiring: false, workers: [{ name: 'On', provider: 'mock' }, { name: 'Off', provider: 'mock', off: true }] });
    await waitFor(() => s.hub.members.size === 1);
    expect(a.workers.map((w) => w.name)).toEqual(['On']);
    let most = 0;
    a.on('state', () => (most = Math.max(most, a.workers.length)));
    await s.hub.run({ ...plan(3), hires: [{ role: 'x', member: 'Asha', provider: 'mock' }] });
    await waitFor(() => s.hub.phase === 'finished');
    expect(most).toBe(1);
    expect(new Set(s.hub.tasks.map((t) => t.worker))).toEqual(new Set([`${a.id}:1`]));
    await s.close();
  });

  it('a task for one worker waits for that worker, even when others are free', async () => {
    watch(400);
    const s = await setup();
    const a = await s.laptop('Asha', { maxWorkers: 3, workers: [{ name: 'Ada', provider: 'mock' }, { name: 'Lin', provider: 'mock' }, { name: 'Kai', provider: 'mock' }] });
    const b = await s.laptop('Ben', { maxWorkers: 2, workers: [{ name: 'Rex', provider: 'mock' }, { name: 'Noa', provider: 'mock' }] });
    await waitFor(() => s.hub.members.size === 2);
    const task = (n: number) => ({ title: `Extra ${n}`, prompt: 'Do it.', owns: [`x${n}.js`] });
    const lin = `${a.id}:2`;
    for (const n of [1, 2, 3]) await s.hub.command(a.id, { do: 'add-task', task: task(n), worker: lin });
    await waitFor(() => s.hub.phase === 'finished', 30_000);
    expect(s.hub.tasks.map((t) => [t.state, t.worker])).toEqual([['merged', lin], ['merged', lin], ['merged', lin]]);
    await expect(s.hub.command(a.id, { do: 'add-task', task: task(9), worker: 'nobody' })).rejects.toThrow('not in the team');
    // Moving a running task to one worker of another laptop.
    await s.hub.command(a.id, { do: 'add-task', task: task(4), worker: lin });
    await waitFor(() => s.hub.tasks[3].state === 'running');
    await s.hub.command(a.id, { do: 'assign', taskId: 'extra-4', member: b.id, worker: `${b.id}:2` });
    await waitFor(() => s.hub.tasks[3].state === 'merged', 30_000);
    expect(s.hub.tasks[3].worker).toBe(`${b.id}:2`);
    // The chosen laptop goes away: the task does not wait for ever.
    await s.hub.command(a.id, { do: 'add-task', task: task(5), member: b.id });
    b.cut();
    await waitFor(() => s.hub.tasks[4].state === 'merged', 30_000);
    expect(s.hub.tasks[4].assignee).toBe(a.id);
    expect(existsSync(s.root)).toBe(true);
    await s.close();
  }, 60_000);
});
