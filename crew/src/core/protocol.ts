// Shared types, wire protocol, team codes, invite links and end-to-end encryption.
// The relay only routes envelopes. Everything between the hub and members is
// encrypted with a key derived from the team passcode, which the relay never sees.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Ledger } from './ledger.js';
import { authSalt, encSalt, normalizeTeamCode, TEAM_SCRYPT, type PhoneAccess, type PhoneInfo, type PhoneNews, type PhoneOut, type PhoneToHub } from './phone.js';
import type { Plan } from './plan.js';
import type { ProviderId } from './providers.js';

export { makeInvite, normalizeTeamCode } from './phone.js';

/* ------------------------------------------------------------------ people, providers, workers */

export { effortsFor, MAX_WORKERS, PROVIDER_IDS, PROVIDER_NAMES, type ProviderId } from './providers.js';

export interface ProviderInfo {
  id: ProviderId;
  /** Version string from the CLI, or "mock". */
  version: string;
  /** Model this laptop uses for the provider when nothing else is chosen. */
  model?: string;
  /** Models that can be picked. Empty means the CLI's own default only. */
  models?: string[];
  /** Effort levels per model; "*" is for any model, "" for the tool's own default model. */
  efforts?: Record<string, string[]>;
}

/** One sub-agent of a laptop. */
export interface WorkerSpec {
  /** Unique in the team: "<member id>:<n>". */
  id: string;
  name: string;
  provider: ProviderId;
  model?: string;
  /** How hard the model thinks, in that tool's own words. */
  effort?: string;
  role?: string;
  /** Hired by the Captain or the hub for this run only. */
  auto?: boolean;
}

export interface TokenCount {
  input: number;
  output: number;
  runs: number;
}

export interface MemberInfo {
  /** Stable for a laptop: kept in its profile, not made up per connection. */
  id: string;
  name: string;
  platform?: string;
  providers: ProviderInfo[];
  workers: WorkerSpec[];
  maxWorkers: number;
  /** Names of connectors (MCP servers) and skills only; their content stays on the laptop. */
  connectors: string[];
  skills: string[];
  autoApprove: boolean;
  /** Today's tokens per provider, as the CLIs report them. */
  usage: Partial<Record<ProviderId, TokenCount>>;
  online: boolean;
  /** Set while the connection is lost but the grace period still runs. */
  awaySince?: number;
  joinedAt: number;
  /** Public key of this laptop. Whoever uses its id later has to sign with the same one. */
  key?: string;
}

export interface CaptainRef {
  member: string;
  provider: ProviderId;
  model?: string;
  effort?: string;
}

/* ------------------------------------------------------------------ work */

export type TaskState =
  | 'waiting' // dependencies not merged yet
  | 'ready' // can be handed out
  | 'offered' // sent to a laptop, waiting for its person
  | 'running'
  | 'split' // divided into parts on its laptop
  | 'done' // branch pushed, waiting to merge
  | 'merged'
  | 'failed'
  | 'cancelled';

export interface Task {
  id: string;
  title: string;
  prompt: string;
  owns: string[];
  dependsOn: string[];
  role?: string;
  /** The Captain thinks this is big enough to divide on its laptop. */
  split?: boolean;
  /**
   * What the plan asked for; the scheduler prefers it but does not wait for it.
   * With `wait`, a person chose the laptop or worker, so the task waits until it is free.
   */
  wants?: { member?: string; worker?: string; wait?: boolean; provider?: ProviderId; model?: string };
  /** For a part of a divided task. */
  parent?: string;
  state: TaskState;
  assignee?: string;
  worker?: string;
  provider?: ProviderId;
  model?: string;
  /** Raised at every hand-out. Results with an older lease are ignored. */
  lease: number;
  /** Branch of the current lease. */
  branch: string;
  /** Branch with saved progress to continue from. */
  from?: string;
  /** The current lease has saved progress on `branch`. */
  saved?: boolean;
  offeredAt?: number;
  /** Worker that last failed it; someone else goes first next time. */
  failedOn?: string;
  /** This hand-out repairs a merge conflict on `from`. */
  repair?: boolean;
  conflicts: number;
  attempts: number;
  /** The Captain already rewrote this task once after failures. */
  rescued?: boolean;
  /** Members who declined it. */
  declined?: string[];
  summary?: string;
  commit?: string;
  error?: string;
  startedAt?: number;
  finishedAt?: number;
  tokens?: number;
}

