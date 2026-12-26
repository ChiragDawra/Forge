// One laptop's place in a team. Every laptop runs a foreman (agent.ts); one of them also runs
// the hub. This file decides which one: it hosts, joins, comes back after a restart, and moves
// the main role to the next laptop when the current one disappears.
import { publicKeyOf } from './identity.js';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Agent, type AgentOptions } from './agent.js';
import { BeaconStore, type Beacon } from './beacon.js';
import { crewHome, writeJson, type Profile } from './connectors.js';
import { createLocalRemote, removeDir, startRemote } from './git.js';
import { Hub, type HubOptions } from './hub.js';
import { lanAddress, reachable, sleep } from './net.js';
import { makeInvite, newPasscode, newTeamCode, normalizeTeamCode, parseInvite, type CrewCommand, type ProviderInfo, type RelayKind, type TeamState } from './protocol.js';
import { startRelayNear, type RelayHandle } from './relay.js';
import { startTunnel, type Tunnel } from './tunnel.js';

export interface TeamTimings {
  /** How often the main laptop looks at the beacon. */
  checkMs: number;
  /** How often a laptop that lost the main one looks. */
  pollMs: number;
  /** Wait before doing anything: most breaks heal by themselves. */
  graceMs: number;
  /** Extra wait per place in the line, so the next in line goes first. */
  stepMs: number;
  /** How long the main laptop has to answer a challenge. Must be longer than two checks. */
  challengeMs: number;
}

const TIMINGS: TeamTimings = { checkMs: 10_000, pollMs: 2000, graceMs: 6000, stepMs: 5000, challengeMs: 22_000 };

export interface TeamOptions extends Pick<AgentOptions, 'approve' | 'mcp' | 'usage' | 'taskTimeoutMs' | 'idleMs' | 'saveMs' | 'boxMs' | 'onPhone'> {
  profile: Profile;
  providers: ProviderInfo[];
  /** Folder for everything this app keeps. */
  home?: string;
  log?: (line: string) => void;
  timings?: Partial<TeamTimings>;
  hub?: Partial<Pick<HubOptions, 'graceMs' | 'offerMs' | 'jobTimeoutMs' | 'captainBudget' | 'retryMs'>>;
  /** First port to try for the relay. */
  port?: number;
  /** Folder with the built phone page, served next to the relay. */
  page?: string;
  /** For tests: the address others use for this laptop, and what the relay listens on. */
  address?: () => string;
  listen?: string;
}

export interface SavedTeam {
  team: string;
  passcode: string;
  name: string;
  remote: string;
  relay: string;
  /** This laptop ran the team last. */
  host: boolean;
  /** Only this laptop: nothing listens on the network. */
  solo?: boolean;
  /** A solo team that its person's phone may reach over the Wi-Fi. */
  wifi?: boolean;
  usedAt: number;
}

export type LinkStatus = 'online' | 'reconnecting' | 'checking' | 'unreachable' | 'no-internet' | 'taking-over';

export interface TeamStatus {
  link: LinkStatus;
  /** One sentence for a person. */
  text: string;
  /** This laptop runs the team. */
  host: boolean;
  via?: RelayKind;
  /** Why this laptop cannot take work. */
  problem?: string;
}

interface Place {
  /** Address this laptop uses. */
  local: string;
  /** Address the others use. */
  pub: string;
  via: RelayKind;
  token?: string;
  relay?: RelayHandle;
  tunnel?: Tunnel;
}

const teamsDir = (home: string) => join(home, 'teams');
const teamDir = (home: string, code: string) => join(teamsDir(home), normalizeTeamCode(code));

/** Teams this laptop was in, newest first. */
export async function savedTeams(home = crewHome()): Promise<SavedTeam[]> {
  if (!existsSync(teamsDir(home))) return [];
  const out: SavedTeam[] = [];
  for (const d of await readdir(teamsDir(home)))
    try {
      out.push(JSON.parse(await readFile(join(teamsDir(home), d, 'team.json'), 'utf8')));
    } catch {
      /* not a team folder */
    }
  return out.sort((a, b) => b.usedAt - a.usedAt);
}

