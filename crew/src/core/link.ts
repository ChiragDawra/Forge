// Client side of the relay: one link for the hub, one for each member. Both reconnect by
// themselves, notice dead connections, and can be pointed at another relay.
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import { deriveKeys, open, seal, type AgentToHub, type HubToAgent, type RelayIn, type RelayOut, type TeamKeys } from './protocol.js';
import { lookup } from './lookup.js';

export const heartbeatMs = () => Number(process.env.CREW_HEARTBEAT_MS ?? 10_000);
const MAX_PAYLOAD = 4 * 1024 * 1024;

export class RelayError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

/** How long an address may take to answer, and then to accept our introduction. */
const DIAL_MS = 8000;
const INTRO_MS = 6000;
/** Direct addresses go first: they are faster, and work without internet. */
const HEAD_START_MS = 200;
const AGAIN_MS = 700;
/** One lost packet must not cost the whole waiting time: after this long another attempt starts next to the silent one. */
const SILENT_MS = 2000;
const AT_ONCE = 3;

/** Events: 'up', 'down', 'replaced'. */
abstract class RelayLink extends EventEmitter {
  protected ws?: WebSocket;
  protected keys: TeamKeys;
  private closed = false;
  private tries = 0;
  private retry?: NodeJS.Timeout;
  /** Counts the attempts. Whatever belongs to an older one is thrown away. */
  private round = 0;
  /** Connections on trial: the first that opens stays. */
  private trials = new Set<WebSocket>();
  /** Addresses that refused us: somebody else's team can sit at the same private address in another network. */
  private wrong = new Set<string>();
  private lastHeard = 0;
  /** The last try ended with a no, not with silence. */
  private refused = false;
  /** Every address of the team. All are tried at once. */
  ways: string[];
  /** Connected and accepted by the relay. */
  ready = false;

  /** `url` is the address in use, or the last one that was. */
  constructor(public url: string, readonly team: string, passcode: string, also: string[] = []) {
    super();
    this.ways = [...new Set([url, ...also])];
    this.keys = deriveKeys(team, passcode);
  }

  protected abstract hello(): RelayIn;
  /** Return true once the relay accepted us. */
  protected abstract onFrame(m: RelayOut): boolean;

  /** First connection. Rejects if no address can be reached or all refuse. */
  async open(): Promise<void> {
    this.closed = false;
    this.wrong.clear();
    let refused: unknown;
    for (;;)
      try {
        return await this.connect();
      } catch (e) {
        if (e instanceof RelayError && e.code !== 'unreachable') refused ??= e;
        if (this.closed || !this.othersLeft) throw refused ?? e;
      }
  }

  /** Some addresses refused us, and there are more to try. */
  private get othersLeft(): boolean {
    return this.wrong.size > 0 && this.ways.some((w) => !this.wrong.has(w));
  }

  private async connect(): Promise<void> {
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    const round = ++this.round;
    const left = this.ways.filter((w) => !this.wrong.has(w));
    if (!left.length) this.wrong.clear();
    const { ws, url } = await this.dial(left.length ? left : this.ways).catch((e) => {
      if (round === this.round) {
        this.wrong.clear();
        this.refused = false;
      }
      throw e;
    });
    if (this.closed || round !== this.round) {
      ws.terminate();
      throw new RelayError('Stopped.', 'stopped');
    }
    this.url = url;
    await this.talk(ws, url);
  }