export type ActivityKind = 'start' | 'think' | 'read' | 'edit' | 'run' | 'search' | 'message' | 'tool' | 'say' | 'end';

export interface Activity {
  kind: ActivityKind;
  text: string;
  file?: string;
  at: number;
}

/* ------------------------------------------------------------------ messages */

export interface Party {
  role: 'worker' | 'human' | 'captain' | 'system';
  name: string;
  member?: string;
  worker?: string;
}

export interface Message {
  id: string;
  at: number;
  from: Party;
  /** "all", "captain", "human", or the name of a worker, laptop or person. */
  to: string;
  kind: 'note' | 'ask' | 'answer';
  text: string;
  /** Id of the message this answers. */
  replyTo?: string;
  /** Id of the first message of the exchange. */
  thread: string;
  hops: number;
  taskId?: string;
}

export type MessageDraft = Pick<Message, 'to' | 'kind' | 'text'> & Partial<Pick<Message, 'id' | 'replyTo' | 'thread' | 'taskId'>> & { from: Party };

/* ------------------------------------------------------------------ team state */

export type Phase = 'idle' | 'planning' | 'review' | 'running' | 'paused' | 'finished';

export interface Rest {
  member: string;
  provider: ProviderId;
  until: number;
}

/** How others reach the main laptop: same network, a tunnel, or a relay on a server. */
export type RelayKind = 'lan' | 'tunnel' | 'server';

/** Everything a laptop needs to show the team, or to take over as the main laptop. */
export interface TeamState {
  team: string;
  name: string;
  remote: string;
  integration: string;
  /** Raised every time the main role moves. */
  epoch: number;
  hub: string;
  owner: string;
  /** Address members use. */
  relay: string;
  /** More addresses of the same main laptop. All are tried at once. */
  also?: string[];
  via: RelayKind;
  /** On the way to an address that works from anywhere: since when, and what went wrong last. Without `since` it was given up. */
  internet?: { since?: number; failed?: string };
  ownerToken: string;
  phase: Phase;
  goal: string;
  /** Goals started so far; keeps branch names of different goals apart. */
  run: number;
  /** Waiting for review. */
  plan?: Plan;
  planProblems?: string[];
  captain?: CaptainRef;
  captainCalls: number;
  captainBudget: number;
  captainBusy?: { kind: CaptainJob['kind']; member: string; provider: ProviderId; model?: string; effort?: string };
  ledger: Ledger;
  members: MemberInfo[];
  /** Who takes over next, in order. */
  order: string[];
  rests: Rest[];
  tasks: Task[];
  /** Phones that are signed in, so they stay signed in when the main role moves. */
  phones?: PhoneInfo[];
  seq: number;
}

export type CrewCommand =
  | { do: 'captain'; captain: CaptainRef }
  | { do: 'plan'; goal: string; comment?: string }
  | { do: 'drop-plan' }
  | { do: 'run'; plan: Plan }
  | { do: 'pause' }
  | { do: 'resume' }
  | { do: 'stop' }
  | { do: 'cancel'; taskId: string }
  | { do: 'retry'; taskId: string }
  | { do: 'assign'; taskId: string; member: string; worker?: string }
  | { do: 'add-task'; task: { title: string; prompt: string; owns: string[]; dependsOn?: string[]; role?: string }; member?: string; worker?: string }
  | { do: 'share-skill'; name: string; content: string }
  | { do: 'handover'; to: string }
  /** Only for a person's own phones. */
  | { do: 'sign-out'; phone: string };