export async function forgetTeam(code: string, home = crewHome()): Promise<void> {
  if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(normalizeTeamCode(code))) throw new Error('Not a team code.');
  await removeDir(teamDir(home, code));
}

/** Events: 'state', 'status', 'activity', 'message', 'log'. */
export class Team extends EventEmitter {
  agent!: Agent;
  hub?: Hub;
  status: TeamStatus = { link: 'reconnecting', text: 'Connecting', host: false };

  private place?: Place;
  private beacon?: BeaconStore;
  private t: TeamTimings;
  private home: string;
  private dir: string;
  private self: string;
  private checker?: NodeJS.Timeout;
  private checkedAt = Date.now();
  private saver?: NodeJS.Timeout;
  private recovering = false;
  private moving = false;
  private closed = false;
  private leaving = false;
  private log: (l: string) => void;

  private constructor(private o: TeamOptions, private saved: SavedTeam) {
    super();
    if (!o.profile.memberId) throw new Error('The profile has no id. Load it with loadProfile first.');
    this.self = o.profile.memberId;
    this.home = o.home ?? crewHome();
    this.dir = teamDir(this.home, saved.team);
    this.t = { ...TIMINGS, ...o.timings };
    this.log = (l) => {
      o.log?.(l);
      this.emit('log', l);
    };
  }

  /* ---------------------------------------------------------------- ways in */

  /** Start a team. Without `remote` it is a solo team with a repository on this laptop. */
  static async host(o: TeamOptions, w: { name: string; remote?: string; relay?: string; online?: boolean; alone?: boolean }): Promise<Team> {
    const code = newTeamCode();
    const home = o.home ?? crewHome();
    const remote = w.remote?.trim() || (await createLocalRemote(join(teamDir(home, code), 'project.git')));
    const team = new Team(o, { team: code, passcode: newPasscode(), name: w.name.trim() || 'My team', remote, relay: '', host: true, solo: w.alone ?? !w.remote?.trim(), usedAt: Date.now() });
    try {
      // Before the meeting point, which is a branch as well.
      await startRemote(remote, team.saved.name);
      const place: Place = w.relay ? { local: w.relay, pub: w.relay, via: 'server' } : await team.openRelay(!!w.online);
      await team.becomeHub(place, 1, '');
      await team.enter(() => team.startAgent(place.local));
    } catch (e) {
      await team.close();
      throw e;
    }
    return team;
  }

  static async join(o: TeamOptions, w: { invite: string } | { relay: string; team: string; passcode: string }): Promise<Team> {
    const i = 'invite' in w ? parseInvite(w.invite) : { relay: w.relay, team: normalizeTeamCode(w.team), pass: w.passcode };
    if (!i.pass) throw new Error('This invite has no passcode in it. Ask the owner for the passcode.');
    const team = new Team(o, { team: i.team, passcode: i.pass, name: i.team, remote: '', relay: i.relay, host: false, usedAt: Date.now() });
    try {
      await team.enter(() => team.startAgent(i.relay));
    } catch (e) {
      await team.close();
      throw e;
    }
    return team;
  }

