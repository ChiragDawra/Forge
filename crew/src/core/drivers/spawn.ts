// Runs a CLI with cross-spawn (handles Windows .cmd shims), collects output, stops it
// together with everything it started, and keeps API-key variables out of the child so
// it uses the member's own sign-in.
import spawn from 'cross-spawn';
import type { ChildProcess } from 'node:child_process';

export const API_KEY_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'];
/** Set by a surrounding agent session or by Electron; a worker must not inherit them. */
const SESSION_VARS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'CLAUDE_CODE_SESSION_ID', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'NODE_OPTIONS'];

const MAX_OUTPUT = 8 * 1024 * 1024;
const isWin = process.platform === 'win32';

export interface SpawnResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** Stopped because nothing was printed for too long. */
  silent: boolean;
  aborted: boolean;
}

export function childEnv(preferSubscription = true, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const k of SESSION_VARS) if (!(k in extra)) delete env[k];
  if (preferSubscription) for (const k of API_KEY_VARS) delete env[k];
  return env;
}

const live = new Set<ChildProcess>();

/** Stop a child and its children: agents start dev servers, shells and MCP servers. */
export function killTree(child: ChildProcess, force = false): void {
  if (!child.pid || child.exitCode !== null) return;
  if (isWin) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).on('error', () => child.kill());
    return;
  }
  const sig = force ? 'SIGKILL' : 'SIGTERM';
  try {
    process.kill(-child.pid, sig);
  } catch {
    try {
      child.kill(sig);
    } catch {
      /* already gone */
    }
  }
}

/** Used when the app quits. */
export function killAll(): void {
  for (const c of live) killTree(c, true);
}

export interface RunCliOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdin?: string;
  onLine?: (l: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleMs?: number;
}

export function runCli(bin: string, args: string[], opts: RunCliOptions): Promise<SpawnResult> {
  return new Promise((resolve) => {
    if (opts.signal?.aborted) return resolve({ code: null, stdout: '', stderr: '', timedOut: false, silent: false, aborted: true });
    // A process group of its own on macOS and Linux, so the whole tree can be stopped.
    const child = spawn(bin, args, { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], detached: !isWin, windowsHide: true });
    live.add(child);
    let stdout = '';
    let stderr = '';
    let buf = '';
    let timedOut = false;
    let silent = false;
    let aborted = false;
    let finished = false;
    let killer: NodeJS.Timeout | undefined;

    const stop = () => {
      killTree(child);
      killer ??= setTimeout(() => killTree(child, true), 4000);
    };
    const wall = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          stop();
        }, opts.timeoutMs)
      : undefined;
    let idle: NodeJS.Timeout | undefined;
    const touch = () => {
      if (!opts.idleMs || finished) return;
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => {
        silent = true;
        stop();
      }, opts.idleMs);
    };
    touch();
    const abort = () => {
      aborted = true;
      stop();
    };
    opts.signal?.addEventListener('abort', abort, { once: true });

    const finish = (code: number | null) => {
      if (finished) return;
      finished = true;
      live.delete(child);
      for (const t of [wall, idle, killer]) if (t) clearTimeout(t);
      opts.signal?.removeEventListener('abort', abort);
      if (buf && opts.onLine) opts.onLine(buf);
      // Leave nothing behind, such as a dev server the agent forgot.
      if (!isWin && child.pid)
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          /* nothing left */
        }
      resolve({ code, stdout, stderr, timedOut, silent, aborted });
    };

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (s: string) => {
      touch();
      stdout = (stdout + s).slice(-MAX_OUTPUT);
      if (!opts.onLine) return;
      buf += s;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        opts.onLine(line);
      }
    });
    child.stderr?.on('data', (s: string) => {
      touch();
      stderr = (stderr + s).slice(-MAX_OUTPUT);
    });
    child.on('error', (e) => {
      stderr += String(e);
      if (child.pid === undefined) finish(null);
    });
    // 'close' waits for every inherited pipe, which a forgotten background process can hold
    // open forever. After the CLI itself exits, wait only briefly for the rest of its output.
    child.on('exit', (code) => setTimeout(() => finish(code), 1500));
    child.on('close', (code) => finish(code));
    child.stdin?.on('error', () => {
      /* the CLI closed its input early */
    });
    child.stdin?.end(opts.stdin ?? '');
  });
}

export async function version(bin: string, args = ['--version']): Promise<string | null> {
  const r = await runCli(bin, args, { cwd: process.cwd(), env: childEnv(false), timeoutMs: 15_000 });
  if (r.code !== 0) return null;
  return (r.stdout || r.stderr).trim().split('\n')[0].slice(0, 80) || 'unknown';
}

export const cap = (s: string, n = 1500) => (s.length > n ? s.slice(0, n) + ' …' : s);

/** Why a run ended without an answer, in words a person can use. */
export function endReason(r: SpawnResult, bin: string): string {
  if (r.aborted) return 'Stopped.';
  if (r.silent) return 'Stopped: no output for too long.';
  if (r.timedOut) return 'Stopped: it ran past the time limit.';
  const err = r.stderr.trim() || r.stdout.trim().slice(-600);
  return cap(err || `${bin} ended with code ${r.code}`, 600);
}

/** The line as an object, if it is one. */
export function parseLine(line: string): any | undefined {
  const s = line.trim();
  if (!s.startsWith('{')) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

/** Find the JSON object in mixed output: whole text, a fenced block, the last line, or the widest braces. */
export function lastJson(text: string): any {
  const t = text.trim();
  const tries = [t];
  for (const m of t.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)) tries.unshift(m[1]);
  tries.push(...t.split('\n').reverse().filter((l) => l.trim().startsWith('{')));
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) tries.push(t.slice(a, b + 1));
  for (const s of tries) {
    try {
      const v = JSON.parse(s);
      if (v && typeof v === 'object') return v;
    } catch {
      /* keep looking */
    }
  }
  return undefined;
}

/** Ask for JSON in the prompt, for CLIs that cannot enforce a schema. */
export const jsonOnly = (prompt: string, schema: object) => `${prompt}\n\nDo not change any files. Reply with only one JSON object that matches this JSON schema, and nothing before or after it:\n${JSON.stringify(schema)}`;
