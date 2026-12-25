// The relay on Cloudflare's free plan: one Durable Object per team. Same protocol and rules as
// src/core/relay.ts, checked by the same tests (test/relay-contract.ts). It forwards ciphertext and
// never sees passcodes, keys or task contents.
//
// Connections hibernate: pings are answered by the runtime, so a quiet team costs almost nothing.
// Everything needed after waking up is in the sockets' attachments and in storage.
import { DurableObject } from 'cloudflare:workers';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { PAGE_HEADERS } from '../../src/core/phone.js';
import { normalizeTeamCode, verify, type RelayIn, type RelayOut } from '../../src/core/protocol.js';

interface Env {
  TEAMS: DurableObjectNamespace<TeamRoom>;
  /** The phone page (out/web). */
  ASSETS: Fetcher;
  /** How often laptops send a ping. Has to match the app. */
  HEARTBEAT_MS?: string;
  /** Wrong passcodes allowed per address per minute. */
  MAX_FAILURES?: string;
}

interface Room {
  verifier: string;
  ownerToken: string;
  /** Nobody is connected since then. */
  emptySince?: number;
}

/** What a socket is, kept with the socket itself. */
interface Seat {
  role: 'new' | 'hub' | 'agent' | 'gone';
  team: string;
  id: string;
  name: string;
  ip: string;
  at: number;
}

const MAX_MESSAGE = 4 * 1024 * 1024;
/** Laptops and phones together. */
const MAX_MEMBERS = 64;
const KEEP_EMPTY_MS = 30 * 60_000;
const INTRO_MS = 10_000;

const text = (body: string, status = 200) => new Response(`${body}\n`, { status, headers: { 'content-type': 'text/plain', 'x-content-type-options': 'nosniff' } });

/** The team somebody wants to reach. A page in a browser cannot set headers, so it says it in the path. */
const teamOf = (request: Request) => normalizeTeamCode(request.headers.get('x-crew-team') ?? new URL(request.url).pathname.match(/^\/t\/([^/]+)$/)?.[1] ?? '');

/** The phone page, with the same rules for the browser as the built-in relay sets. */
async function page(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === '/relay') return text('forge-crew relay ok');
  const found = await env.ASSETS.fetch(request);
  const r = new Response(found.body, found);
  for (const [k, v] of Object.entries(PAGE_HEADERS)) r.headers.set(k, v);
  if (found.ok && pathname.startsWith('/assets/')) r.headers.set('cache-control', 'public, max-age=31536000, immutable');
  return r;
}

export default {
  async fetch(request, env) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return page(request, env);
    const team = teamOf(request);
    if (/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(team)) return env.TEAMS.getByName(team).fetch(request);
    if (team) return text('That is not a team code.', 400);

    // Without a team: only the question whether a relay answers here.
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    server.addEventListener('message', (m) => {
      if (m.data === 'ping') server.send('pong');
      server.close(1000, 'bye');
    });
    return new Response(null, { status: 101, webSocket: client });
  },
} satisfies ExportedHandler<Env>;

