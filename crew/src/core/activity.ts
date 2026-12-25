// Live activity of a worker, in one shape for every provider.
import type { Activity, ActivityKind } from './protocol.js';

const RULES: [RegExp, ActivityKind][] = [
  [/^(mcp__crew|crew_|crew[._-])/i, 'message'],
  [/^(bash|shell|run_|exec|command|terminal|powershell|killshell)/i, 'run'],
  [/(write|edit|patch|replace|create_file|update_file|notebook|file_change)/i, 'edit'],
  [/(web|fetch|browser|google)/i, 'search'],
  [/(grep|glob|search|find|list|ls\b)/i, 'search'],
  [/(read|view|open_file|cat)/i, 'read'],
  [/(todo|plan|think|task)/i, 'think'],
];

/** Map any CLI's tool name to what a person would call it. */
export function toolKind(tool: string): ActivityKind {
  for (const [re, kind] of RULES) if (re.test(tool)) return kind;
  return 'tool';
}

const oneLine = (s: string, n = 140) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

const FILE_KEYS = ['file_path', 'filePath', 'path', 'Path', 'TargetFile', 'AbsolutePath', 'absolute_path', 'notebook_path', 'file'];
const CMD_KEYS = ['command', 'CommandLine', 'cmd'];
const QUERY_KEYS = ['pattern', 'query', 'Query', 'url', 'prompt', 'text'];

const pick = (o: Record<string, unknown>, keys: string[]) => {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === 'string' && v) return v;
    if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) return v.join(' ');
  }
  return undefined;
};

/** Paths inside the worktree are shown relative to it. */
export function relativeTo(cwd: string, file: string): string {
  const f = file.replace(/\\/g, '/');
  const roots = [cwd.replace(/\\/g, '/'), '/private' + cwd.replace(/\\/g, '/')];
  for (const r of roots) if (f.startsWith(r + '/')) return f.slice(r.length + 1);
  return f;
}

export function toolActivity(tool: string, input: unknown, cwd: string): Activity {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const kind = toolKind(tool);
  const file = pick(o, FILE_KEYS);
  const cmd = pick(o, CMD_KEYS);
  const at = Date.now();
  if (kind === 'run' && cmd) return { kind, text: oneLine(cmd), at };
  if (file) return { kind, text: oneLine(relativeTo(cwd, file)), file: relativeTo(cwd, file).slice(0, 200), at };
  const q = pick(o, QUERY_KEYS);
  return { kind, text: oneLine(q ? (kind === 'search' ? q : `${tool.replace(/^mcp__/, '').replace(/__/g, ' ')}: ${q}`) : tool.replace(/^mcp__/, '').replace(/__/g, ' ')), at };
}

export const said = (text: string): Activity => ({ kind: 'say', text: oneLine(text, 240), at: Date.now() });
export const thinking = (text = 'Thinking'): Activity => ({ kind: 'think', text: oneLine(text), at: Date.now() });
