// Runs a CLI with cross-spawn (handles Windows .cmd shims), collects output,
// and keeps API-key variables out of the child so it uses the member's own sign-in.
import spawn from 'cross-spawn';

export const API_KEY_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'];

export interface SpawnResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export function childEnv(preferSubscription = true, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  if (preferSubscription) for (const k of API_KEY_VARS) delete env[k];
  return env;
}

export function runCli(
  bin: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; stdin?: string; onLine?: (l: string) => void; signal?: AbortSignal; timeoutMs?: number },
): Promise<SpawnResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let buf = '';
    let timedOut = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
        }, opts.timeoutMs)
      : undefined;
    const abort = () => child.kill('SIGTERM');
    opts.signal?.addEventListener('abort', abort, { once: true });

    child.stdout?.on('data', (d: Buffer) => {
      const s = d.toString();
      stdout += s;
      if (opts.onLine) {
        buf += s;
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          opts.onLine(buf.slice(0, i));
          buf = buf.slice(i + 1);
        }
      }
    });
    child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (e) => {
      stderr += String(e);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', abort);
      resolve({ code, stdout, stderr, timedOut });
    });
    if (opts.stdin !== undefined) child.stdin?.end(opts.stdin);
    else child.stdin?.end();
  });
}

export async function version(bin: string, args = ['--version']): Promise<string | null> {
  const r = await runCli(bin, args, { cwd: process.cwd(), env: process.env, timeoutMs: 15_000 });
  if (r.code !== 0) return null;
  return (r.stdout || r.stderr).trim().split('\n')[0].slice(0, 80) || 'unknown';
}

export const cap = (s: string, n = 1500) => (s.length > n ? s.slice(0, n) + ' …' : s);

/** Find the last JSON object in mixed output. */
export function lastJson(text: string): any {
  const t = text.trim();
  try {
    return JSON.parse(t);
  } catch {
    /* fall through */
  }
  const lines = t.split('\n').reverse();
  for (const l of lines) {
    const s = l.trim();
    if (s.startsWith('{')) {
      try {
        return JSON.parse(s);
      } catch {
        /* keep looking */
      }
    }
  }
  return undefined;
}
