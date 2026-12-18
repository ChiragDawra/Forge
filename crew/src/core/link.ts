// Client side of the relay: one link for the team owner (hub), one for members (agents).
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import { deriveKeys, open, seal, type AgentToHub, type HubToAgent, type RelayOut, type TeamKeys } from './protocol.js';

function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { maxPayload: 2 * 1024 * 1024 });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

/** Events: 'join' (id, name), 'leave' (id), 'message' (id, AgentToHub), 'close'. */
export class HubLink extends EventEmitter {
  private ws!: WebSocket;
  private keys: TeamKeys;
  ownerToken?: string;

  constructor(private relay: string, readonly team: string, passcode: string) {
    super();
    this.keys = deriveKeys(team, passcode);
  }

  async open(ownerToken?: string): Promise<void> {
    this.ws = await connect(this.relay);
    await new Promise<void>((resolve, reject) => {
      this.ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString()) as RelayOut;
        if (m.t === 'created') {
          this.ownerToken = m.ownerToken;
          resolve();
        } else if (m.t === 'error') reject(new Error(m.message));
        else if (m.t === 'peer-join') this.emit('join', m.id, m.name);
        else if (m.t === 'peer-leave') this.emit('leave', m.id);
        else if (m.t === 'msg') {
          try {
            this.emit('message', m.from, open<AgentToHub>(this.keys.enc, m.data));
          } catch {
            // Wrong key or tampered message: ignore it.
          }
        }
      });
      this.ws.on('close', () => this.emit('close'));
      this.ws.send(JSON.stringify({ t: 'create', team: this.team, verifier: this.keys.verifier, ownerToken }));
    });
  }

  send(to: string, msg: HubToAgent): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'msg', to, data: seal(this.keys.enc, msg) }));
  }

  broadcast(msg: HubToAgent): void {
    this.send('*', msg);
  }

  close(): void {
    this.ws?.close();
  }
}

/** Events: 'message' (HubToAgent), 'hub-left', 'close'. */
export class AgentLink extends EventEmitter {
  private ws!: WebSocket;
  private keys: TeamKeys;
  id = '';

  constructor(private relay: string, readonly team: string, passcode: string, private name: string) {
    super();
    this.keys = deriveKeys(team, passcode);
  }

  async open(): Promise<void> {
    this.ws = await connect(this.relay);
    await new Promise<void>((resolve, reject) => {
      this.ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString()) as RelayOut;
        if (m.t === 'joined') {
          this.id = m.id;
          resolve();
        } else if (m.t === 'error') reject(new Error(m.message));
        else if (m.t === 'hub-left') this.emit('hub-left');
        else if (m.t === 'msg') {
          try {
            this.emit('message', open<HubToAgent>(this.keys.enc, m.data));
          } catch {
            /* ignore */
          }
        }
      });
      this.ws.on('close', () => this.emit('close'));
      this.ws.send(JSON.stringify({ t: 'join', team: this.team, auth: this.keys.auth, name: this.name }));
    });
  }

  send(msg: AgentToHub): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'msg', data: seal(this.keys.enc, msg) }));
  }

  close(): void {
    this.ws?.close();
  }
}
