// OpenAI Codex CLI, headless: `codex exec`. It reuses the member's saved sign-in
// (ChatGPT plan) by default; API-key variables are removed so the plan is used.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { codexMcpArgs } from '../connectors.js';
import type { Driver, RunInput, RunResult } from './types.js';
import { cap, childEnv, runCli, version } from './spawn.js';

export const codex: Driver = {
  id: 'codex',
  bin: 'codex',
  detect: () => version('codex'),
  async run(i: RunInput): Promise<RunResult> {
    await mkdir(i.scratch, { recursive: true });
    const out = join(i.scratch, `codex-last-${Date.now()}.txt`);
    const args = ['exec', '--sandbox', i.schema ? 'read-only' : 'workspace-write', '--json', '-o', out, ...codexMcpArgs(i.connectors ?? [])];
    if (i.model) args.push('-m', i.model);
    if (i.schema) {
      const sf = join(i.scratch, 'codex-schema.json');
      await writeFile(sf, JSON.stringify(i.schema));
      args.push('--output-schema', sf);
    }
    args.push('-'); // prompt from stdin
    const r = await runCli('codex', args, { cwd: i.cwd, env: childEnv(i.preferSubscription), stdin: i.prompt, signal: i.signal, timeoutMs: i.timeoutMs, onLine: i.onLog });
    let text = '';
    try {
      text = await readFile(out, 'utf8');
    } catch {
      /* no final message */
    }
    const failed = r.code !== 0 || /"type"\s*:\s*"turn\.failed"/.test(r.stdout);
    if (failed) return { ok: false, text: cap(text), error: cap(r.stderr || 'codex turn failed', 600) };
    let structured: unknown;
    if (i.schema) {
      try {
        structured = JSON.parse(text);
      } catch {
        /* leave undefined */
      }
    }
    return { ok: true, text: cap(text), structured };
  },
};
