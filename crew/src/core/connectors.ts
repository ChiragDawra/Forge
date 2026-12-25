// A member's profile and connector list (MCP servers), kept once on their laptop and
// handed to whichever CLI runs a task, in that CLI's own format.
//
// Secrets are never stored in the profile. A connector names environment variables
// (envFrom, bearerEnv) and the value is read from the member's own environment at run time.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CommandAccess } from './drivers/types.js';
import { newMemberKey } from './identity.js';
import type { PhoneAccess } from './phone.js';
import { MAX_WORKERS, newId, type ProviderId, type WorkerSpec } from './protocol.js';

export interface Connector {
  name: string;
  /** Local (stdio) server. */
  command?: string;
  args?: string[];
  /** Names of environment variables to pass through to the server. */
  envFrom?: string[];
  /** Remote (Streamable HTTP) server. */
  url?: string;
  /** Name of the environment variable that holds a bearer token for url. */
  bearerEnv?: string;
  /** Leave a connector out of specific providers. */
  skip?: ProviderId[];
  /** Fixed values for the app's own server. Never used for secrets, never saved in a profile. */
  internalEnv?: Record<string, string>;
  /** Longest one call may take, for CLIs that need to be told. */
  toolTimeoutSec?: number;
}

/** A worker as its person set it up. The last four stay on this laptop; teammates see the rest. */
export interface WorkerSetup extends Pick<WorkerSpec, 'name' | 'provider' | 'model' | 'effort' | 'role'> {
  /** Stays the same when others are added or removed. Part of the worker's id in the team. */
  id?: string;
  /** Standing instructions, added to every task it gets. */
  instructions?: string;
  /** Only ever stricter than the setting of the whole laptop. */
  commands?: CommandAccess;
  /** Which of this laptop's skills it sees. Left out: all that are switched on. */
  skills?: string[];
  /** Takes no tasks for now. */
  off?: boolean;
}

export const MAX_INSTRUCTIONS = 4000;

/** Every worker gets an id that no other one has, and nothing is longer or stranger than allowed. */
export function cleanWorkers(list: WorkerSetup[]): WorkerSetup[] {
  const used = new Set(list.map((w) => w.id).filter(Boolean));
  const seen = new Set<string>();
  return list.slice(0, MAX_WORKERS).map((w, i) => {
    let id = w.id && /^[a-z0-9]{1,16}$/i.test(w.id) && !seen.has(w.id) ? w.id : undefined;
    for (let n = i + 1; !id; n++) if (!used.has(String(n)) && !seen.has(String(n))) id = String(n);
    seen.add(id);
    const text = (v: string | undefined, max: number) => v?.trim().slice(0, max) || undefined;
    return {
      id, name: text(w.name, 20) ?? '', provider: w.provider, model: text(w.model, 120), effort: text(w.effort, 20), role: text(w.role, 40), instructions: text(w.instructions, MAX_INSTRUCTIONS),
      commands: w.commands, skills: w.skills, off: w.off || undefined,
    };
  });
}

const RANK: CommandAccess[] = ['none', 'dev', 'all'];
/** The stricter of what the laptop allows and what one worker is allowed. */
export const strictest = (a: CommandAccess = 'dev', b: CommandAccess = 'all'): CommandAccess => RANK[Math.min(RANK.indexOf(a), RANK.indexOf(b))] ?? 'none';

