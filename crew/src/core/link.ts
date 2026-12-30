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

/** Events: 'up', 'down', 'refused' (RelayError), 'replaced'. */
abstract class RelayLink extends EventEmitter {
  protected ws?: WebSocket;
  protected keys: TeamKeys;
  private closed = false;
  private tries = 0;
  private retry?: NodeJS.Timeout;
  /** Connected and accepted by the relay. */
  ready = false;

  constructor(public url: string, readonly team: string, passcode: string) {
    super();
    this.keys = deriveKeys(team, passcode);
  }

  protected abstract hello(): RelayIn;
  /** Return true once the relay accepted us. */
  protected abstract onFrame(m: RelayOut): boolean;

  /** First connection. Rejects if the relay cannot be reached or refuses. */
  async open(): Promise<void> {
    this.closed = false;
    await this.connect();
  }

  private connect(): Promise<void> {
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (e: Error) => {
        if (settled) return;
        settled = true;
        reject(e);
      };
      let ws: WebSocket;
      try {
        // The Worker finds the team's room by this header before it reads anything.
        ws = new WebSocket(this.url, { maxPayload: MAX_PAYLOAD, handshakeTimeout: 8000, headers: { 'x-crew-team': this.team }, lookup });
      } catch (e) {
        return fail(e as Error);
      }
      this.ws = ws;
      let lastHeard = Date.now();
      const beat = setInterval(() => {
        if (Date.now() - lastHeard > heartbeatMs() * 2.5) return ws.terminate();
        if (ws.readyState === WebSocket.OPEN) ws.send('ping');
      }, heartbeatMs());
      ws.on('open', () => {
        lastHeard = Date.now();
        ws.send(JSON.stringify(this.hello()));
      });
      ws.on('message', (raw) => {
        lastHeard = Date.now();
        const text = raw.toString();
        if (text === 'pong') return;
        let m: RelayOut;
        try {
          m = JSON.parse(text);
        } catch {
          return;
        }
        if (m.t === 'error') {
          fail(new RelayError(m.message, m.code));
          this.emit('refused', new RelayError(m.message, m.code));
          return ws.close();
        }
        if (this.onFrame(m) && !this.ready) {
          this.ready = true;
          this.tries = 0;
          settled = true;
          resolve();
          this.emit('up');
        }
      });
      ws.on('error', (e) => fail(new RelayError(`Could not connect to ${this.url}: ${(e as Error).message || 'no answer'}`, 'unreachable')));
      ws.on('close', (code) => {
        clearInterval(beat);
        fail(new RelayError(`${this.url} closed the connection.`, 'unreachable'));
        if (this.ws !== ws) return; // an older connection, already replaced
        const was = this.ready;
        this.ready = false;
        if (this.closed) return;
        if (code === 4000) {
          this.closed = true;
          this.emit('replaced');
          return;
        }
        if (was) this.emit('down');
        if (was || this.tries > 0) this.scheduleRetry();
      });
    });
  }

  private scheduleRetry(): void {
    if (this.closed || this.retry) return;
    const wait = Math.min(8000, 400 * 2 ** Math.min(this.tries, 5)) * (0.75 + Math.random() * 0.5);
    this.tries++;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.connect().catch(() => this.scheduleRetry());
    }, wait);
  }

  /** Move to another relay and keep trying until it answers. */
  retarget(url: string): void {
    this.url = url;
    this.closed = false;
    this.tries = 0;
    const old = this.ws;
    this.ws = undefined;
    if (this.ready) {
      this.ready = false;
      this.emit('down');
    }
    old?.terminate();
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    this.connect().catch(() => this.scheduleRetry());
  }

  protected sendRaw(m: RelayIn): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN || !this.ready) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  close(): void {
    this.closed = true;
    this.ready = false;
    if (this.retry) clearTimeout(this.retry);
    this.ws?.close();
  }

  /** Drop the connection without a goodbye, as a sleeping laptop would. For tests. */
  cut(): void {
    this.closed = true;
    this.ready = false;
    if (this.retry) clearTimeout(this.retry);
    this.ws?.terminate();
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

/** Adds events: 'message' (HubToAgent), 'hub-left', 'hub-back'. */
export class AgentLink extends RelayLink {
  id = '';
  /** The relay has a hub for this team right now. */
  hubPresent = false;

  constructor(url: string, team: string, passcode: string, private name: string) {
    super(url, team, passcode);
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
