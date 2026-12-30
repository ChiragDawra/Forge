// What the window can ask the app to do, and what the app tells the window.
// session.ts implements it with the real core, src/web/remote.ts from a phone over the network,
// and renderer/demo.ts with a scripted team.
import type { ApprovalRequest } from '../core/agent.js';
import type { Connector, Profile, WorkerSetup } from '../core/connectors.js';
import type { Activity, CrewCommand, Message, ProviderInfo, TeamState } from '../core/protocol.js';
import type { SkillInfo } from '../core/skills.js';
import type { SavedTeam, TeamStatus } from '../core/team.js';

export type { Activity, ApprovalRequest, Connector, CrewCommand, Message, Profile, ProviderInfo, SavedTeam, SkillInfo, TeamState, TeamStatus, WorkerSetup };

export interface Boot {
  profile: Profile;
  /** AI tools found here, also the ones switched off. */
  found: ProviderInfo[];
  /** Still looking for tools: `found` is from last time, or empty. */
  looking: boolean;
  teams: Pick<SavedTeam, 'team' | 'name' | 'host' | 'solo' | 'usedAt'>[];
  /** A team can go online from this laptop: there is a meeting server, or cloudflared is installed. */
  tunnel: boolean;
  /** Going online starts at the shared meeting server. */
  meeting: boolean;
  git: boolean;
  /** API-key variables that are set and will be left out of runs. */
  keys: string[];
  platform: string;
  version: string;
  catalog: (Connector & { title: string; about: string })[];
  /** This person may sign in from a phone. */
  phone: boolean;
}

/** Everything the window shows about the open team. */
export interface TeamView {
  state: TeamState;
  /** Member id of this laptop. */
  me: string;
  status: TeamStatus;
  code: string;
  passcode: string;
  invite: string;
  solo: boolean;
  /** Pretend agents only: nothing here costs tokens. */
  practice: boolean;
  /** The scripted demo. */
  demo?: boolean;
  /** Seen from the phone page: `me` is the person's laptop, which may be off. */
  remote?: boolean;
  brief: string;
  history: Message[];
}

export interface Ask {
  id: string;
  at: number;
  req: ApprovalRequest;
}

export type AppEvent =
  | { type: 'boot'; boot: Boot }
  | { type: 'team'; view: TeamView | null }
  | { type: 'activity'; member: string; worker: string; taskId?: string; a: Activity }
  | { type: 'message'; m: Message; to?: { member: string; worker?: string } }
  | { type: 'log'; line: string; at: number }
  | { type: 'asks'; asks: Ask[] }
  /** Only on the phone page: the team or the laptop signed this phone out. */
  | { type: 'signed-out'; reason: string }
  /** Only on the phone page: it knows the team and is on the way back to it. */
  | { type: 'waiting'; text: string }
  /** An invite link was opened outside the app. */
  | { type: 'invite'; link: string };

export interface HostOptions {
  name: string;
  /** Git address, or a folder with a repository. Empty: a new one on this laptop. */
  remote?: string;
  /** Only this laptop. */
  alone?: boolean;
  connect: 'lan' | 'online' | 'server';
  relay?: string;
}

export interface CrewApi {
  boot(): Promise<Boot>;
  detect(): Promise<Boot>;
  saveProfile(p: Profile): Promise<Boot>;
  checkRepo(url: string): Promise<{ ok: boolean; empty: boolean; error?: string }>;
  pickFolder(): Promise<string | null>;
  host(o: HostOptions): Promise<void>;
  practice(): Promise<void>;
  join(o: { invite?: string; relay?: string; team?: string; pass?: string }): Promise<void>;
  open(code: string): Promise<void>;
  forget(code: string): Promise<Boot>;
  leave(): Promise<void>;
  /** The open team again, for a window that was reloaded. */
  current(): Promise<{ view: TeamView | null; asks: Ask[] }>;
  command(c: CrewCommand): Promise<void>;
  say(to: string, text: string, replyTo?: string): Promise<void>;
  stopTask(taskId: string): Promise<void>;
  answer(id: string, ok: boolean, always?: boolean): Promise<void>;
  goOnline(): Promise<void>;
  /** Let a phone on the same Wi-Fi reach a team that runs only on this laptop. */
  openWifi(): Promise<void>;
  /** The password for the phone page. Null switches phone access off and signs all phones out. */
  setPhone(password: string | null): Promise<Boot>;
  checkAgain(): Promise<void>;
  /** Put the merged work in a normal folder and open it. Returns the folder. */
  openResult(): Promise<string>;
  skills(): Promise<SkillInfo[]>;
  saveSkill(name: string, content: string): Promise<SkillInfo[]>;
  removeSkill(name: string): Promise<SkillInfo[]>;
  shareSkill(name: string): Promise<void>;
  openLink(url: string): Promise<void>;
}

/** The names, for the preload script. */
export const METHODS: (keyof CrewApi)[] = [
  'boot', 'detect', 'saveProfile', 'checkRepo', 'pickFolder', 'host', 'practice', 'join', 'open', 'forget', 'leave', 'current', 'command', 'say', 'stopTask', 'answer',
  'goOnline', 'openWifi', 'setPhone', 'checkAgain', 'openResult', 'skills', 'saveSkill', 'removeSkill', 'shareSkill', 'openLink',
];

export interface CrewBridge extends CrewApi {
  on(fn: (e: AppEvent) => void): () => void;
}
