// Gemini CLI, headless: prompt on stdin, `-o stream-json`. Written from its documentation;
// not tried against a real install yet, so it is marked "experimental" in the app.
import { said, toolActivity } from '../activity.js';
import { writeWorkspaceMcp } from '../connectors.js';
import type { Driver, RunInput, RunResult } from './types.js';
import { cap, childEnv, endReason, jsonOnly, lastJson, parseLine, runCli, version } from './spawn.js';

export function geminiReader(cwd: string, onActivity?: RunInput['onActivity']) {
  let final: any;
  let error = '';
  let text = '';
  let pending = '';
  const flush = () => {
    if (pending.trim()) onActivity?.(said(pending));
    pending = '';
  };
  return {
    line(l: string) {
      const e = parseLine(l);
      if (!e) return;
      if (e.type === 'tool_use') {
        flush();
        text = '';
        onActivity?.(toolActivity(String(e.tool_name ?? 'tool'), e.parameters, cwd));
      } else if (e.type === 'message' && e.role === 'assistant') {
        const t = String(e.content ?? '');
        text = e.delta ? text + t : t;
        pending = e.delta ? pending + t : t;
      } else if (e.type === 'error') error = String(e.message ?? e.error ?? 'Gemini CLI reported an error.');
      else if (e.type === 'result') {
        flush();
        final = e;
      }
    },
    state: () => ({ final, error, text }),
  };
}

export const gemini: Driver = {
  id: 'gemini',
  bin: 'gemini',
  detect: () => version('gemini'),
  async run(i: RunInput): Promise<RunResult> {
    const restore = await writeWorkspaceMcp('gemini', i.connectors ?? [], i.cwd);
    try {
      const mode = i.schema ? 'plan' : i.commands === 'all' ? 'yolo' : 'auto_edit';
      const args = ['-p', 'Follow the instructions above.', '-o', 'stream-json', '--approval-mode', mode];
      if (i.model) args.push('-m', i.model);
      const reader = geminiReader(i.cwd, i.onActivity);
      // Its free sign-in needs no key, but some people only have a free AI Studio key, so the key is kept.
      const r = await runCli('gemini', args, { cwd: i.cwd, env: childEnv(false), stdin: i.schema ? jsonOnly(i.prompt, i.schema) : i.prompt, signal: i.signal, timeoutMs: i.timeoutMs, idleMs: i.idleMs, onLine: reader.line });
      const s = reader.state();
      const usage = { input: s.final?.stats?.input_tokens ?? 0, output: s.final?.stats?.output_tokens ?? 0 };
      if (!s.final || s.final.status !== 'success' || r.code !== 0) return { ok: false, text: cap(s.text), error: cap(String(s.final?.error?.message ?? (s.error || endReason(r, 'gemini'))), 600), usage };
      return { ok: true, text: cap(s.text), structured: i.schema ? lastJson(s.text) : undefined, usage };
    } finally {
      await restore();
    }
  },
};
