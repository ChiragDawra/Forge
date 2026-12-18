import type { Connector } from '../connectors.js';
import type { ProviderId, Task } from '../protocol.js';

export interface RunInput {
  cwd: string;
  prompt: string;
  /** JSON schema the final answer must match (planning). */
  schema?: object;
  connectors?: Connector[];
  model?: string;
  /** Scratch directory outside the work tree for temp files. */
  scratch: string;
  onLog?: (line: string) => void;
  signal?: AbortSignal;
  /** Keep API-key variables out of the child process. Default true. */
  preferSubscription?: boolean;
  /** The task, for the mock driver only. */
  task?: Task;
  timeoutMs?: number;
}

export interface RunResult {
  ok: boolean;
  /** Final text from the CLI, capped. */
  text: string;
  structured?: unknown;
  error?: string;
}

/** Words CLIs use when a plan's usage limit or a rate limit is hit. */
export const LIMIT_PATTERN = /usage limit|rate limit|rate-limit|quota|limit reached|limit exceeded|too many requests|\b429\b|out of credits|resets? at|try again later/i;

export function isLimitError(r: RunResult): boolean {
  return !r.ok && LIMIT_PATTERN.test(`${r.error ?? ''} ${r.text}`);
}

export interface Driver {
  id: ProviderId;
  /** The executable name on PATH. */
  bin: string;
  detect(): Promise<string | null>;
  run(input: RunInput): Promise<RunResult>;
}
