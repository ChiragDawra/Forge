import { describe, expect, it } from 'vitest';
import { globsOverlap, matchesAny } from '../src/core/glob.js';
import { toTasks, validatePlan, type Plan } from '../src/core/plan.js';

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

describe('plan validation', () => {
  it('accepts a clean plan', () => expect(validatePlan(base)).toEqual([]));
  it('rejects shared files, unknown deps, loops and escapes', () => {
    const bad: Plan = {
      contracts: 'c',
      tasks: [
        { id: 'a', title: 'a', prompt: 'p', owns: ['src/**'], dependsOn: ['b'] },
        { id: 'b', title: 'b', prompt: 'p', owns: ['src/x.ts', '../etc'], dependsOn: ['a', 'zzz'] },
      ],
    };
    const p = validatePlan(bad).join('\n');
    expect(p).toMatch(/both own/);
    expect(p).toMatch(/unknown task zzz/);
    expect(p).toMatch(/loop/);
    expect(p).toMatch(/outside the repo/);
  });
  it('spreads tasks across members and keeps a valid suggested provider', () => {
    const roster = [
      { id: 'm1', name: 'Asha', providers: [{ id: 'claude' as const, version: '1' }, { id: 'codex' as const, version: '1' }], connectors: [], busy: false },
      { id: 'm2', name: 'Ben', providers: [{ id: 'antigravity' as const, version: '1' }], connectors: [], busy: false },
    ];
    const tasks = toTasks({ ...base, tasks: [{ ...base.tasks[0], assignee: 'asha', provider: 'codex' }, base.tasks[1]] }, roster);
    expect(tasks[0]).toMatchObject({ assignee: 'm1', provider: 'codex', state: 'waiting', branch: 'crew/api' });
    expect(tasks[1]).toMatchObject({ assignee: 'm2', provider: 'antigravity' });
  });
});
