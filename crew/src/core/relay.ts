// The relay: a tiny WebSocket router. It holds one room per team code,
// checks the joining member's passcode proof, and forwards ciphertext.
// It never sees passcodes, keys, provider logins or task contents.
import { createServer, type Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { normalizeTeamCode, verify, type RelayIn, type RelayOut } from './protocol.js';

interface Room {
  verifier: string;
  ownerToken: string;
  hub: WebSocket | null;
  agents: Map<string, { ws: WebSocket; name: string }>;
  emptySince?: number;
}

export interface RelayOptions {
  port: number;
  host?: string;
  /** Max failed joins per IP per minute. */
  maxFailures?: number;
  log?: (line: string) => void;
}

export interface RelayHandle {
  port: number;
  close(): Promise<void>;
}

const MAX_MESSAGE = 2 * 1024 * 1024;

export async function startRelay(opts: RelayOptions): Promise<RelayHandle> {
  const log = opts.log ?? (() => {});
  const rooms = new Map<string, Room>();
  const failures = new Map<string, { count: number; since: number }>();
  const maxFailures = opts.maxFailures ?? 10;

  const http: Server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('forge-crew relay ok\n');
  });
  const wss = new WebSocketServer({ server: http, maxPayload: MAX_MESSAGE });

  const send = (ws: WebSocket | null | undefined, m: RelayOut) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  };

  const failed = (ip: string): boolean => {
    const now = Date.now();
    const f = failures.get(ip);
    if (!f || now - f.since > 60_000) {
      failures.set(ip, { count: 1, since: now });
      return false;
    }
    f.count++;
    return f.count > maxFailures;
  };

  // Heartbeat: a laptop that sleeps or loses Wi-Fi is dropped within about a minute,
  // so its tasks move to other laptops instead of waiting forever.
  const alive = new WeakMap<WebSocket, boolean>();
  const beat = setInterval(() => {
    for (const c of wss.clients) {
      if (alive.get(c) === false) {
        c.terminate();
        continue;
      }
      alive.set(c, false);
      c.ping();
    }
  }, Number(process.env.CREW_HEARTBEAT_MS ?? 30_000));
  beat.unref();

  wss.on('connection', (ws, req) => {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
    const ip = req.socket.remoteAddress ?? 'unknown';
    let role: 'hub' | 'agent' | null = null;
    let team = '';
    let id = '';

    ws.on('message', (raw) => {
      let m: RelayIn;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return ws.close(1003, 'bad json');
      }

      if (role === null && m.t === 'create') {
        team = normalizeTeamCode(m.team);
        const existing = rooms.get(team);
        if (existing) {
          if (m.ownerToken !== existing.ownerToken) {
            send(ws, { t: 'error', code: 'team-taken', message: 'That team code is already in use.' });
            return ws.close();
          }
          existing.hub?.close(4000, 'replaced');
          existing.hub = ws;
          existing.verifier = m.verifier;
          existing.emptySince = undefined;
        } else {
          rooms.set(team, { verifier: m.verifier, ownerToken: randomBytes(24).toString('base64url'), hub: ws, agents: new Map() });
        }
        role = 'hub';
        const room = rooms.get(team)!;
        send(ws, { t: 'created', team, ownerToken: room.ownerToken });
        for (const [aid, a] of room.agents) send(ws, { t: 'peer-join', id: aid, name: a.name });
        log(`team ${team} hosted`);
        return;
      }

      if (role === null && m.t === 'join') {
        team = normalizeTeamCode(m.team);
        const room = rooms.get(team);
        if (!room || !verify(m.auth, room.verifier)) {
          const blocked = failed(ip);
          send(ws, { t: 'error', code: 'bad-join', message: 'Team code or passcode is wrong.' });
          if (blocked) log(`too many failed joins from ${ip}`);
          return ws.close();
        }
        role = 'agent';
        id = randomBytes(6).toString('hex');
        const name = String(m.name ?? 'member').slice(0, 60);
        room.agents.set(id, { ws, name });
        room.emptySince = undefined;
        send(ws, { t: 'joined', id });
        send(room.hub, { t: 'peer-join', id, name });
        log(`member joined ${team}`);
        return;
      }

      if (m.t === 'msg' && role) {
        const room = rooms.get(team);
        if (!room || typeof m.data !== 'string') return;
        if (role === 'agent') {
          send(room.hub, { t: 'msg', from: id, data: m.data });
        } else if (m.to === '*') {
          for (const a of room.agents.values()) send(a.ws, { t: 'msg', from: 'hub', data: m.data });
        } else if (m.to) {
          send(room.agents.get(m.to)?.ws, { t: 'msg', from: 'hub', data: m.data });
        }
        return;
      }

      ws.close(1008, 'unexpected message');
    });

    ws.on('close', () => {
      const room = rooms.get(team);
      if (!room) return;
      if (role === 'agent') {
        room.agents.delete(id);
        send(room.hub, { t: 'peer-leave', id });
      } else if (role === 'hub' && room.hub === ws) {
        room.hub = null;
        for (const a of room.agents.values()) send(a.ws, { t: 'hub-left' });
      }
      if (!room.hub && room.agents.size === 0) room.emptySince = Date.now();
    });
  });

  // Rooms with nobody in them for 30 minutes are dropped.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) if (room.emptySince && now - room.emptySince > 30 * 60_000) rooms.delete(code);
  }, 60_000);
  sweep.unref();

  await new Promise<void>((resolve) => http.listen(opts.port, opts.host ?? '0.0.0.0', resolve));
  const addr = http.address();
  const port = typeof addr === 'object' && addr ? addr.port : opts.port;
  log(`relay listening on ${opts.host ?? '0.0.0.0'}:${port}`);

  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(sweep);
        clearInterval(beat);
        for (const c of wss.clients) c.terminate();
        wss.close(() => http.close(() => resolve()));
      }),
  };
}