  /** Connect, and wait until the main laptop has said welcome. */
  private async enter(connect: () => Promise<void>): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const welcome = new Promise<void>((ok, no) => {
      this.once('welcomed', ok);
      this.once('refused', (reason: string) => no(new Error(reason)));
      timer = setTimeout(() => no(new Error('The team did not answer. Ask the owner whether their app is open.')), 20_000);
    });
    try {
      await Promise.all([connect(), welcome]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Come back to a team after the app was closed. */
  static async open(o: TeamOptions, saved: SavedTeam): Promise<Team> {
    const team = new Team(o, { ...saved, usedAt: Date.now() });
    let state: TeamState | undefined;
    try {
      state = JSON.parse(await readFile(join(team.dir, 'state.json'), 'utf8'));
    } catch {
      /* never got that far */
    }
    if (!saved.remote) return Team.join(o, { relay: saved.relay, team: saved.team, passcode: saved.passcode });
    try {
      const now = await team.store().read();
      const b = now.beacon;
      if (!b || b.hub === team.self) {
        const place = state?.via === 'server' && (await reachable(state.relay)) ? { local: state.relay, pub: state.relay, via: 'server' as const, token: state.ownerToken } : await team.openRelay(state?.via === 'tunnel');
        await team.becomeHub(place, Math.max(b?.epoch ?? 0, state?.epoch ?? 0) + 1, now.sha, state);
        await team.enter(() => team.startAgent(place.local, state));
      } else {
        await team.startAgent(b.relay, state).catch(() => {
          // The main laptop may be gone as well. Keep trying, and take over if it is.
          team.agent.link.retarget(b.relay);
          void team.recover();
        });
      }
    } catch (e) {
      await team.close();
      throw e;
    }
    return team;
  }

  /* ---------------------------------------------------------------- the foreman on this laptop */

  private async startAgent(relay: string, state?: TeamState): Promise<void> {
    const { profile, providers, approve, mcp, usage, taskTimeoutMs, idleMs, saveMs, boxMs, onPhone } = this.o;
    const a = (this.agent = new Agent({ relay, team: this.saved.team, passcode: this.saved.passcode, workdir: join(this.dir, 'me'), profile, providers, approve, mcp, usage, taskTimeoutMs, idleMs, saveMs, boxMs, onPhone, issued: (id) => !!this.hub?.issued(id), state, log: this.log }));
    a.on('state', (s: TeamState) => {
      this.keep(s);
      this.emit('state', s);
    });
    a.on('welcome', (s: TeamState) => {
      this.saved = { ...this.saved, name: s.name, remote: s.remote, relay: s.relay };
      this.saveTeam();
      this.set('online', this.hub ? 'This laptop runs the team' : 'Connected');
      this.emit('welcomed');
    });
    a.on('activity', (...x) => this.emit('activity', ...x));
    a.on('message', (...x) => this.emit('message', ...x));
    a.on('log', (l: string) => this.emit('log', l));
    a.on('phones', (n: number) => this.emit('phones', n));
    a.on('problem', () => this.set(this.status.link, this.status.text));
    a.on('refused', (reason: string) => this.emit('refused', reason));
    a.on('stale', () => void this.recover());
    a.on('handover', (to: string, epoch: number) => {
      if (this.leaving) return; // on the way out: do not follow the main role
      if (to === this.self) void this.takeHandover(epoch);
      else if (this.hub) void this.awaitSuccessor();
      else setTimeout(() => void this.recover(), 1500).unref();
    });
    a.link.on('down', () => void this.recover());
    a.link.on('hub-left', () => void this.recover());
    await a.start();
  }

  private set(link: LinkStatus, text: string): void {
    this.status = { link, text, host: !!this.hub, via: this.place?.via ?? this.agent?.state?.via, problem: this.agent?.problem };
    this.emit('status', this.status);
  }

  private saveTeam(): void {
    void writeJson(join(this.dir, 'team.json'), { ...this.saved, host: !!this.hub }).catch(() => {});
  }

  /** Every laptop keeps the newest state on disk, so any of them can carry on from it. */
  private keep(_s: TeamState): void {
    this.saver ??= setTimeout(() => {
      this.saver = undefined;
      if (this.agent.state && !this.closed) void writeJson(join(this.dir, 'state.json'), this.agent.state).catch(() => {});
    }, 700);
  }

  private store(): BeaconStore {
    const remote = this.agent?.state?.remote || this.saved.remote;
    return (this.beacon ??= new BeaconStore(this.dir, remote, this.saved.team, this.saved.passcode));
  }

  /* ---------------------------------------------------------------- running the team */

  private async openRelay(online: boolean): Promise<Place> {
    const host = this.hidden ? '127.0.0.1' : (this.o.listen ?? '0.0.0.0');
    const relay = await startRelayNear(this.o.port ?? 7420, { host, page: this.o.page, log: () => {} });
    const place: Place = { local: `ws://127.0.0.1:${relay.port}`, pub: `ws://${this.address()}:${relay.port}`, via: 'lan', relay };
    if (online)
      try {
        await this.openTunnel(place);
      } catch (e) {
        this.log(`${(e as Error).message} Using the local network for now.`);
      }
    return place;
  }

  /** Nothing outside this laptop may reach the relay. */
  private get hidden(): boolean {
    return !!this.saved.solo && !this.saved.wifi;
  }

  private address = () => (this.hidden ? '127.0.0.1' : (this.o.address ?? lanAddress)());

  private async openTunnel(place: Place): Promise<void> {
    const tunnel = await startTunnel(place.relay!.port, this.log);
    place.tunnel = tunnel;
    place.pub = tunnel.url;
    place.via = 'tunnel';
    tunnel.onExit(() => {
      if (this.closed || this.place !== place) return;
      this.log('The tunnel stopped. Opening a new one');
      place.tunnel = undefined;
      place.via = 'lan';
      place.pub = `ws://${this.address()}:${place.relay!.port}`;
      void this.openTunnel(place)
        .catch((e) => this.log((e as Error).message))
        .then(() => this.publishPlace());
    });
  }

  /** Let people outside this network join. */
  async goOnline(): Promise<void> {
    if (!this.hub || !this.place?.relay) throw new Error('Only the laptop that runs the team can do that.');
    if (this.place.tunnel) return;
    await this.openTunnel(this.place);
    await this.publishPlace();
  }

  /** Let the person's phone reach a team that only this laptop could reach until now. */
  async openWifi(): Promise<void> {
    const hub = this.hub;
    if (!hub || !this.place?.relay) throw new Error('Only the laptop that runs the team can do that.');
    if (!this.hidden) return;
    if (this.moving) throw new Error('The team is moving right now. Try again in a moment.');
    this.moving = true;
    this.saved.wifi = true;
    try {
      await this.movePlace(hub, false);
    } catch (e) {
      this.saved.wifi = undefined;
      throw e;
    } finally {
      this.moving = false;
    }
  }

  /** Open a new meeting point here and take everyone along who can hear us. */
  private async movePlace(hub: Hub, online: boolean): Promise<void> {
    const old = this.place;
    const place = await this.openRelay(online);
    if (this.closed || this.hub !== hub) return this.closePlace(place);
    this.farewell(place.pub);
    this.place = place;
    this.closeSoon(old);
    hub.link.retarget(place.local);
    this.agent.link.retarget(place.local);
    await this.publishPlace();
  }

  /** Laptops find a new address in git. Phones cannot, so they are told while the old one still works. */
  private farewell(relay: string): void {
    this.hub?.link.broadcast({ type: 'moved', relay });
  }

  private closeSoon(p?: Place): void {
    setTimeout(() => this.closePlace(p), 400).unref();
  }

  private async publishPlace(): Promise<void> {
    if (!this.hub || !this.place) return;
    this.hub.via = this.place.via;
    this.hub.setPublicRelay(this.place.pub);
    this.saved.relay = this.place.pub;
    this.saveTeam();
    this.set(this.status.link, this.status.text);
    await this.check();
  }

  private closePlace(p?: Place): void {
    p?.tunnel?.close();
    void p?.relay?.close();
  }

  /** Write down that this laptop runs the team, then run it. */
  private async becomeHub(place: Place, epoch: number, sha: string, resume?: TeamState, gone?: string): Promise<boolean> {
    let won = false;
    try {
      won = await this.store().write({ epoch, hub: this.self, relay: place.pub, at: Date.now() }, sha);
      if (!won) return false;
      const hub = new Hub({
        ...this.o.hub,
        relay: place.local,
        publicRelay: place.pub,
        via: place.via,
        team: this.saved.team,
        passcode: this.saved.passcode,
        remote: resume?.remote ?? this.saved.remote,
        workdir: this.dir,
        selfKey: this.o.profile.memberKey && publicKeyOf(this.o.profile.memberKey),
        teamName: resume?.name ?? this.saved.name,
        self: this.self,
        owner: resume?.owner ?? this.self,
        ownerToken: place.token ?? resume?.ownerToken,
        epoch,
        resume,
        gone,
        history: this.agent?.history,
        stillMine: () => this.stillMine(),
        log: (l) => this.o.log?.(l),
      });
      hub.on('replaced', () => void this.replaced());
      hub.on('outdated', () => void this.check());
      hub.on('down', () => void this.relayLost(hub));
      this.hub = hub;
      this.place = place;
      await hub.start();
      this.saved.relay = place.pub;
      this.saveTeam();
      this.watch();
      return true;
    } catch (e) {
      this.hub?.close();
      this.hub = undefined;
      this.place = undefined;
      throw e;
    } finally {
      if (!this.hub) this.closePlace(place);
    }
  }

  private watch(): void {
    if (this.checker) clearInterval(this.checker);
    this.checkedAt = Date.now();
    // Never two looks at once: with a slow git server they would pile up, and merges wait behind them.
    let looking = false;
    this.checker = setInterval(() => {
      if (looking) return;
      looking = true;
      void this.check().finally(() => (looking = false));
    }, this.t.checkMs);
    this.checker.unref();
  }

  /** Main laptop: answer challenges, keep the address right, and notice when someone took over. */
  async check(): Promise<void> {
    const hub = this.hub;
    if (!hub || !this.place) return;
    if (this.place.via === 'lan' && this.place.relay) {
      const pub = `ws://${this.address()}:${this.place.relay.port}`;
      if (pub !== this.place.pub && !pub.includes('127.0.0.1')) {
        this.place.pub = pub;
        hub.setPublicRelay(pub);
        this.saved.relay = pub;
        this.saveTeam();
      }
    }
    try {
      const now = await this.store().read();
      this.checkedAt = Date.now();
      if (this.hub !== hub) return;
      const b = now.beacon;
      if (b && (b.epoch > hub.epoch || (b.epoch === hub.epoch && b.hub !== this.self))) return this.stepDown(b);
      if (!b || b.challenge || b.relay !== this.place.pub) await this.store().write({ epoch: hub.epoch, hub: this.self, relay: this.place.pub, at: Date.now() }, now.sha);
    } catch (e) {
      this.log(`Could not reach the git server: ${(e as Error).message.split('\n')[0].slice(0, 160)}`);
    }
  }

  private async stillMine(): Promise<boolean> {
    const hub = this.hub;
    if (!hub) return false;
    // The last look counts while it is too fresh for anyone to have won a challenge since.
    if (Date.now() - this.checkedAt < Math.min(this.t.checkMs, this.t.challengeMs / 3)) return true;
    let b: Beacon | undefined;
    try {
      b = (await this.store().read()).beacon;
      this.checkedAt = Date.now();
    } catch (e) {
      throw new Error(`network: ${(e as Error).message}`);
    }
    if (!b || (b.epoch === hub.epoch && b.hub === this.self)) return true;
    this.stepDown(b);
    return false;
  }

  private stepDown(b: Beacon): void {
    if (!this.hub || this.leaving) return; // who leaves must not come back as a member
    this.log('Another laptop runs the team now. This one goes on as a member');
    this.farewell(b.relay);
    this.dropHub();
    this.set('reconnecting', 'Another laptop runs the team now. Connecting to it');
    this.agent?.link.retarget(b.relay);
    this.saved.relay = b.relay;
    this.saveTeam();
    void this.recover();
  }

  /** The main role was given away: look often, so this laptop steps down the moment it is taken. */
  private async awaitSuccessor(): Promise<void> {
    const hub = this.hub;
    for (let n = 0; n < 20 && !this.closed && hub && this.hub === hub; n++) {
      await sleep(Math.min(1000, this.t.checkMs));
      if (!this.closed) await this.check();
    }
  }

  private dropHub(): void {
    this.hub?.close();
    this.hub = undefined;
    if (this.checker) clearInterval(this.checker);
    this.closeSoon(this.place);
    this.place = undefined;
  }

  /** The relay gave our seat to another hub that knows the team's token. */
  private async replaced(): Promise<void> {
    const hub = this.hub;
    for (let n = 0; n < 15 && this.hub === hub && hub; n++) {
      await this.check();
      if (this.hub !== hub) return;
      await sleep(1000);
    }
    if (this.hub !== hub || !hub || !this.place) return;
    // Nobody wrote down a takeover, so the seat is still ours.
    hub.link.retarget(this.place.local);
  }

  /** The relay this hub uses is gone. If it does not come back, open one here. */
  private async relayLost(hub: Hub): Promise<void> {
    while (this.moving && !this.closed) await sleep(100);
    if (this.closed || this.hub !== hub || hub.link.ready) return;
    this.moving = true;
    try {
      const end = Date.now() + this.t.graceMs;
      while (Date.now() < end) {
        await sleep(Math.min(500, this.t.graceMs / 4));
        if (this.closed || this.hub !== hub || hub.link.ready) return;
      }
      this.log('The meeting point is gone. This laptop opens a new one');
      await this.movePlace(hub, this.place?.via === 'tunnel');
    } catch (e) {
      this.log(`Could not open a new meeting point: ${(e as Error).message}`);
    } finally {
      this.moving = false;
    }
  }

  /* ---------------------------------------------------------------- losing the main laptop */

  /** Place in line to take over: 0 goes first. */
  private rank(s: TeamState, gone: string): number {
    const online = new Set(s.members.filter((m) => m.online).map((m) => m.id));
    const line = s.order.filter((id) => id !== gone && online.has(id));
    const i = line.indexOf(this.self);
    return i < 0 ? line.length : i;
  }

  private async recover(): Promise<void> {
    if (this.recovering || this.closed || this.leaving || this.hub || !this.agent) return;
    this.recovering = true;
    let since = Date.now();
    let challengeSeen: { sha: string; at: number } | undefined;
    let answeredAt = 0;
    if (!this.agent.connected) this.set('reconnecting', 'Lost the main laptop. Trying again');
    try {
      while (!this.closed && !this.hub) {
        await sleep(this.t.pollMs);
        if (this.closed || this.hub || this.agent.connected) return;
        const s = this.agent.state;
        if (!s?.remote && !this.saved.remote) continue;
        let now;
        try {
          now = await this.store().read();
        } catch {
          this.set('no-internet', 'No connection to the git server. Work on this laptop goes on and is sent later');
          since = Date.now();
          continue;
        }
        if (this.closed || this.hub || this.agent.connected) return;
        const b = now.beacon;
        if (b && b.hub !== this.self && b.relay !== this.agent.link.url) {
          this.set('reconnecting', 'The team moved to another laptop. Connecting to it');
          this.agent.link.retarget(b.relay);
          this.saved.relay = b.relay;
          since = Date.now();
          challengeSeen = undefined;
          continue;
        }
        if (!s) continue; // never saw the team's state, so there is nothing to carry on from
        const gone = b?.hub ?? s.hub;
        if (this.status.link === 'no-internet') this.set('reconnecting', 'Lost the main laptop. Trying again');
        if (Date.now() - since < this.t.graceMs + this.rank(s, gone) * this.t.stepMs) continue;
        if (this.agent.problem) {
          this.set('reconnecting', 'Waiting for another laptop to take over, because this one cannot push to the repository');
          continue;
        }

        // The relay itself can say that the main laptop is gone. If the relay is silent too, the
        // fault may be on our side, so ask through git first: a living main laptop will answer.
        const surely = (this.agent.link.ready && !this.agent.link.hubPresent) || !b || b.hub === this.self;
        if (!surely) {
          if (!b.challenge) {
            if (challengeSeen) {
              answeredAt = Date.now();
              challengeSeen = undefined;
            }
            if (answeredAt && Date.now() - answeredAt < this.t.challengeMs * 4) {
              this.set('unreachable', 'The main laptop is running, but this one cannot reach it. Join the same Wi-Fi, or ask the owner to press Go online');
              continue;
            }
            this.set('checking', 'Asking whether the main laptop is still there');
            await this.store().write({ ...b, challenge: { by: this.self, at: Date.now() } }, now.sha).catch(() => false);
            continue;
          }
          if (challengeSeen?.sha !== now.sha) challengeSeen = { sha: now.sha, at: Date.now() };
          this.set('checking', 'Asking whether the main laptop is still there');
          if (Date.now() - challengeSeen.at < this.t.challengeMs) continue;
        }
        if (await this.claim(now.sha, Math.max(b?.epoch ?? 0, s.epoch) + 1, gone).catch((e) => (this.log(`Could not take over: ${(e as Error).message}`), false))) return;
        since = Date.now();
      }
    } finally {
      this.recovering = false;
    }
  }

  /** Take the main role, unless someone else was faster. */
  private async claim(sha: string, epoch: number, gone?: string, handed = false): Promise<boolean> {
    const s = this.agent.state;
    if (!s || this.hub || this.moving) return false;
    this.moving = true;
    this.set('taking-over', 'This laptop is taking over the team');
    try {
      // After a handover the old meeting point closes with the old main laptop, unless it is a server.
      const same = s.via === 'server' ? this.agent.link.ready || (await reachable(s.relay)) : this.agent.link.ready && !handed;
      const place: Place = same ? { local: this.agent.link.url, pub: s.relay, via: s.via, token: s.ownerToken } : await this.openRelay(s.via === 'tunnel');
      if (!(await this.becomeHub(place, epoch, sha, s, gone))) {
        this.set('reconnecting', 'Another laptop took over. Connecting to it');
        return false;
      }
      this.log('This laptop runs the team now');
      if (this.agent.link.url !== place.local || !this.agent.link.ready) this.agent.link.retarget(place.local);
      return true;
    } finally {
      this.moving = false;
    }
  }

  private async takeHandover(epoch: number): Promise<void> {
    try {
      const now = await this.store().read();
      await this.claim(now.sha, Math.max(epoch, (now.beacon?.epoch ?? 0) + 1), undefined, true);
    } catch (e) {
      this.log(`Could not take over: ${(e as Error).message}`);
      this.set(this.agent.connected ? 'online' : 'reconnecting', 'Could not take over the team');
    }
  }

  /* ---------------------------------------------------------------- what people can do */

  get code() {
    return this.saved.team;
  }
  get passcode() {
    return this.saved.passcode;
  }
  get memberId() {
    return this.self;
  }
  get solo() {
    return !!this.saved.solo;
  }

  invite(withPasscode = true): string {
    return makeInvite(this.place?.pub ?? this.agent.state?.relay ?? this.saved.relay, this.saved.team, withPasscode ? this.saved.passcode : undefined);
  }

  command(c: CrewCommand): Promise<void> {
    return this.agent.command(c);
  }

  /** After the laptop wakes up. */
  async wake(): Promise<void> {
    if (this.hub) await this.check();
    else if (!this.agent?.connected) void this.recover();
  }

  /** Leave in good order: save work, and pass the main role on if someone is there. */
  async leave(): Promise<void> {
    this.leaving = true;
    const hub = this.hub;
    const next = hub && hub.state().order.find((id) => id !== this.self && hub.members.get(id)?.online);
    await this.agent?.leave(next ? 6000 : 3000);
    if (hub && next && this.hub === hub)
      try {
        const epoch = hub.epoch;
        await hub.command(this.self, { do: 'handover', to: next });
        this.agent.close();
        for (let n = 0; n < 48; n++) {
          await sleep(250);
          const b = (await this.store().read()).beacon;
          if (!b || b.epoch <= epoch) continue;
          this.farewell(b.relay);
          await sleep(300);
          break;
        }
      } catch (e) {
        this.log(`Could not pass the main role on: ${(e as Error).message}`);
      }
    await this.close();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.saver) clearTimeout(this.saver);
    const last = this.hub?.state() ?? this.agent?.state; // the hub knows best
    if (last?.members.length) await writeJson(join(this.dir, 'state.json'), last).catch(() => {});
    if (this.checker) clearInterval(this.checker);
    this.agent?.close();
    this.hub?.close();
    this.closePlace(this.place);
  }

  /** Vanish without a goodbye, as when the battery dies. For tests. */
  cut(): void {
    this.closed = true;
    if (this.checker) clearInterval(this.checker);
    this.agent?.cut();
    this.hub?.cut();
    this.closePlace(this.place);
  }
}