  /**
   * Try all addresses at once, so a dead one costs no time. Direct ones start a little earlier and win where they
   * work. An address that says no quickly is asked again while another one still keeps us waiting, and one that
   * says nothing is asked again next to the first attempt.
   */
  private dial(ways: string[]): Promise<{ ws: WebSocket; url: string }> {
    this.stopTrials();
    return new Promise((resolve, reject) => {
      /** Attempts under way for each address. 0: it starts in a moment. */
      const running = new Map(ways.map((w) => [w, 0]));
      const mine = new Set<WebSocket>();
      const timers = new Set<NodeJS.Timeout>();
      let first: Error | undefined;
      let done = false;
      const after = (ms: number, fn: () => void) => {
        const t = setTimeout(() => (timers.delete(t), fn()), ms);
        timers.add(t);
      };
      const end = () => {
        done = true;
        timers.forEach(clearTimeout);
        for (const other of mine) other.terminate();
      };
      const failed = (url: string, why?: string) => {
        const left = (running.get(url) ?? 1) - 1;
        if (left > 0) running.set(url, left);
        else running.delete(url);
        if (done || left > 0) return;
        first ??= new RelayError(`Could not connect to ${url}: ${why || 'no answer'}`, 'unreachable');
        if (running.size) return after(AGAIN_MS, () => start(url));
        end();
        reject(first);
      };
      const start = (url: string) => {
        const n = (running.get(url) ?? 0) + 1;
        running.set(url, n);
        if (n < AT_ONCE) after(SILENT_MS, () => running.get(url) === n && start(url));
        let ws: WebSocket;
        try {
          // The Worker finds the team's room by this header before it reads anything.
          ws = new WebSocket(url, { maxPayload: MAX_PAYLOAD, handshakeTimeout: DIAL_MS, headers: { 'x-crew-team': this.team }, lookup });
        } catch (e) {
          return failed(url, (e as Error).message);
        }
        this.trials.add(ws);
        mine.add(ws);
        const limit = setTimeout(() => ws.terminate(), DIAL_MS + 2000); // looking up the name takes time as well
        let why: string | undefined;
        const over = () => {
          clearTimeout(limit);
          this.trials.delete(ws);
          mine.delete(ws);
        };
        const closed = () => (over(), failed(url, why));
        ws.on('error', (e) => (why ??= e.message));
        ws.on('close', closed);
        ws.on('open', () => {
          over();
          if (done) return ws.terminate();
          ws.off('close', closed);
          end();
          resolve({ ws, url });
        });
      };
      const direct = ways.filter((w) => w.startsWith('ws:'));
      const wide = ways.filter((w) => !direct.includes(w));
      if (direct.length && wide.length) after(HEAD_START_MS, () => wide.forEach(start));
      else wide.forEach(start);
      direct.forEach(start);
    });
  }

  private stopTrials(): void {
    for (const ws of this.trials) ws.terminate();
    this.trials.clear();
  }

