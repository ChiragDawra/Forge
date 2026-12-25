// Practice agent: no AI, no tokens. Used by tests and by "practice" teams.
// It writes one file per literal path the task owns, plus a stray file outside its
// ownership to prove that the foreman undoes it.
// For planning it returns CREW_MOCK_PLAN (JSON) or a small plan.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Box } from '../mailbox.js';
import { newId, type Activity } from '../protocol.js';
import type { Driver, RunInput, RunResult } from './types.js';

const pace = () => Number(process.env.CREW_MOCK_MS ?? 0);

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (!ms || signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

export const mock: Driver = {
  id: 'mock',
  bin: 'mock',
  detect: async () => 'mock',
  choices: async () => ({ models: ['practice-fast', 'practice-careful'], efforts: { 'practice-careful': ['low', 'high'] } }),
  async run(i: RunInput): Promise<RunResult> {
    const act = async (kind: Activity['kind'], text: string, file?: string) => {
      i.onActivity?.({ kind, text, file, at: Date.now() });
      await wait(pace(), i.signal);
    };
    if (i.schema) {
      await act('think', 'Planning');
      const props = Object.keys((i.schema as { properties?: object }).properties ?? {});
      if (props.includes('answer')) return { ok: true, text: '', structured: { answer: 'Use the names in the contracts.' }, usage: { input: 50, output: 10 } };
      if (props.includes('parts')) return { ok: true, text: '', structured: { parts: JSON.parse(process.env.CREW_MOCK_PARTS ?? '[]') } };
      if (props.includes('giveUp')) return { ok: true, text: '', structured: { giveUp: false, prompt: 'Try a simpler way.' } };
      const plan = process.env.CREW_MOCK_PLAN
        ? JSON.parse(process.env.CREW_MOCK_PLAN)
        : {
            contracts: '# Contracts\n\n- `src/api.js` exports `add(a, b)`.\n- `src/ui.js` imports it.',
            hires: [],
            tasks: [
              { id: 'api', title: 'Add the API', prompt: 'Write src/api.js exporting add(a, b).', owns: ['src/api.js'], dependsOn: [] },
              { id: 'ui', title: 'Add the UI', prompt: 'Write src/ui.js that imports add.', owns: ['src/ui.js'], dependsOn: ['api'] },
            ],
          };
      return { ok: true, text: 'planned', structured: plan, usage: { input: 100, output: 50 } };
    }
    const t = i.task;
    if (!t) return { ok: false, text: '', error: 'mock needs a task' };
    await act('think', 'Reading the brief');
    await act('read', 'CREW_CONTRACTS.md', 'CREW_CONTRACTS.md');
    if (process.env.CREW_MOCK_CHAT) {
      // Practice teams talk a little, so people see where messages show up.
      const box = new Box(join(i.scratch, 'box'));
      box.send({ kind: 'msg', id: newId(), to: 'all', type: 'note', text: `I am on "${t.title}". I only touch ${t.owns.join(', ')}.` });
      if (t.role === 'backend') box.send({ kind: 'decide', text: 'Prices are whole numbers in cents.' });
      await act('message', 'crew_send');
    }
    const files = t.owns.map((g) => (/[*?]/.test(g) ? g.replace(/\*.*$/, `${t.id}.txt`) : g));
    for (const p of files) {
      await act('edit', p, p);
      if (i.signal?.aborted) return { ok: false, text: '', error: 'Stopped.' };
      await mkdir(dirname(join(i.cwd, p)), { recursive: true });
      await writeFile(join(i.cwd, p), `// ${t.title}\n// written by the practice agent for task ${t.id}\n`);
    }
    await writeFile(join(i.cwd, `STRAY-${t.id}.txt`), 'this file is outside the task and must be reverted\n');
    await act('run', 'npm test');
    if (i.signal?.aborted) return { ok: false, text: '', error: 'Stopped.' };
    await mkdir(join(i.cwd, '.crew', 'notes'), { recursive: true });
    await writeFile(join(i.cwd, '.crew', 'notes', `${t.id}.md`), `Built ${files.join(', ')}.\n`);
    return { ok: true, text: `Mock finished ${t.id}: wrote ${files.join(', ')}.`, usage: { input: 1000, output: 200 } };
  },
};
