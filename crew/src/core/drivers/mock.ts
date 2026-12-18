// Mock driver for tests and demos. It writes one file per literal path the task owns,
// plus a stray file outside its ownership to prove the agent reverts it.
// For planning it returns CREW_MOCK_PLAN (JSON) or a two-task plan.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Driver, RunInput, RunResult } from './types.js';

export const mock: Driver = {
  id: 'mock',
  bin: 'mock',
  detect: async () => 'mock',
  async run(i: RunInput): Promise<RunResult> {
    if (i.schema) {
      const plan = process.env.CREW_MOCK_PLAN
        ? JSON.parse(process.env.CREW_MOCK_PLAN)
        : {
            contracts: '# Contracts\n\n- `src/api.js` exports `add(a, b)`.\n- `src/ui.js` imports it.',
            tasks: [
              { id: 'api', title: 'Add the API', prompt: 'Write src/api.js exporting add(a, b).', owns: ['src/api.js'], dependsOn: [] },
              { id: 'ui', title: 'Add the UI', prompt: 'Write src/ui.js that imports add.', owns: ['src/ui.js'], dependsOn: ['api'] },
            ],
          };
      return { ok: true, text: 'planned', structured: plan };
    }
    const t = i.task;
    if (!t) return { ok: false, text: '', error: 'mock needs a task' };
    for (const p of t.owns.filter((g) => !/[*?]/.test(g))) {
      await mkdir(dirname(join(i.cwd, p)), { recursive: true });
      await writeFile(join(i.cwd, p), `// ${t.title}\n// written by the mock driver for task ${t.id}\n`);
    }
    await writeFile(join(i.cwd, `STRAY-${t.id}.txt`), 'this file is outside the task and must be reverted\n');
    return { ok: true, text: `Mock finished ${t.id}: wrote ${t.owns.join(', ')}.` };
  },
};