  /** Introduce ourselves on an open connection, and listen until it closes. */
  private talk(ws: WebSocket, url: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.ws = ws;
      this.lastHeard = Date.now();
      const beat = setInterval(() => {
        if (Date.now() - this.lastHeard > heartbeatMs() * 2.5) return ws.terminate();
        if (ws.readyState === WebSocket.OPEN) ws.send('ping');
      }, heartbeatMs());
      // Something that opens but does not talk like a relay must not hold us up.
      const intro = setTimeout(() => (this.wrong.add(url), ws.terminate()), INTRO_MS);
      ws.on('message', (raw) => {
        if (this.ws !== ws) return;
        this.lastHeard = Date.now();
        const text = raw.toString();
        if (text === 'pong') return;
        let m: RelayOut;
        try {
          m = JSON.parse(text);
        } catch {
          return;
        }
        if (m.t === 'error') {
          const e = new RelayError(m.message, m.code);
          this.wrong.add(url);
          this.refused = true;
          reject(e);
          return ws.close();
        }
        if (this.onFrame(m) && !this.ready) {
          clearTimeout(intro);
          this.ready = true;
          this.tries = 0;
          this.refused = false;
          this.wrong.clear();
          resolve();
          this.emit('up');
        }
      });
      ws.on('close', (code) => {
        clearInterval(beat);
        clearTimeout(intro);
        reject(new RelayError(`${url} closed the connection.`, 'unreachable'));
        if (this.ws !== ws) return; // an older connection, already replaced
        this.ws = undefined;
        const was = this.ready;
        this.ready = false;
        if (this.closed) return;
        if (code === 4000) {
          this.closed = true;
          this.emit('replaced');
          return;
        }
        if (was) {
          this.scheduleRetry();
          this.emit('down');
        }
      });
      ws.send(JSON.stringify(this.hello()));
    });
  }

  /** Try now, and again until it works. */
  private keepTrying(): void {
    const tried = this.connect();
    const round = this.round;
    tried.catch(() => {
      if (round === this.round) this.scheduleRetry();
    });
  }

  private scheduleRetry(): void {
    if (this.closed || this.retry) return;
    // An address that belongs to somebody else is no reason to wait before trying the others.
    // Who was refused by everybody asks less and less often. Who hears nothing keeps asking.
    const most = this.refused ? 60_000 : 4000;
    const wait = this.othersLeft ? 50 : Math.min(most, 400 * 2 ** Math.min(this.tries, 8)) * (0.75 + Math.random() * 0.5);
    this.tries++;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.keepTrying();
    }, wait);
  }

  /** The addresses of the team changed. The connection stays; the next one is made to the new ones. */
  know(ways: string[]): void {
    this.ways = [...new Set([...ways, this.url])];
  }

  /** Move to another relay and keep trying until it answers. */
  retarget(url: string, also: string[] = []): void {
    this.url = url;
    this.ways = [...new Set([url, ...also])];
    this.wrong.clear();
    this.closed = false;
    this.tries = 0;
    const old = this.ws;
    this.ws = undefined;
    if (this.ready) {
      this.ready = false;
      this.emit('down');
    }
    old?.terminate();
    this.keepTrying();
  }

  /** The network changed or the laptop woke up: find out now whether the connection still lives. */
  nudge(waitMs = 4000): void {
    if (this.closed) return;
    if (this.retry) {
      this.tries = 0;
      return this.keepTrying();
    }
    const ws = this.ws;
    if (ws?.readyState !== WebSocket.OPEN) return;
    const silent = setTimeout(() => this.ws === ws && ws.terminate(), waitMs);
    ws.once('message', () => clearTimeout(silent));
    ws.once('close', () => clearTimeout(silent));
    ws.send('ping');
  }

  protected sendRaw(m: RelayIn): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN || !this.ready) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  close(): void {
    this.stop();
    this.ws?.close();
  }

  /** Drop the connection without a goodbye, as a sleeping laptop would. For tests. */
  cut(): void {
    this.stop();
    this.ws?.terminate();
  }

  private stop(): void {
    this.closed = true;
    this.ready = false;
    this.round++;
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    this.stopTrials();
  }
}

/** Adds events: 'join' (peer, name), 'leave' (peer), 'message' (peer, AgentToHub). */
export class HubLink extends RelayLink {
  ownerToken?: string;

  constructor(url: string, team: string, passcode: string, ownerToken?: string) {
    super(url, team, passcode);
    this.ownerToken = ownerToken;
  }

  protected hello(): RelayIn {
    return { t: 'create', team: this.team, verifier: this.keys.verifier, ownerToken: this.ownerToken };
  }

  protected onFrame(m: RelayOut): boolean {
    if (m.t === 'created') {
      this.ownerToken = m.ownerToken;
      return true;
    }
    if (m.t === 'peer-join') this.emit('join', m.id, m.name);
    else if (m.t === 'peer-leave') this.emit('leave', m.id);
    else if (m.t === 'msg') {
      let body: AgentToHub;
      try {
        body = open<AgentToHub>(this.keys.enc, m.data);
      } catch {
        return false; // wrong key or tampered: ignore it
      }
      this.emit('message', m.from, body);
    }
    return false;
  }

  send(to: string, msg: HubToAgent): boolean {
    return this.sendRaw({ t: 'msg', to, data: seal(this.keys.enc, msg) });
  }

  broadcast(msg: HubToAgent): boolean {
    return this.send('*', msg);
  }
}

/**
 * The main laptop's two seats: at the relay it runs itself (near), and at the meeting server (far) while the
 * team is online. The others come in through either, and may change from one to the other at any time.
 * Events: those of HubLink. 'leave' says whether it was our own seat that broke. 'down' is only about the near one.
 */
export class HubLinks extends EventEmitter {
  readonly near: HubLink;
  far?: HubLink;
  /** The seat each person came in through. */
  private seats = new Map<string, HubLink>();
  private farDown = false;

  constructor(url: string, readonly team: string, private passcode: string, ownerToken?: string) {
    super();
    this.near = this.wire(new HubLink(url, team, passcode, ownerToken));
  }

