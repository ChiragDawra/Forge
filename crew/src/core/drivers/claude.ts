// Claude Code, headless: `claude -p`. Never uses --bare, because --bare skips the
// subscription sign-in. The member signs in once with `claude` and /login themselves.
import { said, thinking, toolActivity } from '../activity.js';
import { claudeMcpArgs } from '../connectors.js';
import { DEV_COMMANDS, type Driver, type RunInput, type RunResult } from './types.js';
import { cap, childEnv, endReason, parseLine, runCli, version } from './spawn.js';

/** Tools a run may use without asking. Headless runs cannot ask, so anything else is refused. */
export function claudeAllowed(i: Pick<RunInput, 'schema' | 'commands' | 'connectors'>): string[] {
  const mcp = (i.connectors ?? []).filter((c) => !c.skip?.includes('claude')).map((c) => `mcp__${c.name}`);
  if (i.schema) return ['Read', 'Grep', 'Glob', ...mcp];
  const base = ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'NotebookEdit', 'TodoWrite', 'WebFetch', 'WebSearch', ...mcp];
  if (i.commands === 'none') return base;
  if (i.commands === 'all') return [...base, 'Bash'];
  return [...base, ...DEV_COMMANDS.map((c) => `Bash(${c}:*)`)];
}

export function claudeArgs(i: RunInput, mcpArgs: string[]): string[] {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence'];
  if (i.schema) args.push('--permission-mode', 'dontAsk', '--tools', 'Read,Grep,Glob', '--json-schema', JSON.stringify(i.schema));
  else args.push('--permission-mode', 'acceptEdits');
  // No settings from the repository either: its hooks and helpers would run commands on this laptop, whatever its person allowed.
  if (!i.ownSetup) args.push('--setting-sources', '', '--strict-mcp-config');
  if (i.model) args.push('--model', i.model);
  if (i.effort) args.push('--effort', i.effort);
  args.push(...mcpArgs, '--allowedTools', claudeAllowed(i).join(','));
  return args;
}

/** Reads the stream one event at a time. Exported for tests with recorded output. */
export function claudeReader(cwd: string, onActivity?: RunInput['onActivity']) {
  let final: any;
  let limitUntil: number | undefined;
  let refused = false;
  return {
    line(l: string) {
      const e = parseLine(l);
      if (!e) return;
      if (e.type === 'assistant')
        for (const c of e.message?.content ?? []) {
          if (c.type === 'tool_use') onActivity?.(toolActivity(String(c.name), c.input, cwd));
          else if (c.type === 'text' && c.text) onActivity?.(said(c.text));
          else if (c.type === 'thinking') onActivity?.(thinking());
        }
      else if (e.type === 'rate_limit_event') {
        const info = e.rate_limit_info ?? {};
        if (info.status === 'rejected') {
          refused = true;
          if (info.resetsAt) limitUntil = Number(info.resetsAt) * 1000;
        }
      } else if (e.type === 'result' || (e.duration_api_ms !== undefined && e.usage)) final = e;
    },
    result(): RunResult | undefined {
      if (!final) return undefined;
      const u = final.usage ?? {};
      const usage = { input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens ?? 0 };
      const text = cap(String(final.result ?? ''));
      if (final.is_error || (final.subtype && final.subtype !== 'success')) return { ok: false, text, error: cap(String(final.result ?? final.subtype ?? 'error'), 600), usage, limited: refused, limitUntil };
      return { ok: true, text, structured: final.structured_output, usage };
    },
  };
}

export const claude: Driver = {
  id: 'claude',
  bin: 'claude',
  detect: () => version('claude'),
  choices: async () => ({ models: ['opus', 'sonnet', 'haiku', 'fable'], efforts: { '*': ['low', 'medium', 'high', 'xhigh', 'max'] } }),
  async run(i: RunInput): Promise<RunResult> {
    const reader = claudeReader(i.cwd, i.onActivity);
    const args = claudeArgs(i, await claudeMcpArgs(i.connectors ?? [], i.scratch));
    // The prompt goes on stdin so long prompts are safe on Windows.
    const r = await runCli('claude', args, { cwd: i.cwd, env: childEnv(i.preferSubscription), stdin: i.prompt, signal: i.signal, timeoutMs: i.timeoutMs, idleMs: i.idleMs, onLine: reader.line });
    return reader.result() ?? { ok: false, text: '', error: endReason(r, 'claude') };
  },
};
