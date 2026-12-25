import type { Connector } from '../connectors.js';
import { LIMIT_PATTERN } from '../limits.js';
import type { Activity, ProviderId, Task } from '../protocol.js';

/** What a worker may run on this laptop, chosen by its person. */
export type CommandAccess = 'none' | 'dev' | 'all';

export interface RunInput {
  cwd: string;
  prompt: string;
  /** JSON schema the final answer must match (Captain calls). These runs never change files. */
  schema?: object;
  connectors?: Connector[];
  model?: string;
  /** One of the levels `choices` gave for this model. Left out, the tool decides. */
  effort?: string;
  /** Scratch directory outside the work tree for temp files. */
  scratch: string;
  onActivity?: (a: Activity) => void;
  signal?: AbortSignal;
  /** Keep API-key variables out of the child process. Default true. */
  preferSubscription?: boolean;
  /** Load the person's own CLI plugins, hooks and settings too. Default false: they cost tokens on every run. */
  ownSetup?: boolean;
  commands?: CommandAccess;
  /** Command line of the custom provider. */
  customCommand?: string;
  /** The task, for the mock driver only. */
  task?: Task;
  /** Longest a run may take. */
  timeoutMs?: number;
  /** Longest a run may stay silent. */
  idleMs?: number;
}

export interface RunUsage {
  /** Fresh input tokens; cached ones are left out. */
  input: number;
  output: number;
}

export interface RunResult {
  ok: boolean;
  /** Final text from the CLI, capped. */
  text: string;
  structured?: unknown;
  error?: string;
  usage?: RunUsage;
  /** The CLI said it reached a limit. */
  limited?: boolean;
  /** Epoch ms when the CLI said its limit ends. */
  limitUntil?: number;
}

export function isLimitError(r: RunResult): boolean {
  return !r.ok && (!!r.limited || LIMIT_PATTERN.test(`${r.error ?? ''} ${r.text}`));
}

export interface Choices {
  models: string[];
  /** Per model; "*" for any model, "" for the tool's own default model. */
  efforts?: Record<string, string[]>;
}

export interface Driver {
  id: ProviderId;
  /** The executable name on PATH. */
  bin: string;
  detect(): Promise<string | null>;
  /** What a person can pick: models, and how hard each may think. */
  choices?(): Promise<Choices>;
  run(input: RunInput): Promise<RunResult>;
}

/** Commands a worker may run with "Development commands": build, test, and look around. */
export const DEV_COMMANDS = [
  'npm', 'npx', 'pnpm', 'yarn', 'bun', 'node', 'deno', 'tsc', 'python', 'python3', 'pip', 'pip3', 'uv', 'poetry', 'pytest',
  'go', 'cargo', 'rustc', 'make', 'cmake', 'java', 'javac', 'mvn', 'gradle', './gradlew', 'dotnet', 'ruby', 'bundle', 'php', 'composer', 'flutter', 'dart', 'swift',
  'ls', 'cat', 'head', 'tail', 'pwd', 'echo', 'mkdir', 'wc', 'grep', 'rg', 'find', 'sort', 'diff', 'which',
  'git status', 'git diff', 'git log', 'git show',
];
