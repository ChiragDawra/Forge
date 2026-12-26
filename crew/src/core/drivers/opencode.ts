// OpenCode: free hosted models, a local Ollama model, or any provider the member set up.
import { said, toolActivity } from '../activity.js';
import { opencodeMcp } from '../connectors.js';
import { sortEfforts } from '../providers.js';
import { DEV_COMMANDS, type Choices, type Driver, type RunInput, type RunResult } from './types.js';
import { cap, childEnv, endReason, jsonOnly, lastJson, parseLine, runCli, version } from './spawn.js';

export function opencodeReader(cwd: string, onActivity?: RunInput['onActivity']) {
  const usage = { input: 0, output: 0 };
  let error = '';
  let last = '';
  return {
    line(l: string) {
      const e = parseLine(l);
      if (!e) return;
      const p = e.part ?? {};
      if (e.type === 'tool_use') onActivity?.(toolActivity(String(p.tool ?? 'tool'), p.state?.input, cwd));
      else if (e.type === 'text' && p.text) {
        last = p.text;
        onActivity?.(said(p.text));
      } else if (e.type === 'step_finish') {
        usage.input += p.tokens?.input ?? 0;
        usage.output += (p.tokens?.output ?? 0) + (p.tokens?.reasoning ?? 0);
      } else if (e.type === 'error') error = String(e.error?.data?.message ?? e.error?.message ?? e.error?.name ?? 'OpenCode reported an error.');
    },
    state: () => ({ usage, error, last }),
  };
}

/** Inline config for one run: what it may do, and which connectors it gets. */
export function opencodeConfig(i: Pick<RunInput, 'schema' | 'commands' | 'connectors'>): object {
  const bash: string | Record<string, string> =
    i.schema || i.commands === 'none' ? 'deny' : i.commands === 'all' ? 'allow' : { '*': 'deny', ...Object.fromEntries(DEV_COMMANDS.flatMap((c) => [[c, 'allow'], [`${c} *`, 'allow']])) };
  return {
    share: 'disabled',
    autoupdate: false,
    permission: { edit: i.schema ? 'deny' : 'allow', bash, webfetch: 'allow', external_directory: 'deny' },
    mcp: opencodeMcp(i.connectors ?? []),
  };
}

/** `opencode models --verbose`: a line with the model's name, then its details as JSON. */
export function opencodeChoices(out: string): Choices {
  const all: string[] = [];
  const efforts: Record<string, string[]> = {};
  const lines = out.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const name = lines[i].trim();
    if (!/^[\w.-]+\/\S+$/.test(name)) continue;
    all.push(name);
    if (lines[i + 1] !== '{') continue;
    const end = lines.indexOf('}', i);
    if (end < 0) break;
    try {
      const v = Object.keys((JSON.parse(lines.slice(i + 1, end + 1).join('\n')) as { variants?: object }).variants ?? {});
      if (v.length) efforts[name] = sortEfforts(v);
    } catch {
      /* no details for this one */
    }
    i = end;
  }
  const models = [...all.filter(isFreeModel), ...all.filter((m) => !isFreeModel(m))].slice(0, 80);
  return { models, efforts: Object.fromEntries(Object.entries(efforts).filter(([m]) => models.includes(m))) };
}

export const opencode: Driver = {
  id: 'opencode',
  bin: 'opencode',
  detect: () => version('opencode'),
  async choices() {
    const r = await runCli('opencode', ['models', '--verbose'], { cwd: process.cwd(), env: childEnv(false), timeoutMs: 20_000 });
    return opencodeChoices(r.stdout);
  },
  async run(i: RunInput): Promise<RunResult> {
    const args = ['run', '--format', 'json', '--dir', i.cwd, '--auto'];
    if (!i.ownSetup) args.push('--pure');
    if (i.model) args.push('-m', i.model);
    if (i.effort) args.push('--variant', i.effort);
    const reader = opencodeReader(i.cwd, i.onActivity);
    // Its keys are kept: a free OpenRouter key is how some people use it.
    // A config in the repository could start commands on this laptop, so it is left out.
    const env = childEnv(false, { OPENCODE_CONFIG_CONTENT: JSON.stringify(opencodeConfig(i)), ...(i.ownSetup ? {} : { OPENCODE_DISABLE_PROJECT_CONFIG: '1' }) });
    // The message comes from stdin, so long prompts are safe on Windows.
    const r = await runCli('opencode', args, { cwd: i.cwd, env, stdin: i.schema ? jsonOnly(i.prompt, i.schema) : i.prompt, signal: i.signal, timeoutMs: i.timeoutMs, idleMs: i.idleMs, onLine: reader.line });
    const s = reader.state();
    if (r.code !== 0 || r.aborted || (s.error && !s.last)) return { ok: false, text: cap(s.last), error: cap(s.error || endReason(r, 'opencode'), 600), usage: s.usage };
    return { ok: true, text: cap(s.last), structured: i.schema ? lastJson(s.last) : undefined, usage: s.usage };
  },
};

/** Models that cost nothing: local ones, and hosted ones marked free. */
export const isFreeModel = (m: string) => /^ollama\//.test(m) || /[-:]free$/.test(m) || m === 'opencode/big-pickle';
