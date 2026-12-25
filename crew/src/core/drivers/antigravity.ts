// Google Antigravity CLI, headless: `agy -p`. The member signs in once interactively.
// Antigravity's terms allow calling the unmodified CLI as a tool from another harness,
// but not as a raw model proxy, so every call is a whole task the CLI's own agent runs.
import { said, toolActivity } from '../activity.js';
import { writeWorkspaceMcp } from '../connectors.js';
import type { Driver, RunInput, RunResult } from './types.js';
import { cap, childEnv, endReason, parseLine, runCli, version } from './spawn.js';

export function agyReader(cwd: string, onActivity?: RunInput['onActivity']) {
  let final: any;
  let reply = '';
  return {
    line(l: string) {
      const e = parseLine(l);
      if (!e) return;
      const s = e.step_update;
      if (e.event === 'step_update' && s) {
        if (s.step_type === 'tool' && s.state === 'ACTIVE') onActivity?.(toolActivity(String(s.tool_name ?? s.tool_info?.name ?? 'tool'), s.tool_info?.parameters, cwd));
        else if (s.step_type === 'agent_response') {
          if (s.text_delta) reply += s.text_delta;
          if (s.state === 'DONE') {
            if (reply.trim()) onActivity?.(said(reply));
            reply = '';
          }
        }
      } else if (e.event === 'result') final = e.result;
    },
    result(): RunResult | undefined {
      if (!final) return undefined;
      const u = final.usage ?? {};
      const usage = { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0 };
      const text = cap(String(final.response ?? ''));
      if (final.status !== 'SUCCESS') return { ok: false, text, error: cap(String(final.error ?? final.status), 600), usage };
      return { ok: true, text, structured: final.structured_output, usage };
    },
  };
}

export const antigravity: Driver = {
  id: 'antigravity',
  bin: 'agy',
  detect: () => version('agy'),
  async choices() {
    const r = await runCli('agy', ['models'], { cwd: process.cwd(), env: childEnv(false), timeoutMs: 20_000 });
    const models = r.stdout
      .split('\n')
      .map((l) => l.trim().split(/\s+/)[0])
      .filter((l) => /^[a-z0-9]+(?:[-.][a-z0-9.]+)+$/.test(l));
    // Most of its models carry the level in their name already.
    const fixed = models.filter((m) => /-(low|medium|high|xhigh|max)$/.test(m));
    return { models, efforts: { '*': ['none', 'low', 'medium', 'high', 'xhigh', 'max'], ...Object.fromEntries(fixed.map((m) => [m, []])) } };
  },
  async run(i: RunInput): Promise<RunResult> {
    const restore = await writeWorkspaceMcp('antigravity', i.connectors ?? [], i.cwd);
    try {
      const args = ['-p', i.prompt, '--output-format', 'stream-json'];
      if (i.commands === 'all' && !i.schema) args.push('--dangerously-skip-permissions');
      else args.push('--mode', i.schema ? 'plan' : 'accept-edits');
      if (i.model) args.push('--model', i.model);
      if (i.effort) args.push('--effort', i.effort);
      if (i.schema) args.push('--json-schema', JSON.stringify(i.schema));
      if (i.timeoutMs) args.push('--print-timeout', `${Math.max(1, Math.ceil(i.timeoutMs / 60000))}m`);
      const reader = agyReader(i.cwd, i.onActivity);
      const r = await runCli('agy', args, { cwd: i.cwd, env: childEnv(i.preferSubscription), signal: i.signal, timeoutMs: i.timeoutMs, idleMs: i.idleMs, onLine: reader.line });
      return reader.result() ?? { ok: false, text: '', error: endReason(r, 'agy') };
    } finally {
      await restore();
    }
  },
};