  private wire(link: HubLink): HubLink {
    const current = () => link === this.near || link === this.far;
    link.on('join', (peer: string, name: string) => {
      if (!current()) return;
      this.seats.set(peer, link);
      this.emit('join', peer, name);
    });
    link.on('leave', (peer: string) => {
      this.seats.delete(peer);
      if (current()) this.emit('leave', peer);
    });
    link.on('message', (peer: string, m: AgentToHub) => {
      if (!current()) return;
      this.seats.set(peer, link);
      this.emit('message', peer, m);
    });
    link.on('replaced', () => current() && this.emit('replaced'));
    link.on('up', () => {
      if (link === this.far) this.farDown = false;
      if (current()) this.emit('up');
    });
    link.on('down', () => {
      if (link === this.far) this.farDown = true;
      this.empty(link);
      if (link === this.near) this.emit('down');
    });
    return link;
  }

  /** Everybody who came in through this seat is gone. */
  private empty(link: HubLink): void {
    for (const [peer, at] of this.seats)
      if (at === link) {
        this.seats.delete(peer);
        this.emit('leave', peer, true);
      }
  }

  get ownerToken(): string | undefined {
    return this.near.ownerToken;
  }
  get ready(): boolean {
    return this.near.ready || !!this.far?.ready;
  }
  /** Both seats stand, so whoever is missing is really missing. */
  get sees(): boolean {
    return this.near.ready && !this.farDown;
  }

  open(): Promise<void> {
    return this.near.open();
  }

  /** Take a seat at the meeting server too. The caller opens it. */
  addFar(url: string): HubLink {
    if (this.far) this.dropFar(this.far);
    return (this.far = this.wire(new HubLink(url, this.team, this.passcode, this.ownerToken)));
  }

  dropFar(link: HubLink): void {
    link.close();
    if (this.far !== link) return;
    this.empty(link);
    this.far = undefined;
    this.farDown = false;
  }

  send(to: string, msg: HubToAgent): boolean {
    return (this.seats.get(to) ?? this.near).send(to, msg);
  }

  broadcast(msg: HubToAgent): boolean {
    // Nothing goes to the meeting server while nobody listens there.
    const far = this.far && [...this.seats.values()].includes(this.far) && this.far.broadcast(msg);
    return this.near.broadcast(msg) || !!far;
  }

  retarget(url: string): void {
    this.near.retarget(url);
  }

  /** A seat was taken by another laptop that does not run the team. */
  retake(): void {
    if (!this.near.ready) this.near.retarget(this.near.url);
    if (this.far && !this.far.ready) this.far.retarget(this.far.url);
  }

  nudge(): void {
    this.far?.nudge();
  }

  close(): void {
    this.near.close();
    this.far?.close();
  }

  cut(): void {
    this.near.cut();
    this.far?.cut();
  }
}

/** Adds events: 'message' (HubToAgent), 'hub-left', 'hub-back'. */
export class AgentLink extends RelayLink {
  id = '';
  /** The relay has a hub for this team right now. */
  hubPresent = false;

  constructor(url: string, team: string, passcode: string, private name: string, also: string[] = []) {
    super(url, team, passcode, also);
  }

  /** The way in use goes over the internet, so small talk is kept shorter. */
  get far(): boolean {
    return this.url.startsWith('wss:');
  }

  protected hello(): RelayIn {
    return { t: 'join', team: this.team, auth: this.keys.auth, name: this.name };
  }

  protected onFrame(m: RelayOut): boolean {
    if (m.t === 'joined') {
      this.id = m.id;
      this.hubPresent = m.hub !== false;
      return true;
    }
    if (m.t === 'hub-left') {
      this.hubPresent = false;
      this.emit('hub-left');
    } else if (m.t === 'hub-back') {
      this.hubPresent = true;
      this.emit('hub-back');
    } else if (m.t === 'msg') {
      let body: HubToAgent;
      try {
        body = open<HubToAgent>(this.keys.enc, m.data);
      } catch {
        return false;
      }
      this.emit('message', body);
    }
    return false;
  }

  send(msg: AgentToHub): boolean {
    return this.hubPresent && this.sendRaw({ t: 'msg', data: seal(this.keys.enc, msg) });
  }
}
