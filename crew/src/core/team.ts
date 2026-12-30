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
import { RelayError } from './link.js';
import { isDirect, lanAddress, lanAddresses, reachable, sleep, whySilent } from './net.js';
import { meetingServer, startOnline, takeSeat, type OnlineEvents } from './online.js';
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
  /** Wait before the next try to go online. Doubles each time. */
  againMs: number;
  /** How often to see whether the laptop changed its network or slept. */
  lookMs: number;
}

const TIMINGS: TeamTimings = { checkMs: 10_000, pollMs: 2000, graceMs: 6000, stepMs: 5000, challengeMs: 22_000, againMs: 5000, lookMs: 2000 };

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
  tunnel?: typeof startTunnel;
  /** Address of the shared meeting server, "" for none. */
  meeting?: string;
  /** How long joining keeps trying before it gives up. */
  joinMs?: number;
}

export interface SavedTeam {
  team: string;
  passcode: string;
  name: string;
  remote: string;
  relay: string;
  also?: string[];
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
  /** Address the others use. The direct ones on the same network come on top, see `ways`. */
  pub: string;
  via: RelayKind;
  token?: string;
  relay?: RelayHandle;
  tunnel?: Tunnel;
  /** It shall have an address that works from anywhere, and tries until it has. */
  wants?: boolean;
  internet?: TeamState['internet'];
  /** Failed tries in a row. */
  tries?: number;
  again?: NodeJS.Timeout;
  closed?: boolean;
}

const teamsDir = (home: string) => join(home, 'teams');
const teamDir = (home: string, code: string) => join(teamsDir(home), normalizeTeamCode(code));

/** A team that was online, or on its way there, goes online again wherever it opens next. */
const isOnline = (s?: TeamState) => s?.via === 'tunnel' || !!s?.internet?.since;

