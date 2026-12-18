// A member's connector list (MCP servers), kept once in their profile and handed
// to whichever CLI runs the task, in that CLI's own format.
//
// Secrets are never stored in the profile. A connector names environment variables
// (envFrom, bearerEnv) and the value is read from the member's own environment at run time.
import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ProviderId } from './protocol.js';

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
}

export interface Profile {
  name: string;
  connectors: Connector[];
  /** Model to use per provider, e.g. { opencode: "ollama/qwen3:8b" }. */
  models?: Partial<Record<ProviderId, string>>;
  /** Keep API-key variables out of child processes so each CLI uses its subscription sign-in. Default true. */
  preferSubscription?: boolean;
}

export const profilePath = () => join(process.env.FORGE_CREW_HOME ?? join(homedir(), '.forge-crew'), 'profile.json');

export async function loadProfile(path = profilePath()): Promise<Profile> {
  if (!existsSync(path)) return { name: process.env.USER ?? process.env.USERNAME ?? 'member', connectors: [] };
  const p = JSON.parse(await readFile(path, 'utf8')) as Profile;
  return { ...p, connectors: p.connectors ?? [] };
}

export async function saveProfile(p: Profile, path = profilePath()): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(p, null, 2) + '\n', { mode: 0o600 });
}

export function validateConnector(c: Connector): string | null {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(c.name)) return 'Connector names use letters, digits, - and _ only.';
  if (!!c.command === !!c.url) return 'A connector needs either a command or a url, not both.';
  if (c.url && !/^https:\/\//.test(c.url) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(c.url)) return 'Remote connectors must use https.';
  for (const v of [...(c.envFrom ?? []), ...(c.bearerEnv ? [c.bearerEnv] : [])]) if (!/^[A-Z_][A-Z0-9_]*$/.test(v)) return `Bad variable name ${v}.`;
  return null;
}

const pickEnv = (names: string[] = []) => Object.fromEntries(names.filter((n) => process.env[n] !== undefined).map((n) => [n, process.env[n] as string]));

function forProvider(list: Connector[], provider: ProviderId): Connector[] {
  return list.filter((c) => !c.skip?.includes(provider) && !validateConnector(c));
}

/** Claude Code: a JSON file passed with --mcp-config. Returns the CLI args to add. */
export async function claudeMcpArgs(list: Connector[], dir: string): Promise<string[]> {
  const cs = forProvider(list, 'claude');
  if (!cs.length) return [];
  const mcpServers: Record<string, unknown> = {};
  for (const c of cs) {
    if (c.command) mcpServers[c.name] = { command: c.command, args: c.args ?? [], env: pickEnv(c.envFrom) };
    else mcpServers[c.name] = { type: 'http', url: c.url, ...(c.bearerEnv && process.env[c.bearerEnv] ? { headers: { Authorization: `Bearer ${process.env[c.bearerEnv]}` } } : {}) };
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
    } else if (c.url) {
      args.push('-c', `${k}.url=${q(c.url)}`);
      if (c.bearerEnv) args.push('-c', `${k}.bearer_token_env_var=${q(c.bearerEnv)}`);
    }
  }
  return args;
}

/**
 * Antigravity: a workspace file at <worktree>/.agents/mcp_config.json. It is kept out of
 * commits through .git/info/exclude, because it can hold token values.
 */
export async function writeAntigravityMcp(list: Connector[], worktree: string, gitInfoExclude?: string): Promise<void> {
  const cs = forProvider(list, 'antigravity');
  if (!cs.length) return;
  const mcpServers: Record<string, unknown> = {};
  for (const c of cs) {
    if (c.command) mcpServers[c.name] = { command: c.command, args: c.args ?? [], env: pickEnv(c.envFrom) };
    else mcpServers[c.name] = { serverUrl: c.url, ...(c.bearerEnv && process.env[c.bearerEnv] ? { headers: { Authorization: `Bearer ${process.env[c.bearerEnv]}` } } : {}) };
  }
  await mkdir(join(worktree, '.agents'), { recursive: true });
  await writeFile(join(worktree, '.agents', 'mcp_config.json'), JSON.stringify({ mcpServers }, null, 2), { mode: 0o600 });
  if (gitInfoExclude) await appendFile(gitInfoExclude, '\n.agents/mcp_config.json\n');
}