/** Work a Captain does: a plan, an answer, or a rewrite of a task that failed. */
export interface CaptainJob {
  jobId: string;
  kind: 'plan' | 'answer' | 'rescue' | 'split';
  provider: ProviderId;
  model?: string;
  effort?: string;
  prompt: string;
  schema: object;
  /** Member whose person asked for it. Their own laptop does not ask again. */
  askedBy?: string;
}

/** Hub to member (inside encryption). */
export type HubToAgent =
  | { type: 'refused'; reason: string }
  | { type: 'welcome'; you: string; state: TeamState; brief: { version: number; text: string }; history: Message[] }
  | { type: 'state'; state: TeamState }
  /** Say hello again. With `snapshot`, tell first what you know: it is newer than what the new main laptop has. */
  | { type: 'again'; snapshot?: boolean }
  | { type: 'brief'; version: number; text: string }
  | { type: 'offer'; task: Task; workerId: string }
  | { type: 'cancel'; taskId: string; lease: number; reason: string }
  | { type: 'hire'; worker: WorkerSpec }
  | { type: 'dismiss'; workerId: string }
  | { type: 'job'; job: CaptainJob }
  | { type: 'job-cancel'; jobId: string }
  | { type: 'msg'; message: Message; deliverTo?: { member: string; worker?: string } }
  | { type: 'activity'; member: string; worker: string; taskId?: string; a: Activity }
  | { type: 'log'; line: string }
  | { type: 'handover'; to: string; epoch: number }
  | { type: 'command-result'; id: string; ok: boolean; error?: string }
  /** To a laptop: how many phones of its person are connected, and what one of them asks. */
  | { type: 'phones'; n: number }
  | { type: 'phone-call'; id: string; method: string; args: unknown[] }
  /** To a phone. */
  | { type: 'phone-found'; member: string; name: string }
  | { type: 'phone-in'; member: string; state: TeamState; brief: { version: number; text: string }; history: Message[] }
  | { type: 'phone-out'; code: PhoneOut; reason: string }
  | { type: 'phone-result'; id: string; ok: boolean; value?: unknown; error?: string }
  | { type: 'phone-news'; news: PhoneNews }
  /** To everyone, just before the main role is given up: phones cannot read it from git. */
  | { type: 'moved'; relay: string };

export type MemberHello = Omit<MemberInfo, 'online' | 'joinedAt' | 'awaySince' | 'key'>;

export interface ResultMessage {
  type: 'result';
  taskId: string;
  lease: number;
  worker?: string;
  ok: boolean;
  summary: string;
  commit?: string;
  error?: string;
  reverted?: string[];
  provider?: ProviderId;
  /** The provider hit a usage limit; it may be used again at `until`. */
  limited?: boolean;
  until?: number;
  /** Progress was saved on the task's branch. */
  saved?: boolean;
  /** Stopped by its person: not a failure, and not offered to them again. */
  stopped?: boolean;
  /** Stopped because the app was closed there. */
  leaving?: boolean;
  tokens?: number;
}

/** Member to hub (inside encryption). */
export type AgentToHub =
  | { type: 'hello'; member: MemberHello; held: { taskId: string; lease: number; workerId: string; accepted: boolean }[]; epoch: number; /** Number of the newest state it has. */ seq?: number; pub: string; sig: string; phone?: PhoneAccess }
  /** The state this laptop had from the old main laptop, when the new one asks for it. A hello follows. */
  | { type: 'snapshot'; state: TeamState }
  | { type: 'profile'; member: MemberHello; phone?: PhoneAccess }
  | { type: 'accept'; taskId: string; lease: number }
  | { type: 'decline'; taskId: string; lease: number; reason?: string; busy?: boolean }
  | { type: 'activity'; worker: string; taskId?: string; a: Activity }
  | { type: 'saved'; taskId: string; lease: number }
  | { type: 'split'; taskId: string; lease: number; parts: SplitPart[] }
  | ResultMessage
  | { type: 'rest'; provider: ProviderId; until: number }
  | { type: 'job-result'; jobId: string; ok: boolean; output?: unknown; error?: string; limited?: boolean; until?: number; declined?: boolean; tokens?: number }
  | { type: 'msg'; draft: MessageDraft }
  | { type: 'decide'; text: string; by: Party; taskId?: string }
  | { type: 'request-task'; by: Party; task: { title: string; prompt: string; owns: string[] } }
  | { type: 'command'; id: string; command: CrewCommand }
  | { type: 'phone-result'; id: string; ok: boolean; value?: unknown; error?: string }
  | { type: 'phone-news'; news: PhoneNews }
  | PhoneToHub;