const sameToken = (a: string | undefined, b: string) => {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export class TeamRoom extends DurableObject<Env> {
  private room?: Room;
  private readonly heartbeat: number;
  private readonly maxFailures: number;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.heartbeat = Number(env.HEARTBEAT_MS ?? 10_000);
    this.maxFailures = Number(env.MAX_FAILURES ?? 10);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    void ctx.blockConcurrencyWhile(async () => {
      this.room = await ctx.storage.get<Room>('room');
    });
  }

  async fetch(request: Request): Promise<Response> {
    if (this.ctx.getWebSockets().length >= MAX_MEMBERS * 2) return text('Too many connections.', 503);
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const seat: Seat = { role: 'new', team: teamOf(request), id: '', name: '', ip: request.headers.get('cf-connecting-ip') ?? 'unknown', at: Date.now() };
    server.serializeAttachment(seat);
    await this.wakeIn(Math.min(INTRO_MS, this.heartbeat * 1.5));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) return ws.close(1009, 'too big');
    const seat = this.seat(ws);
    let m: RelayIn;
    try {
      m = JSON.parse(raw);
    } catch {
      return ws.close(1003, 'bad json');
    }
    if (seat.role === 'gone') return;
    if (seat.role === 'new' && (m.t === 'create' || m.t === 'join') && normalizeTeamCode(String(m.team)) === seat.team) return m.t === 'create' ? this.create(ws, seat, m) : this.join(ws, seat, m);
    if (m.t === 'msg' && seat.role !== 'new') {
      if (typeof m.data !== 'string') return;
      if (seat.role === 'agent') return this.send(this.hub(), { t: 'msg', from: seat.id, data: m.data });
      for (const a of this.agents()) if (m.to === '*' || m.to === a.seat.id) this.send(a.ws, { t: 'msg', from: 'hub', data: m.data });
      return;
    }
    ws.close(1008, 'unexpected message');
  }

  webSocketClose(ws: WebSocket): void {
    this.leave(ws);
  }

  webSocketError(ws: WebSocket): void {
    this.leave(ws);
  }

  /** Finds laptops that went silent, for example with a closed lid, and forgets teams nobody uses. */
  async alarm(): Promise<void> {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const seat = this.seat(ws);
      if (seat.role === 'gone') continue;
      const heard = Math.max(seat.at, this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0);
      if (seat.role === 'new' ? now - seat.at < INTRO_MS : now - heard < this.heartbeat * 2.5) continue;
      this.leave(ws);
      ws.close(1001, 'silent');
    }
    if (this.used()) return this.wakeIn(this.heartbeat * 1.5);
    const since = this.room?.emptySince;
    if (this.room && since && now - since < KEEP_EMPTY_MS) return this.wakeIn(KEEP_EMPTY_MS - (now - since));
    this.room = undefined;
    await this.ctx.storage.deleteAll();
  }

  /* ---------------------------------------------------------------- coming and going */

  private create(ws: WebSocket, seat: Seat, m: Extract<RelayIn, { t: 'create' }>): void {
    if (this.room && !sameToken(m.ownerToken, this.room.ownerToken)) return this.refuse(ws, 'team-taken', 'That team code is already in use.');
    const old = this.hub();
    // A new relay for a team that moved keeps the token its members already know.
    const ownerToken = this.room?.ownerToken ?? (typeof m.ownerToken === 'string' && m.ownerToken.length >= 24 ? m.ownerToken : randomBytes(24).toString('base64url'));
    this.keep({ verifier: String(m.verifier), ownerToken });
    if (old) {
      this.mark(old, { role: 'gone' });
      old.close(4000, 'replaced');
    }
    this.mark(ws, { ...seat, role: 'hub', at: Date.now() });
    this.send(ws, { t: 'created', team: seat.team, ownerToken });
    for (const a of this.agents()) {
      this.send(ws, { t: 'peer-join', id: a.seat.id, name: a.seat.name });
      this.send(a.ws, { t: 'hub-back' });
    }
  }

  private async join(ws: WebSocket, seat: Seat, m: Extract<RelayIn, { t: 'join' }>): Promise<void> {
    const key = `wrong:${seat.ip}`;
    const last = await this.ctx.storage.get<{ count: number; since: number }>(key);
    const wrong = last && Date.now() - last.since <= 60_000 ? last : { count: 0, since: Date.now() };
    if (wrong.count >= this.maxFailures) return this.refuse(ws, 'slow-down', 'Too many wrong tries. Wait a minute.');
    if (!this.room || !verify(m.auth, this.room.verifier)) {
      // Nothing is stored for teams that do not exist, so guessing codes leaves no traces.
      if (this.room) void this.ctx.storage.put(key, { ...wrong, count: wrong.count + 1 });
      return this.refuse(ws, 'bad-join', 'The team code or passcode is wrong, or the team is not open right now.');
    }
    if (this.agents().length >= MAX_MEMBERS) return this.refuse(ws, 'full', 'This team is full.');
    const id = randomBytes(6).toString('hex');
    const name = String(m.name ?? 'member').slice(0, 60);
    this.mark(ws, { ...seat, role: 'agent', id, name, at: Date.now() });
    if (this.room.emptySince) this.keep({ ...this.room, emptySince: undefined });
    const hub = this.hub();
    this.send(ws, { t: 'joined', id, hub: !!hub });
    this.send(hub, { t: 'peer-join', id, name });
  }

  private leave(ws: WebSocket): void {
    const seat = this.seat(ws);
    if (seat.role === 'gone') return;
    this.mark(ws, { role: 'gone' });
    if (seat.role === 'agent') this.send(this.hub(), { t: 'peer-leave', id: seat.id });
    else if (seat.role === 'hub') for (const a of this.agents()) this.send(a.ws, { t: 'hub-left' });
    if (this.room && !this.used()) this.keep({ ...this.room, emptySince: Date.now() });
  }

  private refuse(ws: WebSocket, code: string, message: string): void {
    this.send(ws, { t: 'error', code, message });
    this.mark(ws, { role: 'gone' });
    ws.close(1008, code);
  }

  /* ---------------------------------------------------------------- small things */

  private seat(ws: WebSocket): Seat {
    return (ws.deserializeAttachment() as Seat | null) ?? { role: 'gone', team: '', id: '', name: '', ip: '', at: 0 };
  }

  private mark(ws: WebSocket, change: Partial<Seat>): void {
    ws.serializeAttachment({ ...this.seat(ws), ...change });
  }

  private hub(): WebSocket | undefined {
    return this.ctx.getWebSockets().find((ws) => this.seat(ws).role === 'hub');
  }

  private agents(): { ws: WebSocket; seat: Seat }[] {
    return this.ctx.getWebSockets().map((ws) => ({ ws, seat: this.seat(ws) })).filter((x) => x.seat.role === 'agent');
  }

  private used(): boolean {
    return this.ctx.getWebSockets().some((ws) => this.seat(ws).role !== 'gone');
  }

  private keep(room: Room): void {
    this.room = room;
    void this.ctx.storage.put('room', room);
  }

  private send(ws: WebSocket | undefined, m: RelayOut): void {
    try {
      ws?.send(JSON.stringify(m));
    } catch {
      /* closing; its close event follows */
    }
  }

  private async wakeIn(ms: number): Promise<void> {
    const at = Date.now() + ms;
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > at || set < Date.now()) await this.ctx.storage.setAlarm(at);
  }
}