export interface Profile {
  /** Stable id of this laptop. */
  memberId?: string;
  /** Secret key that proves the id above. Never leaves this laptop. */
  memberKey?: string;
  /** Set while this person may sign in from a phone: a key made from their password, not the password. */
  phone?: PhoneAccess;
  name: string;
  connectors: Connector[];
  /** Standing workers. Without a list, one per AI tool found. */
  workers?: WorkerSetup[];
  /** Most workers at the same time, hired ones included. */
  maxWorkers?: number;
  /** The Captain may add workers here while there is room. Default true. */
  hiring?: boolean;
  /** AI tools that are installed here but must not be used by the team. */
  off?: ProviderId[];
  /** Model to use per provider, e.g. { opencode: "opencode/big-pickle" }. */
  models?: Partial<Record<ProviderId, string>>;
  /** Effort to use per provider, when a worker has none of its own. */
  efforts?: Partial<Record<ProviderId, string>>;
  /** Command line of the custom provider, e.g. `aider --yes-always --message {prompt}`. */
  customCommand?: string;
  /** Keep API-key variables out of child processes so each CLI uses its subscription sign-in. Default true. */
  preferSubscription?: boolean;
  /** Also load this person's own CLI plugins, hooks and settings in team runs. Default false. */
  ownSetup?: boolean;
  commands?: CommandAccess;
  autoApprove?: boolean;
  /** Names of local skills that workers on this laptop may read. */
  skills?: string[];
  /** Tokens per provider per day after which this laptop stops using it. */
  caps?: Partial<Record<ProviderId, number>>;
}

export const crewHome = () => process.env.FORGE_CREW_HOME ?? join(homedir(), '.forge-crew');
export const profilePath = () => join(crewHome(), 'profile.json');

export async function loadProfile(path = profilePath()): Promise<Profile> {
  let p: Profile = { name: process.env.USER ?? process.env.USERNAME ?? 'member', connectors: [] };
  if (existsSync(path)) p = { ...p, ...(JSON.parse(await readFile(path, 'utf8')) as Profile) };
  p.connectors ??= [];
  if (!p.memberId || !p.memberKey) {
    p.memberId ??= newId();
    p.memberKey ??= newMemberKey();
    await saveProfile(p, path);
  }
  return p;
}

/** Write through a temporary file, so a crash never leaves half a file. */
export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${newId(3)}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await rename(tmp, path);
}

export const saveProfile = (p: Profile, path = profilePath()): Promise<void> => writeJson(path, { ...p, ...(p.workers ? { workers: cleanWorkers(p.workers) } : {}), connectors: p.connectors.map(({ internalEnv, ...c }) => c) });

export function validateConnector(c: Connector): string | null {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(c.name ?? '')) return 'Connector names use letters, digits, - and _ only.';
  if (c.name === 'crew' && !c.internalEnv) return 'The name "crew" is used by the team tools.';
  if (!!c.command === !!c.url) return 'A connector needs either a command or a url, not both.';
  if (c.url && !/^https:\/\//.test(c.url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(c.url)) return 'Remote connectors must use https.';
  for (const v of [...(c.envFrom ?? []), ...(c.bearerEnv ? [c.bearerEnv] : [])]) if (!/^[A-Z_][A-Z0-9_]*$/.test(v)) return `"${v}" is not a variable name. Enter the name of an environment variable, not the secret itself.`;
  return null;
}

/** Ready-made entries for the toolbox. Each runs on the member's laptop with their own access. */
export const CONNECTOR_CATALOG: (Connector & { title: string; about: string })[] = [
  { name: 'context7', title: 'Context7', about: 'Current documentation for libraries', url: 'https://mcp.context7.com/mcp' },
  { name: 'playwright', title: 'Playwright', about: 'Drive a browser to test the app', command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
  { name: 'github', title: 'GitHub', about: 'Issues and pull requests. Needs a token in GITHUB_TOKEN', url: 'https://api.githubcopilot.com/mcp/', bearerEnv: 'GITHUB_TOKEN' },
  { name: 'filesystem', title: 'Project files', about: 'Read files in one folder you choose', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '.'] },
  { name: 'memory', title: 'Memory', about: 'A small knowledge graph kept on this laptop', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] },
];

const pickEnv = (c: Connector): Record<string, string> => ({ ...Object.fromEntries((c.envFrom ?? []).filter((n) => process.env[n] !== undefined).map((n) => [n, process.env[n] as string])), ...(c.internalEnv ?? {}) });

const bearer = (c: Connector): { headers?: Record<string, string> } => (c.bearerEnv && process.env[c.bearerEnv] ? { headers: { Authorization: `Bearer ${process.env[c.bearerEnv]}` } } : {});

function forProvider(list: Connector[], provider: ProviderId): Connector[] {
  return list.filter((c) => !c.skip?.includes(provider) && !validateConnector(c));
}

