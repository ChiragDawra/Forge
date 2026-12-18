// Claude Code, headless: `claude -p`. Never uses --bare, because --bare skips the
// subscription sign-in. The member signs in once with `claude` and /login themselves.
import { claudeMcpArgs } from '../connectors.js';
import type { Driver, RunInput, RunResult } from './types.js';
import { cap, childEnv, lastJson, runCli, version } from './spawn.js';

export const claude: Driver = {
  id: 'claude',
  bin: 'claude',
  detect: () => version('claude'),
  async run(i: RunInput): Promise<RunResult> {
    const args = ['-p', '--output-format', 'json', '--permission-mode', i.schema ? 'plan' : 'acceptEdits'];
    if (i.model) args.push('--model', i.model);
    if (i.schema) args.push('--json-schema', JSON.stringify(i.schema));
    args.push(...(await claudeMcpArgs(i.connectors ?? [], i.scratch)));
    // The prompt goes on stdin so long prompts are safe on Windows.
    const r = await runCli('claude', args, { cwd: i.cwd, env: childEnv(i.preferSubscription), stdin: i.prompt, signal: i.signal, timeoutMs: i.timeoutMs });
    const j = lastJson(r.stdout);
    if (!j) return { ok: false, text: '', error: cap(r.stderr || r.stdout || `claude exited with ${r.code}`, 600) };
    if (j.is_error) return { ok: false, text: cap(String(j.result ?? '')), error: cap(String(j.result ?? j.subtype ?? 'error'), 600) };
    return { ok: true, text: cap(String(j.result ?? '')), structured: j.structured_output };
  },
};
