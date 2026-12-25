// The relay: a small WebSocket router. It holds one room per team code, checks the
// joining member's passcode proof, and forwards ciphertext. It never sees passcodes,
// keys, provider sign-ins or task contents. relay-worker/ speaks the same protocol
// on Cloudflare's free plan.
//
// It can also serve the phone page (src/web), so whoever reaches the relay reaches the page.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { WebSocketServer, WebSocket } from 'ws';
import { PAGE_HEADERS } from './phone.js';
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
  /** Wrong passcodes allowed per address per minute. */
  maxFailures?: number;
  /** Folder with the built phone page. Without it the relay only says that it is there. */
  page?: string;
  log?: (line: string) => void;
}

export interface RelayHandle {
  port: number;
  close(): Promise<void>;
}

const MAX_MESSAGE = 4 * 1024 * 1024;
const MAX_ROOMS = 2000;
/** Laptops and phones of one team. */
const MAX_MEMBERS = 64;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};

interface PageFile {
  type: string;
  body: Buffer;
  zipped?: Buffer;
  tag: string;
  /** Its name changes with its content, so a browser may keep it. */
  keep: boolean;
}

/** Read once, at the start. Only what was found here can be asked for, so no address leads out of the folder. */
async function readPage(dir: string | undefined): Promise<Map<string, PageFile>> {
  const files = new Map<string, PageFile>();
  if (!dir) return files;
  const all = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const f of all) {
    const type = TYPES[extname(f.name)];
    if (!f.isFile() || !type) continue;
    const path = join(f.parentPath ?? (f as unknown as { path: string }).path, f.name);
    const body = await readFile(path);
    const url = `/${relative(dir, path).split(sep).join('/')}`;
    files.set(url, { type, body, zipped: /text|json|svg/.test(type) ? gzipSync(body) : undefined, tag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`, keep: url.startsWith('/assets/') });
  }
  const index = files.get('/index.html');
  if (index) files.set('/', index);
  return files;
}

function answer(files: Map<string, PageFile>, req: IncomingMessage, res: ServerResponse): void {
  const plain = (status: number, text: string) => {
    res.writeHead(status, { 'content-type': 'text/plain', 'x-content-type-options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : text);
  };
  const path = (req.url ?? '/').split('?')[0];
  if (!files.size || path === '/relay') return plain(200, 'forge-crew relay ok\n');
  if (req.method !== 'GET' && req.method !== 'HEAD') return plain(405, 'Only GET.\n');
  const f = files.get(path);
  if (!f) return plain(404, 'Nothing here.\n');
  const headers: Record<string, string> = { ...PAGE_HEADERS, 'content-type': f.type, etag: f.tag, vary: 'accept-encoding', 'cache-control': f.keep ? 'public, max-age=31536000, immutable' : 'no-cache' };
  if (req.headers['if-none-match'] === f.tag) {
    res.writeHead(304, headers);
    return void res.end();
  }
  const zip = f.zipped && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
  const body = zip ? f.zipped! : f.body;
  res.writeHead(200, { ...headers, ...(zip ? { 'content-encoding': 'gzip' } : {}), 'content-length': String(body.length) });
  res.end(req.method === 'HEAD' ? undefined : body);
}

const sameToken = (a: string | undefined, b: string) => {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Behind a tunnel on this machine every socket looks local; the tunnel passes the real address on. */
function addressOf(req: IncomingMessage): string {
  const ip = req.socket.remoteAddress ?? 'unknown';
  const local = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  const forwarded = req.headers['cf-connecting-ip'];
  return local && typeof forwarded === 'string' ? forwarded : ip;
}

export async function startRelay(opts: RelayOptions): Promise<RelayHandle> {
  const log = opts.log ?? (() => {});
  const rooms = new Map<string, Room>();
  const failures = new Map<string, { count: number; since: number }>();
  const maxFailures = opts.maxFailures ?? 10;
  const heartbeat = Number(process.env.CREW_HEARTBEAT_MS ?? 10_000);

  const files = await readPage(opts.page);
  const http: Server = createServer((req, res) => answer(files, req, res));
  const wss = new WebSocketServer({ server: http, maxPayload: MAX_MESSAGE });
  wss.on('error', () => {}); // it repeats the errors of `http`, which are handled below

  const send = (ws: WebSocket | null | undefined, m: RelayOut) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  };

  const blocked = (ip: string) => {
    const f = failures.get(ip);
    return !!f && Date.now() - f.since <= 60_000 && f.count >= maxFailures;
  };
  const failed = (ip: string) => {
    const f = failures.get(ip);
    if (!f || Date.now() - f.since > 60_000) failures.set(ip, { count: 1, since: Date.now() });
    else f.count++;
  };

  // A laptop that sleeps or loses Wi-Fi is dropped after two missed beats, so its
  // tasks move to other laptops instead of waiting forever.
  const heard = new WeakMap<WebSocket, number>();
  const beat = setInterval(() => {
    for (const c of wss.clients) if (Date.now() - (heard.get(c) ?? 0) > heartbeat * 2.5) c.terminate();
  }, heartbeat);
  beat.unref();

  wss.on('connection', (ws, req) => {
    heard.set(ws, Date.now());
    ws.on('error', () => {});
    const ip = addressOf(req);
    let role: 'hub' | 'agent' | null = null;
    let team = '';
    let id = '';
    // Someone who connects and never says who they are.
    const intro = setTimeout(() => role === null && ws.close(1008, 'no introduction'), 10_000);
    intro.unref();

    ws.on('message', (raw) => {
      heard.set(ws, Date.now());
      const text = raw.toString();
      if (text === 'ping') return ws.send('pong');
      let m: RelayIn;
      try {
        m = JSON.parse(text);
      } catch {
        return ws.close(1003, 'bad json');
      }

      if (role === null && m.t === 'create') {
        team = normalizeTeamCode(String(m.team));
        const existing = rooms.get(team);
        if (existing) {
          if (!sameToken(m.ownerToken, existing.ownerToken)) {
            send(ws, { t: 'error', code: 'team-taken', message: 'That team code is already in use.' });
            return ws.close();
          }
          const old = existing.hub;
          existing.hub = ws;
          existing.verifier = String(m.verifier);
          existing.emptySince = undefined;
          old?.close(4000, 'replaced');
        } else {
          if (rooms.size >= MAX_ROOMS) {
            send(ws, { t: 'error', code: 'full', message: 'This relay has no room for another team.' });
            return ws.close();
          }
          // A new relay for a team that moved keeps the token its members already know.
          const token = typeof m.ownerToken === 'string' && m.ownerToken.length >= 24 ? m.ownerToken : randomBytes(24).toString('base64url');
          rooms.set(team, { verifier: String(m.verifier), ownerToken: token, hub: ws, agents: new Map() });
        }
        role = 'hub';
        const room = rooms.get(team)!;
        send(ws, { t: 'created', team, ownerToken: room.ownerToken });
        for (const [aid, a] of room.agents) {
          send(ws, { t: 'peer-join', id: aid, name: a.name });
          send(a.ws, { t: 'hub-back' });
        }
        log(`team ${team} hosted`);
        return;
      }

      if (role === null && m.t === 'join') {
        team = normalizeTeamCode(String(m.team));
        const room = rooms.get(team);
        const slow = blocked(ip);
        if (slow || !room || !verify(m.auth, room.verifier)) {
          if (room && !slow) failed(ip);
          send(ws, slow ? { t: 'error', code: 'slow-down', message: 'Too many wrong tries. Wait a minute.' } : { t: 'error', code: 'bad-join', message: 'The team code or passcode is wrong, or the team is not open right now.' });
          return ws.close();
        }
        if (room.agents.size >= MAX_MEMBERS) {
          send(ws, { t: 'error', code: 'full', message: 'This team is full.' });
          return ws.close();
        }
        role = 'agent';
        id = randomBytes(6).toString('hex');
        const name = String(m.name ?? 'member').slice(0, 60);
        room.agents.set(id, { ws, name });
        room.emptySince = undefined;
        send(ws, { t: 'joined', id, hub: !!room.hub });
        send(room.hub, { t: 'peer-join', id, name });
        log(`member joined ${team}`);
        return;
      }

      if (m.t === 'msg' && role) {
        const room = rooms.get(team);
        if (!room || typeof m.data !== 'string') return;
        if (role === 'agent') send(room.hub, { t: 'msg', from: id, data: m.data });
        else if (room.hub !== ws) return; // replaced
        else if (m.to === '*') for (const a of room.agents.values()) send(a.ws, { t: 'msg', from: 'hub', data: m.data });
        else if (m.to) send(room.agents.get(m.to)?.ws, { t: 'msg', from: 'hub', data: m.data });
        return;
      }

      ws.close(1008, 'unexpected message');
    });

    ws.on('close', () => {
      clearTimeout(intro);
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
    for (const [ip, f] of failures) if (now - f.since > 60_000) failures.delete(ip);
  }, 60_000);
  sweep.unref();

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(opts.port, opts.host ?? '0.0.0.0', () => {
      http.removeListener('error', reject);
      resolve();
    });
  });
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
        wss.close(() => {
          http.close(() => resolve());
          http.closeAllConnections?.();
        });
      }),
  };
}

/** Start on the usual port, or the next free one. */
export async function startRelayNear(port: number, opts: Omit<RelayOptions, 'port'> = {}): Promise<RelayHandle> {
  for (let p = port; p < port + 20; p++) {
    try {
      return await startRelay({ ...opts, port: p });
    } catch (e) {
      if ((e as { code?: string }).code !== 'EADDRINUSE' && (e as { code?: string }).code !== 'EACCES') throw e;
    }
  }
  return startRelay({ ...opts, port: 0 });
}
