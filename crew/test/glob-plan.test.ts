import { describe, expect, it } from 'vitest';
import { globsOverlap, matchesAny } from '../src/core/glob.js';
import { MAX_TASKS, newTask, normalizePlan, planPrompt, taskRange, toTasks, validateParts, validatePlan, workerPrompt, type Plan } from '../src/core/plan.js';
import { crowdPlan, DEMO_SIZES } from '../src/desktop/renderer/demo.js';
import { memberInfo } from './helpers.js';

describe('glob', () => {
  it('matches paths', () => {
    expect(matchesAny('src/api/index.ts', ['src/api/**'])).toBe(true);
    expect(matchesAny('src/ui.ts', ['src/api/**'])).toBe(false);
    expect(matchesAny('a/b/c.test.ts', ['**/*.test.ts'])).toBe(true);
    expect(matchesAny('c.test.ts', ['**/*.test.ts'])).toBe(true);
    expect(matchesAny('src/x.ts', ['src/'])).toBe(true);
  });
  it('detects overlaps conservatively', () => {
    expect(globsOverlap('src/api/**', 'src/ui/**')).toBe(false);
    expect(globsOverlap('src/**', 'src/ui/a.ts')).toBe(true);
    expect(globsOverlap('package.json', 'package.json')).toBe(true);
    expect(globsOverlap('**', 'anything.md')).toBe(true);
  });
});

const base: Plan = {
  contracts: 'c',
  tasks: [
    { id: 'api', title: 'a', prompt: 'p', owns: ['src/api/**'], dependsOn: [] },
    { id: 'ui', title: 'u', prompt: 'p', owns: ['src/ui/**'], dependsOn: ['api'] },
  ],
};

describe('large teams', () => {
  it('asks for as many tasks as the team can work on', () => {
    expect(taskRange(2)).toEqual([2, 8]);
    expect(taskRange(15)).toEqual([6, 24]);
    expect(taskRange(225)).toEqual([15, 60]);
    expect(planPrompt({ goal: 'g', repoMap: '', roster: '', workers: 15 })).toContain('6 to 24 tasks');
  });

  it('accepts plans for large teams, and stops far too long ones', () => {
    const many = (n: number): Plan => ({ contracts: 'c', tasks: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: 't', prompt: 'p', owns: [`src/${i}.ts`], dependsOn: [] })) });
    expect(validatePlan(many(MAX_TASKS))).toEqual([]);
    expect(validatePlan(many(MAX_TASKS + 1)).join()).toMatch(/The most is 120/);
    for (const size of DEMO_SIZES.filter((x) => x.workers)) expect(validatePlan(crowdPlan(size)), size.text).toEqual([]);
  });
});

describe('plan validation', () => {
  it('accepts a clean plan', () => expect(validatePlan(base)).toEqual([]));

  it('rejects shared files, unknown dependencies, loops and escapes', () => {
    const p = validatePlan({
      contracts: 'c',
      tasks: [
        { id: 'a', title: 'a', prompt: 'p', owns: ['src/**'], dependsOn: ['b'] },
        { id: 'b', title: 'b', prompt: 'p', owns: ['src/x.ts', '../etc', 'C:/x', '.git/hooks'], dependsOn: ['a', 'zzz'] },
      ],
    }).join('\n');
    expect(p).toMatch(/both own/);
    expect(p).toMatch(/unknown task zzz/);
    expect(p).toMatch(/loop/);
    expect(p).toMatch(/outside the repo: \.\.\/etc/);
    expect(p).toMatch(/outside the repo: C:\/x/);
    expect(p).toMatch(/outside the repo: \.git\/hooks/);
  });

  it('lets a later task own the same files, because it never runs at the same time', () => {
    const final = { id: 'check', title: 'c', prompt: 'p', owns: ['**'], dependsOn: ['ui'] };
    expect(validatePlan({ ...base, tasks: [...base.tasks, final] })).toEqual([]);
    expect(validatePlan({ ...base, tasks: [...base.tasks, { ...final, dependsOn: ['api'] }] }).join()).toMatch(/ui and check both own/);
  });

  it('forgives the usual slips of small models', () => {
    const p = normalizePlan({
      contracts: { port: 4000 },
      tasks: [
        { id: 'Set Up!', title: 'Set up', prompt: 'p', owns: './package.json', depends_on: null },
        { title: 'The UI', description: 'draw it', owns: ['src\\ui\\a.js'], dependsOn: ['Set Up!'], assignee: '', provider: '' },
      ],
    });
    expect(p.tasks).toMatchObject([
      { id: 'set-up', owns: ['package.json'], dependsOn: [] },
      { id: 'the-ui', prompt: 'draw it', owns: ['src/ui/a.js'], dependsOn: ['set-up'], assignee: undefined },
    ]);
    expect(p.contracts).toContain('4000');
    expect(validatePlan(p)).toEqual([]);
    expect(validatePlan(normalizePlan('nonsense'))).toEqual(['The plan has no tasks.']);
  });

  it('keeps wishes for laptop, provider and model, and leaves the rest to the scheduler', () => {
    const roster = [memberInfo('m1', 'Asha', [{ id: 'claude', version: '1' }, { id: 'codex', version: '1' }]), memberInfo('m2', 'Ben', [{ id: 'antigravity', version: '1' }])];
    const tasks = toTasks({ ...base, tasks: [{ ...base.tasks[0], assignee: 'asha', provider: 'codex', model: 'x' }, { ...base.tasks[1], provider: 'nonsense' }] }, roster);
    expect(tasks[0]).toMatchObject({ wants: { member: 'm1', provider: 'codex', model: 'x' }, state: 'waiting', branch: 'crew/api', lease: 0 });
    expect(tasks[0].assignee).toBeUndefined();
    expect(tasks[1].wants).toBeUndefined();
  });

  it('keeps the parts of a divided task inside its files', () => {
    const t = { owns: ['src/**', 'index.html'] };
    const part = (id: string, owns: string[], dependsOn: string[] = []) => ({ id, title: id, prompt: 'p', owns, dependsOn });
    expect(validateParts([part('a', ['src/a/**']), part('b', ['src/b.js', 'index.html'])], t)).toEqual([]);
    expect(validateParts([part('a', ['src/a/**']), part('b', ['lib/b.js'])], t).join()).toMatch(/outside the task/);
    expect(validateParts([part('a', ['src/a/**'])], t).join()).toMatch(/at least two/);
  });
});

describe('worker prompt', () => {
  it('starts with the shared brief and names only tools the worker really has', () => {
    const t = newTask({ id: 'ui', title: 'UI', prompt: 'Draw it.', owns: ['ui.js'], from: 'crew/ui', error: 'x', attempts: 1 });
    const full = workerPrompt(t, { name: 'Ada', brief: '# Team brief', tools: true, skills: [{ name: 'pixel', description: 'Pixel art' }], inbox: ['Lin: use port 4000'] });
    expect(full.startsWith('# Team brief')).toBe(true);
    expect(full).toMatch(/crew_ask/);
    expect(full).toMatch(/pixel: Pixel art/);
    expect(full).toMatch(/Lin: use port 4000/);
    expect(full).toMatch(/already in these files/);
    expect(workerPrompt(t, { name: 'Ada', brief: '', tools: false })).not.toMatch(/crew_/);
  });
});