/** All addresses of the main laptop, the one for everybody first. */
const waysTo = (x: { relay: string; also?: string[] }): string[] => [x.relay, ...(x.also ?? [])];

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
  private looker?: NodeJS.Timeout;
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
      await team.enter(() => team.startAgent([place.local]));
    } catch (e) {
      await team.close();
      throw e;
    }
    return team;
  }

  static async join(o: TeamOptions, w: { invite: string } | { relay: string; also?: string[]; team: string; passcode: string }): Promise<Team> {
    const i = 'invite' in w ? parseInvite(w.invite) : { relay: w.relay, also: w.also, team: normalizeTeamCode(w.team), pass: w.passcode };
    if (!i.pass) throw new Error('This invite has no passcode in it. Ask the owner for the passcode.');
    // Every address is tried at once, and again for a while: one slow moment must not end the join.
    const ways = [...new Set([i.relay, ...(i.also ?? [])])];
    const until = Date.now() + (o.joinMs ?? 20_000);
    for (let refusals = 0; ; await sleep(1000)) {
      const team = new Team(o, { team: i.team, passcode: i.pass, name: i.team, remote: '', relay: i.relay, also: i.also, host: false, usedAt: Date.now() });
      try {
        await team.enter(() => team.startAgent(ways));
        return team;
      } catch (e) {
        await team.close();
        if (!(e instanceof RelayError)) throw e; // the main laptop itself said no, or nothing
        const silent = e.code === 'unreachable';
        // A refusal can come from somebody else's team at the same private address, while the right one is slow.
        if (Date.now() < until && (silent || (e.code === 'bad-join' && ways.length > 1 && !refusals++))) continue;
        // The meeting server only knows teams that are online. Then the silent direct address is what matters.
        const direct = isDirect(i.relay) && (silent || !(await reachable(i.relay, 2000)));
        const why = silent || direct ? whySilent(i.relay, (o.address ?? lanAddress)()) : undefined;
        throw why ? new Error(why) : e;
      }
    }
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
    if (!saved.remote) return Team.join(o, { relay: saved.relay, also: saved.also, team: saved.team, passcode: saved.passcode });
    try {
      const now = await team.store().read();
      const b = now.beacon;
      if (!b || b.hub === team.self) {
        const place = state?.via === 'server' && (await reachable(state.relay)) ? { local: state.relay, pub: state.relay, via: 'server' as const, token: state.ownerToken } : await team.openRelay(isOnline(state));
        await team.becomeHub(place, Math.max(b?.epoch ?? 0, state?.epoch ?? 0) + 1, now.sha, state);
        await team.enter(() => team.startAgent([place.local], state));
      } else {
        await team.startAgent(waysTo(b), state).catch(() => {
          // The main laptop may be gone as well. Keep trying, and take over if it is.
          team.follow(b);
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

  private async startAgent([relay, ...also]: string[], state?: TeamState): Promise<void> {
    const { profile, providers, approve, mcp, usage, taskTimeoutMs, idleMs, saveMs, boxMs, onPhone } = this.o;
    const a = (this.agent = new Agent({ relay, also, team: this.saved.team, passcode: this.saved.passcode, workdir: join(this.dir, 'me'), profile, providers, approve, mcp, usage, taskTimeoutMs, idleMs, saveMs, boxMs, onPhone, issued: (id) => !!this.hub?.issued(id), state, log: this.log }));
    a.on('state', (s: TeamState) => {
      this.keep(s);
      if (!this.hub) a.link.know(waysTo(s));
      this.emit('state', s);
    });
    a.on('welcome', (s: TeamState) => {
      this.saved = { ...this.saved, name: s.name, remote: s.remote, relay: s.relay, also: s.also };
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
    this.look();
    await a.start();
  }

  /** Go to the main laptop that the beacon names. */
  private follow(b: Beacon): void {
    this.agent.link.retarget(b.relay, b.also);
    Object.assign(this.saved, { relay: b.relay, also: b.also });
  }

  /** Another Wi-Fi, a cable, or a lid that was closed: a dead connection looks alive for a while, so ask at once. */
  private look(): void {
    if (this.looker) return;
    const nets = () => (this.o.address ? this.o.address() : [lanAddress(), ...lanAddresses()].join());
    let last = nets();
    let at = Date.now();
    this.looker = setInterval(() => {
      const slept = Date.now() - at > this.t.lookMs + 10_000;
      at = Date.now();
      const now = nets();
      if (now === last && !slept) return;
      last = now;
      this.log(slept ? 'This laptop was asleep' : 'This laptop changed its network');
      void this.wake();
    }, this.t.lookMs);
    this.looker.unref();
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

  /** With `online` it gets an internet address as soon as there is one. The team does not wait for it. */
  private async openRelay(online: boolean): Promise<Place> {
    const host = this.hidden ? '127.0.0.1' : (this.o.listen ?? '0.0.0.0');
    const relay = await startRelayNear(this.o.port ?? 7420, { host, page: this.o.page, log: () => {} });
    return { local: `ws://127.0.0.1:${relay.port}`, pub: `ws://${this.address()}:${relay.port}`, via: 'lan', relay, wants: online, internet: online ? { since: Date.now() } : undefined };
  }

  /** Nothing outside this laptop may reach the relay. */
  private get hidden(): boolean {
    return !!this.saved.solo && !this.saved.wifi;
  }

  private get meeting(): string {
    return this.o.meeting ?? meetingServer();
  }

  /** The other addresses of this laptop: the direct ones for the same network, and the meeting server when a seat there is coming. */
  private also(p: Place): string[] {
    if (!p.relay || this.hidden) return [];
    const ips = this.o.address ? [this.o.address()] : lanAddresses();
    const ways = ips.slice(0, 3).map((ip) => `ws://${ip}:${p.relay!.port}`);
    if (this.meeting && p.wants && p.via === 'lan' && !p.internet?.failed) ways.push(this.meeting);
    return [...new Set(ways)].filter((w) => w !== p.pub);
  }

  private address = () => (this.hidden ? '127.0.0.1' : (this.o.address ?? lanAddress)());

  /**
   * The meeting server is there at once. Without it Cloudflare makes a new address, which takes seconds and at
   * busy times many minutes. The team stays where it is until then. Resolves when an address is on its way.
   */
  private openTunnel(place: Place): Promise<void> {
    if (!place.tunnel) {
      clearTimeout(place.again);
      place.internet = { ...place.internet, since: place.internet?.since ?? Date.now() };
      const on: OnlineEvents = {
        online: (url) => {
          if (place.tunnel !== tunnel || this.place !== place) return;
          Object.assign(place, { pub: url, via: 'tunnel', internet: undefined, tries: 0 });
          this.log(`The team is online at ${url}`);
          void this.publishPlace();
        },
        lost: (why, missing) => place.tunnel === tunnel && this.tunnelLost(place, why, missing),
      };
      const own = (e: OnlineEvents) => (this.o.tunnel ?? startTunnel)(place.relay!.port, { ...e, log: this.log });
      const links = this.hub!.link;
      const tunnel: Tunnel = this.meeting ? startOnline(on, (e) => takeSeat(links, this.meeting, e), own) : own(on);
      place.tunnel = tunnel;
      this.showInternet();
    }
    return place.tunnel.started;
  }

  private tunnelLost(place: Place, why: string, missing: boolean): void {
    place.tunnel = undefined;
    if (this.closed || place.closed || this.place !== place) return;
    this.log(why);
    const was = place.via;
    place.via = 'lan';
    place.pub = `ws://${this.address()}:${place.relay!.port}`;
    if (place.wants && !missing) {
      place.internet = { since: place.internet?.since ?? Date.now(), failed: why };
      const n = place.tries ?? 0;
      place.tries = n + 1;
      place.again = setTimeout(() => void this.openTunnel(place).catch(() => {}), Math.min(this.t.againMs * 2 ** n, 5 * 60_000));
      place.again.unref();
    } else place.internet = place.wants ? { failed: why } : undefined;
    // The others may be able to reach this laptop in the same network, so they get that address meanwhile.
    if (was === 'tunnel') void this.publishPlace();
    else this.showInternet();
  }

  private showInternet(): void {
    if (this.hub && this.place) this.hub.setInternet(this.place.internet);
  }

  /** Let people outside this network join. Resolves when the address is on its way; `state.internet` tells the rest. */
  async goOnline(): Promise<void> {
    const place = this.place;
    if (!this.hub || !place?.relay) throw new Error('Only the laptop that runs the team can do that.');
    await this.openTunnel(place);
    place.wants = true;
    void this.check(); // tells laptops that cannot reach this one that an address is on its way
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
      await this.movePlace(hub, !!this.place.wants);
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
    // Whoever came through the meeting server finds this laptop there again.
    if (!this.meeting || old?.pub !== this.meeting) this.farewell(place.pub);
    this.place = place;
    this.closeSoon(old);
    hub.link.retarget(place.local);
    this.agent.link.retarget(place.local);
    if (place.wants) void this.openTunnel(place).catch(() => {});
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
    this.hub.internet = this.place.internet;
    this.announce(this.hub, this.place);
    this.set(this.status.link, this.status.text);
    await this.check();
  }

  /** Tell the team its addresses. */
  private announce(hub: Hub, place: Place): void {
    const also = this.also(place);
    hub.setPublicRelay(place.pub, also);
    Object.assign(this.saved, { relay: place.pub, also });
    this.saveTeam();
  }

  private closePlace(p?: Place): void {
    if (!p) return;
    p.closed = true;
    clearTimeout(p.again);
    p.tunnel?.close();
    void p.relay?.close();
  }

  /** What the others find in git. */
  private note = (place: Place, epoch: number): Beacon => ({ epoch, hub: this.self, relay: place.pub, also: this.also(place), ...(place.internet?.since ? { soon: true } : {}), at: Date.now() });

  /** Write down that this laptop runs the team, then run it. */
  private async becomeHub(place: Place, epoch: number, sha: string, resume?: TeamState, gone?: string): Promise<boolean> {
    let won = false;
    try {
      won = await this.store().write(this.note(place, epoch), sha);
      if (!won) return false;
      const hub = new Hub({
        ...this.o.hub,
        relay: place.local,
        publicRelay: place.pub,
        also: this.also(place),
        via: place.via,
        internet: place.internet,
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
      if (place.wants) void this.openTunnel(place).catch(() => {});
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

  /**
   * Main laptop: answer challenges, keep the addresses right, and notice when someone took over.
   * True when git says that this laptop still runs the team.
   */
  async check(): Promise<boolean> {
    const hub = this.hub;
    const place = this.place;
    if (!hub || !place) return false;
    if (place.via === 'lan' && place.relay) {
      const pub = `ws://${this.address()}:${place.relay.port}`;
      if (!pub.includes('127.0.0.1')) place.pub = pub;
    }
    if (place.pub !== hub.publicRelay || String(this.also(place)) !== String(hub.also)) this.announce(hub, place);
    try {
      const now = await this.store().read();
      this.checkedAt = Date.now();
      if (this.hub !== hub) return false;
      const b = now.beacon;
      if (b && (b.epoch > hub.epoch || (b.epoch === hub.epoch && b.hub !== this.self))) {
        this.stepDown(b);
        return false;
      }
      const note = this.note(this.place!, hub.epoch);
      if (!b || b.challenge || String(waysTo(b)) !== String(waysTo(note)) || !!b.soon !== !!note.soon) return await this.store().write(note, now.sha);
      return true;
    } catch (e) {
      this.log(`Could not reach the git server: ${(e as Error).message.split('\n')[0].slice(0, 160)}`);
      return false;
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
    this.follow(b);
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
    // A takeover is written down before the seat is taken. If git names this laptop, the seat is still ours.
    for (let n = 0; n < 15 && this.hub === hub && hub; n++) {
      if (await this.check()) break;
      if (this.hub !== hub) return;
      await sleep(1000);
    }
    if (this.hub === hub) hub?.link.retake();
  }

  /** The relay this hub uses is gone. If it does not come back, open one here. */
  private async relayLost(hub: Hub): Promise<void> {
    while (this.moving && !this.closed) await sleep(100);
    if (this.closed || this.hub !== hub || hub.link.near.ready) return;
    this.moving = true;
    try {
      const end = Date.now() + this.t.graceMs;
      while (Date.now() < end) {
        await sleep(Math.min(500, this.t.graceMs / 4));
        if (this.closed || this.hub !== hub || hub.link.near.ready) return;
      }
      this.log('The meeting point is gone. This laptop opens a new one');
      await this.movePlace(hub, !!this.place?.wants || this.place?.via === 'tunnel');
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

  /** The link tries all addresses of this note, and does not wait at one that is no longer among them. */
  private knows(b: Beacon): boolean {
    const link = this.agent.link;
    const ways = waysTo(b);
    return ways.every((w) => link.ways.includes(w)) && (!link.ready || ways.includes(link.url));
  }

  private async recover(): Promise<void> {
    if (this.recovering || this.closed || this.leaving || this.hub || !this.agent) return;
    this.recovering = true;
    let since = Date.now();
    let challengeSeen: { sha: string; at: number } | undefined;
    let answeredAt = 0;
    let epoch = 0;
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
        // With a meeting server another laptop can take over at the same address.
        const moved = !!b && !!s && b.epoch > Math.max(epoch, s.epoch);
        if (b && b.hub !== this.self && (moved || !this.knows(b))) {
          epoch = b.epoch;
          this.set('reconnecting', b.hub === s?.hub ? 'The main laptop has a new address. Connecting to it' : 'The team moved to another laptop. Connecting to it');
          if (this.knows(b)) this.agent.link.nudge();
          else this.follow(b);
          answeredAt = 0;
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

        // The relay itself can say that the main laptop is gone. If the relay is silent too, or the main laptop
        // has other ways to be reached, ask through git first: a living main laptop will answer.
        const surely = (this.agent.link.ready && !this.agent.link.hubPresent && !b?.also?.length) || !b || b.hub === this.self;
        if (!surely) {
          if (!b.challenge) {
            if (challengeSeen) {
              answeredAt = Date.now();
              challengeSeen = undefined;
            }
            if (answeredAt && Date.now() - answeredAt < this.t.challengeMs * 4) {
              this.set('unreachable', b.soon ? 'The main laptop is waiting for its internet address, which can take some minutes. This one connects as soon as it is there' : 'The main laptop is running, but this one cannot reach it. Join the same Wi-Fi, or ask the owner to press Go online');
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
      const same = s.via === 'server' ? this.agent.link.ready || (await reachable(s.relay)) : s.via === 'lan' && this.agent.link.ready && !handed;
      const place: Place = same ? { local: this.agent.link.url, pub: s.relay, via: s.via, token: s.ownerToken } : await this.openRelay(isOnline(s));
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
    const s = this.agent.state;
    const [relay, ...also] = this.place ? [this.place.pub, ...this.also(this.place)] : s ? waysTo(s) : [this.saved.relay, ...(this.saved.also ?? [])];
    // With the meeting server in it, a link sent before "Go online" was pressed works afterwards as well.
    if (this.meeting && !this.hidden && (this.place ?? s)?.via === 'lan') also.push(this.meeting);
    return makeInvite(relay, this.saved.team, withPasscode ? this.saved.passcode : undefined, also);
  }

  command(c: CrewCommand): Promise<void> {
    return this.agent.command(c);
  }

  /** After the laptop wakes up, or finds itself in another network. */
  async wake(): Promise<void> {
    this.agent?.link.nudge();
    this.hub?.link.nudge();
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
    if (this.looker) clearInterval(this.looker);
    this.agent?.close();
    this.hub?.close();
    this.closePlace(this.place);
  }

  /** Vanish without a goodbye, as when the battery dies. For tests. */
  cut(): void {
    this.closed = true;
    if (this.checker) clearInterval(this.checker);
    if (this.looker) clearInterval(this.looker);
    this.agent?.cut();
    this.hub?.cut();
    this.closePlace(this.place);
  }
}