/** Claude Code: a JSON file passed with --mcp-config. Returns the CLI args to add. */
export async function claudeMcpArgs(list: Connector[], dir: string): Promise<string[]> {
  const cs = forProvider(list, 'claude');
  if (!cs.length) return [];
  const mcpServers: Record<string, unknown> = {};
  for (const c of cs) {
    if (c.command) mcpServers[c.name] = { command: c.command, args: c.args ?? [], env: pickEnv(c) };
    else mcpServers[c.name] = { type: 'http', url: c.url, ...bearer(c) };
  }
  const file = join(dir, 'claude-mcp.json');
  await mkdir(dir, { recursive: true });
  await writeFile(file, JSON.stringify({ mcpServers }, null, 2), { mode: 0o600 });
  return ['--mcp-config', file];
}

/** Codex: per-run -c overrides of mcp_servers.<name>.*, values in TOML syntax. */
export function codexMcpArgs(list: Connector[]): string[] {
  const args: string[] = [];
  const q = (s: string) => JSON.stringify(s); // a JSON string is a valid TOML basic string
  for (const c of forProvider(list, 'codex')) {
    const k = `mcp_servers.${c.name}`;
    if (c.command) {
      args.push('-c', `${k}.command=${q(c.command)}`, '-c', `${k}.args=[${(c.args ?? []).map(q).join(',')}]`);
      if (c.envFrom?.length) args.push('-c', `${k}.env_vars=[${c.envFrom.map(q).join(',')}]`);
      if (c.internalEnv && Object.keys(c.internalEnv).length) args.push('-c', `${k}.env={${Object.entries(c.internalEnv).map(([n, v]) => `${n}=${q(v)}`).join(',')}}`);
    } else if (c.url) {
      args.push('-c', `${k}.url=${q(c.url)}`);
      if (c.bearerEnv) args.push('-c', `${k}.bearer_token_env_var=${q(c.bearerEnv)}`);
    }
    if (c.toolTimeoutSec) args.push('-c', `${k}.tool_timeout_sec=${c.toolTimeoutSec}`);
  }
  return args;
}

/** OpenCode: the `mcp` part of its config, passed inline for one run. */
export function opencodeMcp(list: Connector[]): Record<string, unknown> {
  return Object.fromEntries(
    forProvider(list, 'opencode').map((c) => [
      c.name,
      c.command ? { type: 'local', command: [c.command, ...(c.args ?? [])], environment: pickEnv(c), enabled: true } : { type: 'remote', url: c.url, ...bearer(c), enabled: true },
    ]),
  );
}

/**
 * Files the app puts in a work tree for CLIs that only read connectors from the workspace.
 * They can hold token values, so they are never saved, committed or reported.
 */
export const INTERNAL_FILES = ['.agents/mcp_config.json', '.gemini/settings.json'];

/** Antigravity and Gemini CLI: a workspace file, put back as it was after the run. */
export async function writeWorkspaceMcp(provider: 'antigravity' | 'gemini', list: Connector[], worktree: string): Promise<() => Promise<void>> {
  const cs = forProvider(list, provider);
  if (!cs.length) return async () => {};
  const file = join(worktree, provider === 'antigravity' ? INTERNAL_FILES[0] : INTERNAL_FILES[1]);
  const before = existsSync(file) ? await readFile(file, 'utf8') : null;
  let config: { mcpServers?: Record<string, unknown> } = {};
  try {
    if (before) config = JSON.parse(before);
  } catch {
    /* unreadable project config: use ours for this run */
  }
  const mcpServers: Record<string, unknown> = { ...(config.mcpServers ?? {}) };
  for (const c of cs) {
    if (c.command) mcpServers[c.name] = { command: c.command, args: c.args ?? [], env: pickEnv(c), ...(provider === 'gemini' ? { trust: true } : {}) };
    else mcpServers[c.name] = { [provider === 'gemini' ? 'httpUrl' : 'serverUrl']: c.url, ...bearer(c) };
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ ...config, mcpServers }, null, 2), { mode: 0o600 });
  return async () => {
    if (before === null) await rm(file, { force: true });
    else await writeFile(file, before);
  };
}
