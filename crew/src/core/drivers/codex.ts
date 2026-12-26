// OpenAI Codex CLI, headless: `codex exec`. It reuses the member's saved sign-in
// (ChatGPT plan) by default; API-key variables are removed so the plan is used.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { said, thinking, toolActivity } from '../activity.js';
import { codexMcpArgs } from '../connectors.js';
import { sortEfforts } from '../providers.js';
import type { Choices, Driver, RunInput, RunResult } from './types.js';
import { cap, childEnv, endReason, lastJson, parseLine, runCli, version } from './spawn.js';

/** Folders of the Codex that comes inside its VS Code extension, for people who never installed the CLI. Newest first. */
export async function codexInVsCode(home: string): Promise<string[]> {
  const root = join(home, '.vscode/extensions');
  const list = async (dir: string) => readdir(dir).catch(() => [] as string[]);
  const versions = (await list(root)).filter((d) => d.startsWith('openai.chatgpt-')).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  // One folder per system, such as linux-x86_64.
  return (await Promise.all(versions.map(async (v) => (await list(join(root, v, 'bin'))).map((d) => join(root, v, 'bin', d))))).flat();
}

export function codexReader(cwd: string, onActivity?: RunInput['onActivity']) {
  const usage = { input: 0, output: 0 };
  let failed: string | undefined;
  let last = '';
  return {
    line(l: string) {
      const e = parseLine(l);
      if (!e) return;
      const item = e.item;
      if (e.type === 'item.started' || e.type === 'item.completed') {
        const done = e.type === 'item.completed';
        if (item?.type === 'command_execution' && !done) onActivity?.(toolActivity('shell', { command: item.command }, cwd));
        else if (item?.type === 'file_change' && done) for (const c of item.changes ?? []) onActivity?.(toolActivity('edit', { path: c.path }, cwd));
        else if (item?.type === 'mcp_tool_call' && !done) onActivity?.(toolActivity(`${item.server ?? 'mcp'}_${item.tool ?? ''}`, item.arguments, cwd));
        else if (item?.type === 'web_search' && !done) onActivity?.(toolActivity('web_search', { query: item.query }, cwd));
        else if (item?.type === 'reasoning' && done) onActivity?.(thinking(item.text || undefined));
        else if (item?.type === 'agent_message' && done && item.text) {
          last = item.text;
          onActivity?.(said(item.text));
        }
      } else if (e.type === 'turn.completed') {
        usage.input += Math.max(0, (e.usage?.input_tokens ?? 0) - (e.usage?.cached_input_tokens ?? 0));
        usage.output += e.usage?.output_tokens ?? 0;
      } else if (e.type === 'turn.failed') failed = e.error?.message ?? 'Codex could not finish.';
      else if (e.type === 'error') failed = e.message ?? 'Codex reported an error.';
    },
    state: () => ({ usage, failed, last }),
  };
}

/** `codex debug models`: the list this sign-in may use, best first, with the levels of each. */
export function codexChoices(out: string): Choices {
  const list = (JSON.parse(out) as { models?: { slug?: string; visibility?: string; priority?: number; supported_reasoning_levels?: { effort?: string }[] }[] }).models ?? [];
  const shown = list.filter((m) => m.slug && m.visibility !== 'hide').sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
  const levels = shown.map((m) => [m.slug!, sortEfforts((m.supported_reasoning_levels ?? []).map((l) => l.effort ?? '').filter(Boolean))] as const).filter(([, l]) => l.length);
  // Nobody knows which model a person's own default is, so only levels that every model has.
  const common = levels.length ? levels[0][1].filter((e) => levels.every(([, l]) => l.includes(e))) : [];
  return { models: shown.map((m) => m.slug!), efforts: { ...Object.fromEntries(levels), ...(common.length ? { '': common } : {}) } };
}

export function codexArgs(i: RunInput, out: string, schemaFile?: string): string[] {
  // Codex has its own sandbox: workspace-write lets it run commands that touch only the work tree.
  const sandbox = i.schema ? 'read-only' : i.commands === 'all' ? 'danger-full-access' : 'workspace-write';
  // Answers and small plans run in an empty folder, which Codex refuses unless told that this is fine.
  const args = ['exec', '--sandbox', sandbox, '--json', '--ephemeral', '--skip-git-repo-check', '-o', out];
  // The person's own config brings hooks, plugins and connectors that cost tokens on every run.
  if (!i.ownSetup) args.push('--ignore-user-config');
  args.push(...codexMcpArgs(i.connectors ?? []));
  if (i.model) args.push('-m', i.model);
  if (i.effort) args.push('--effort', i.effort);
  if (schemaFile) args.push('--output-schema', schemaFile);
  return [...args, '-']; // prompt from stdin
}

export const codex: Driver = {
  id: 'codex',
  bin: 'codex',
  detect: () => version('codex'),
  async choices() {
    const r = await runCli('codex', ['debug', 'models'], { cwd: process.cwd(), env: childEnv(false), timeoutMs: 15_000 });
    return codexChoices(r.stdout);
  },
  async run(i: RunInput): Promise<RunResult> {
    await mkdir(i.scratch, { recursive: true });
    const out = join(i.scratch, `codex-last-${Date.now()}.txt`);
    const schemaFile = i.schema && join(i.scratch, 'codex-schema.json');
    if (schemaFile) await writeFile(schemaFile, JSON.stringify(i.schema));
    const args = codexArgs(i, out, schemaFile);
    const reader = codexReader(i.cwd, i.onActivity);
    const r = await runCli('codex', args, { cwd: i.cwd, env: childEnv(i.preferSubscription), stdin: i.prompt, signal: i.signal, timeoutMs: i.timeoutMs, idleMs: i.idleMs, onLine: reader.line });
    const s = reader.state();
    let text = s.last;
    try {
      text = (await readFile(out, 'utf8')) || text;
    } catch {
      /* no final message */
    }
    if (r.code !== 0 || r.aborted || (s.failed && !text)) return { ok: false, text: cap(text), error: cap(s.failed ?? endReason(r, 'codex'), 600), usage: s.usage };
    return { ok: true, text: cap(text), structured: i.schema ? lastJson(text) : undefined, usage: s.usage };
  },
};
