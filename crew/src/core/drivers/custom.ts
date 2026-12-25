// Any other coding CLI, from a command line the member typed in their own settings, e.g.
//   aider --yes-always --message {prompt}
// Without {prompt} the prompt goes to standard input. No shell is involved.
import { said } from '../activity.js';
import type { Driver, RunInput, RunResult } from './types.js';
import { cap, childEnv, endReason, jsonOnly, lastJson, runCli } from './spawn.js';

/** Split a command line into words; quotes group words, nothing is expanded. */
export function splitCommand(line: string): string[] {
  return [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

export const custom: Driver = {
  id: 'custom',
  bin: 'custom',
  detect: async () => null,
  async run(i: RunInput): Promise<RunResult> {
    const [bin, ...rest] = splitCommand(i.customCommand ?? '');
    if (!bin) return { ok: false, text: '', error: 'No custom command is set on this laptop.' };
    const prompt = i.schema ? jsonOnly(i.prompt, i.schema) : i.prompt;
    const inline = rest.some((a) => a.includes('{prompt}'));
    const args = rest.map((a) => a.split('{prompt}').join(prompt).split('{model}').join(i.model ?? ''));
    let n = 0;
    const r = await runCli(bin, args, {
      cwd: i.cwd,
      env: childEnv(false),
      stdin: inline ? undefined : prompt,
      signal: i.signal,
      timeoutMs: i.timeoutMs,
      idleMs: i.idleMs,
      onLine: (l) => {
        if (l.trim() && n++ < 2000) i.onActivity?.(said(l));
      },
    });
    const text = r.stdout.trim().slice(-1500);
    if (r.code !== 0 || r.aborted) return { ok: false, text: cap(text), error: endReason(r, bin) };
    return { ok: true, text, structured: i.schema ? lastJson(r.stdout) : undefined };
  },
};
