// Google Antigravity CLI, headless: `agy -p`. The member signs in once interactively.
// Antigravity's terms allow calling the unmodified CLI as a tool from another harness,
// but not as a raw model proxy, so every call is a whole task the CLI's own agent runs.
import { git } from '../git.js';
import { writeAntigravityMcp } from '../connectors.js';
import { isAbsolute, join } from 'node:path';
import type { Driver, RunInput, RunResult } from './types.js';
import { cap, childEnv, lastJson, runCli, version } from './spawn.js';

export const antigravity: Driver = {
  id: 'antigravity',
  bin: 'agy',
  detect: () => version('agy'),
  async run(i: RunInput): Promise<RunResult> {
    if (i.connectors?.length) {
      const common = (await git(i.cwd, ['rev-parse', '--git-common-dir'], true)).trim();
      const exclude = common ? join(isAbsolute(common) ? common : join(i.cwd, common), 'info', 'exclude') : undefined;
      await writeAntigravityMcp(i.connectors, i.cwd, exclude);
    }
    const args = ['-p', i.prompt, '--output-format', 'json', '--mode', i.schema ? 'plan' : 'accept-edits'];
    if (i.model) args.push('--model', i.model);
    if (i.schema) args.push('--json-schema', JSON.stringify(i.schema));
    if (i.timeoutMs) args.push('--print-timeout', `${Math.ceil(i.timeoutMs / 60000)}m`);
    const r = await runCli('agy', args, { cwd: i.cwd, env: childEnv(i.preferSubscription), signal: i.signal, timeoutMs: i.timeoutMs });
    const j = lastJson(r.stdout);
    if (!j) return { ok: false, text: '', error: cap(r.stderr || `agy exited with ${r.code}`, 600) };
    if (j.status !== 'SUCCESS') return { ok: false, text: cap(String(j.response ?? '')), error: cap(String(j.error ?? j.status), 600) };
    return { ok: true, text: cap(String(j.response ?? '')), structured: j.structured_output };
  },
};
