// OpenCode, for free models: a local Ollama model or a free OpenRouter model.
// Experimental: connectors are not passed to OpenCode yet.
import type { Driver, RunInput, RunResult } from './types.js';
import { cap, childEnv, runCli, version } from './spawn.js';

export const opencode: Driver = {
  id: 'opencode',
  bin: 'opencode',
  detect: () => version('opencode'),
  async run(i: RunInput): Promise<RunResult> {
    let prompt = i.prompt;
    if (i.schema) prompt += `\n\nReply with only one JSON object that matches this JSON schema, and nothing else:\n${JSON.stringify(i.schema)}`;
    const args = ['run', '--format', 'json', '--dir', i.cwd];
    if (!i.schema) args.push('--auto');
    if (i.model) args.push('-m', i.model);
    args.push(prompt);
    // OpenCode reads OPENROUTER_API_KEY for free OpenRouter models, so keep env as is.
    const r = await runCli('opencode', args, { cwd: i.cwd, env: childEnv(false), signal: i.signal, timeoutMs: i.timeoutMs });
    if (r.code !== 0) return { ok: false, text: '', error: cap(r.stderr || `opencode exited with ${r.code}`, 600) };
    // JSON events, one per line: keep the text parts.
    const texts: string[] = [];
    for (const line of r.stdout.split('\n')) {
      try {
        const e = JSON.parse(line);
        const t = e?.part?.text ?? e?.text;
        if (typeof t === 'string') texts.push(t);
      } catch {
        /* not json */
      }
    }
    const text = texts.join('\n') || r.stdout;
    let structured: unknown;
    if (i.schema) {
      const m = text.match(/\{[\s\S]*\}/);
      try {
        structured = m ? JSON.parse(m[0]) : undefined;
      } catch {
        /* leave undefined */
      }
    }
    return { ok: true, text: cap(text), structured };
  },
};
