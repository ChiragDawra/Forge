// Wire protocol, team codes, invite links and end-to-end encryption.
// The relay only routes envelopes. Everything between hub and agents is
// encrypted with a key derived from the team passcode, which the relay never sees.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export type ProviderId = 'claude' | 'antigravity' | 'codex' | 'opencode' | 'mock';

export interface ProviderInfo {
  id: ProviderId;
  /** Version string from the CLI, or "mock". */
  version: string;
  /** Optional model the member prefers for this provider (e.g. "ollama/qwen3:8b" for OpenCode). */
  model?: string;
}

export interface MemberInfo {
  id: string;
  name: string;
  providers: ProviderInfo[];
  /** Names of connectors (MCP servers) this member's profile has. Names only; configs stay on their laptop. */
  connectors: string[];
  busy: boolean;
}

export type TaskState =
  | 'waiting' // dependencies not merged yet
  | 'ready' // can be offered
  | 'offered' // sent to a member, waiting for their approval
  | 'running'
  | 'done' // branch pushed, waiting to merge
  | 'merged'
  | 'failed'
  | 'declined';

export interface Task {
  id: string;
  title: string;
  prompt: string;
  owns: string[];
  dependsOn: string[];
  /** Member id the task is assigned to. */
  assignee?: string;
  provider?: ProviderId;
  state: TaskState;
  branch: string;
  /** For conflict fix tasks: the branch to repair. */
  fixOf?: string;
  summary?: string;
  commit?: string;
  error?: string;
  attempts: number;
  /** Start from the task's own branch: another laptop saved partial work there. */
  resume?: boolean;
}

/** Messages the hub sends to agents (inside encryption). */
export type HubToAgent =
  | { type: 'welcome'; teamName: string; remote: string; integration: string; orchestrator?: { member: string; provider: ProviderId } }
  | { type: 'offer'; task: Task; contracts: string }
  | { type: 'plan-request'; jobId: string; provider: ProviderId; prompt: string; schema: object }
  | { type: 'cancel'; taskId: string }
  | { type: 'board'; tasks: Pick<Task, 'id' | 'title' | 'state' | 'assignee' | 'provider'>[] };

/** Messages agents send to the hub (inside encryption). */
export type AgentToHub =
  | { type: 'hello'; name: string; providers: ProviderInfo[]; connectors: string[] }
  | { type: 'accept'; taskId: string }
  | { type: 'decline'; taskId: string; reason?: string }
  | { type: 'progress'; taskId: string; line: string }
  | { type: 'result'; taskId: string; ok: boolean; summary: string; commit?: string; error?: string; reverted?: string[]; provider?: ProviderId; limited?: boolean; wip?: boolean }
  | { type: 'plan-result'; jobId: string; ok: boolean; output?: unknown; error?: string };

/** Plain envelopes the relay understands. `data` is ciphertext. */
export type RelayIn =
  | { t: 'create'; team: string; verifier: string; ownerToken?: string }
  | { t: 'join'; team: string; auth: string; name: string }
  | { t: 'msg'; to?: string; data: string };

export type RelayOut =
  | { t: 'created'; team: string; ownerToken: string }
  | { t: 'joined'; id: string }
  | { t: 'peer-join'; id: string; name: string }
  | { t: 'peer-leave'; id: string }
  | { t: 'hub-left' }
  | { t: 'msg'; from: string; data: string }
  | { t: 'error'; code: string; message: string };

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

export function newTeamCode(): string {
  const bytes = randomBytes(8);
  let s = '';
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

export function newPasscode(): string {
  // 6 words of base32-ish chars is plenty; keep it typeable.
  const bytes = randomBytes(10);
  let s = '';
  for (let i = 0; i < 10; i++) s += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length].toLowerCase();
  return s;
}

export function normalizeTeamCode(code: string): string {
  const c = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : code.toUpperCase();
}

export interface TeamKeys {
  /** Sent by members when joining; the relay compares its hash with the verifier. */
  auth: string;
  /** Registered by the owner. sha256(auth). */
  verifier: string;
  /** Never leaves a laptop. Encrypts hub<->agent traffic. */
  enc: Buffer;
}

export function deriveKeys(team: string, passcode: string): TeamKeys {
  const t = normalizeTeamCode(team);
  const opts = { N: 1 << 14, r: 8, p: 1 };
  const auth = scryptSync(passcode, `forge-crew:auth:${t}`, 32, opts).toString('base64url');
  const enc = scryptSync(passcode, `forge-crew:enc:${t}`, 32, opts);
  const verifier = createHash('sha256').update(auth).digest('base64url');
  return { auth, verifier, enc };
}

export function verify(auth: string, verifier: string): boolean {
  const a = createHash('sha256').update(auth).digest();
  const b = Buffer.from(verifier, 'base64url');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function seal(key: Buffer, value: unknown): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}

export function open<T>(key: Buffer, data: string): T {
  const raw = Buffer.from(data, 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  const text = Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  return JSON.parse(text) as T;
}

/**
 * Invite link: forgecrew://join?relay=<ws url>&team=<code>[&pass=<passcode>]
 * The passcode is optional in the link so an owner can share code and passcode separately.
 */
export function makeInvite(relay: string, team: string, passcode?: string): string {
  const q = new URLSearchParams({ relay, team: normalizeTeamCode(team) });
  if (passcode) q.set('pass', passcode);
  return `forgecrew://join?${q.toString()}`;
}

export function parseInvite(link: string): { relay: string; team: string; pass?: string } {
  const u = new URL(link.trim());
  if (u.protocol !== 'forgecrew:') throw new Error('Not a Forge Crew invite link');
  const relay = u.searchParams.get('relay');
  const team = u.searchParams.get('team');
  if (!relay || !team) throw new Error('Invite link is missing the relay or team code');
  if (!/^wss?:\/\//.test(relay)) throw new Error('Relay address must start with ws:// or wss://');
  return { relay, team: normalizeTeamCode(team), pass: u.searchParams.get('pass') ?? undefined };
}