export interface SplitPart {
  id: string;
  title: string;
  prompt: string;
  owns: string[];
  dependsOn: string[];
}

/** Plain envelopes the relay understands. `data` is ciphertext. */
export type RelayIn =
  | { t: 'create'; team: string; verifier: string; ownerToken?: string }
  | { t: 'join'; team: string; auth: string; name: string }
  | { t: 'msg'; to?: string; data: string };

export type RelayOut =
  | { t: 'created'; team: string; ownerToken: string }
  | { t: 'joined'; id: string; hub: boolean }
  | { t: 'peer-join'; id: string; name: string }
  | { t: 'peer-leave'; id: string }
  | { t: 'hub-left' }
  | { t: 'hub-back' }
  | { t: 'msg'; from: string; data: string }
  | { t: 'error'; code: string; message: string };

/* ------------------------------------------------------------------ codes and keys */

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

const randomCode = (n: number) => [...randomBytes(n)].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');

export const newId = (bytes = 6) => randomBytes(bytes).toString('hex');

export function newTeamCode(): string {
  const s = randomCode(8);
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

export function newPasscode(): string {
  // Ten characters from 32 is 50 bits: enough behind a rate-limited relay, and typeable.
  return randomCode(10).toLowerCase();
}

export interface TeamKeys {
  /** Sent by members when joining; the relay compares its hash with the verifier. */
  auth: string;
  /** Registered by the main laptop. sha256(auth). */
  verifier: string;
  /** Never leaves a laptop. Encrypts traffic between laptops. */
  enc: Buffer;
}

const keyCache = new Map<string, TeamKeys>();

export function deriveKeys(team: string, passcode: string): TeamKeys {
  const t = normalizeTeamCode(team);
  const cacheKey = `${t}\0${passcode}`;
  const hit = keyCache.get(cacheKey);
  if (hit) return hit;
  const auth = scryptSync(passcode, authSalt(t), 32, TEAM_SCRYPT).toString('base64url');
  const enc = scryptSync(passcode, encSalt(t), 32, TEAM_SCRYPT);
  const verifier = createHash('sha256').update(auth).digest('base64url');
  const keys = { auth, verifier, enc };
  keyCache.set(cacheKey, keys);
  return keys;
}

export function verify(auth: string, verifier: string): boolean {
  const a = createHash('sha256').update(String(auth)).digest();
  const b = Buffer.from(String(verifier), 'base64url');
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
  if (tag.length !== 16) throw new Error('Message is too short');
  const d = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  d.setAuthTag(tag);
  const text = Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  return JSON.parse(text) as T;
}

export function parseInvite(link: string): { relay: string; team: string; pass?: string; also?: string[] } {
  let u: URL;
  try {
    u = new URL(link.trim());
  } catch {
    throw new Error('That is not a Forge Crew invite link.');
  }
  if (u.protocol !== 'forgecrew:') throw new Error('That is not a Forge Crew invite link.');
  const relay = u.searchParams.get('relay');
  const team = u.searchParams.get('team');
  if (!relay || !team) throw new Error('The invite link is missing the address or team code.');
  if (!/^wss?:\/\//.test(relay)) throw new Error('The address in the invite link must start with ws:// or wss://.');
  const also = u.searchParams.getAll('also').filter((a) => /^wss?:\/\//.test(a)).slice(0, 4);
  return { relay, team: normalizeTeamCode(team), pass: u.searchParams.get('pass') ?? undefined, ...(also.length ? { also } : {}) };
}
