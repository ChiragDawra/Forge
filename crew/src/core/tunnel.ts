// Lets people on other networks join: a free Cloudflare quick tunnel to the relay on this
// laptop. It needs the `cloudflared` program, no account, and carries only ciphertext.
import spawn from 'cross-spawn';
import { Resolver } from 'node:dns/promises';
import { childEnv, killTree, version } from './drivers/spawn.js';
import { reachable, sleep } from './net.js';

export interface Tunnel {
  /** The program runs and Cloudflare gave us an address. Fails when that does not happen. */
  started: Promise<void>;
  close(): void;
}

export interface TunnelEvents {
  log?: (l: string) => void;
  /** The wss:// address works from anywhere now. Seconds after the start, and at busy times many minutes. */
  online: (url: string) => void;
  /** It stopped by itself, or never got going. Not called after close(). */
  lost: (why: string, missing: boolean) => void;
}

export const hasTunnel = async () => !!(await version('cloudflared'));

const MISSING = 'Going online needs the free program "cloudflared". Install it, then try again. On macOS: brew install cloudflared. On Windows: winget install Cloudflare.cloudflared.';

/** The address in cloudflared's log, if this text has it. */
export const tunnelUrl = (log: string) => log.match(/https:\/\/(?!api\.)([a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com)/)?.[1];

/** Asks for the addresses of a name. An empty list, ENOTFOUND or ENODATA mean "not yet"; other errors mean nobody answered. */
type Ask = (host: string) => Promise<string[]>;

/**
 * Waits until a new name exists, and returns its addresses. That takes seconds or, when Cloudflare is busy,
 * many minutes. Empty when the time is up, or when this network lets us ask nobody.
 */
export async function newName(host: string, gone: () => boolean, ask: Ask[] = [askOwners(), askHttps], waits = { again: 1000, later: 4000, all: 30 * 60_000 }): Promise<string[]> {
  const start = Date.now();
  let way = 0;
  let silent = 0;
  while (!gone() && Date.now() - start < waits.all) {
    try {
      const ips = await ask[way](host);
      if (ips.length) return ips;
      silent = 0;
    } catch (e) {
      if (['ENOTFOUND', 'ENODATA'].includes((e as NodeJS.ErrnoException).code ?? '')) silent = 0;
      else if (++silent >= 3) {
        silent = 0;
        if (++way >= ask.length) return [];
        continue;
      }
    }
    await sleep(Date.now() - start < 60_000 ? waits.again : waits.later);
  }
  return [];
}

/**
 * Cloudflare's own name servers know a new name first. Any other server that is asked too early
 * remembers for a minute that there is no such name, and a laptop may remember it for longer.
 */
function askOwners(): Ask {
  const by = (servers: string[]) => {
    const dns = new Resolver({ timeout: 1500, tries: 1 });
    dns.setServers(servers);
    return dns;
  };
  let owners: Resolver | undefined;
  return async (host) => {
    if (!owners) {
      const open = by(['1.1.1.1', '8.8.8.8']);
      owners = by((await Promise.all((await open.resolveNs('trycloudflare.com')).map((n) => open.resolve4(n)))).flat());
    }
    return owners.resolve4(host);
  };
}

/** For networks that answer name questions themselves or let none out. */
const askHttps: Ask = async (host) => {
  const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${host}&type=A`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(4000) });
  const { Answer = [] } = (await r.json()) as { Answer?: { type: number; data: string }[] };
  return Answer.filter((a) => a.type === 1).map((a) => a.data);
};

/**
 * One new address may work after two minutes while another, opened before it, does not within a quarter of an hour.
 * So a second and a third are opened next to the first when it takes long, and whichever works first is used.
 */
export function startTunnel(port: number, on: TunnelEvents, one = openOne, more = [3 * 60_000, 8 * 60_000]): Tunnel {
  const all = new Set<Tunnel>();
  let timers: NodeJS.Timeout[] = [];
  let over = false;
  const add = (): Tunnel => {
    const t = one(port, {
      log: on.log,
      online: (url) => {
        if (over || !all.has(t)) return;
        timers.forEach(clearTimeout);
        for (const other of all)
          if (other !== t) {
            all.delete(other);
            other.close();
          }
        on.online(url);
      },
      lost: (why, missing) => {
        if (!all.delete(t) || over || all.size) return;
        over = true;
        timers.forEach(clearTimeout);
        on.lost(why, missing);
      },
    });
    all.add(t);
    return t;
  };
  const { started } = add();
  timers = more.map((ms) => setTimeout(add, ms).unref());
  return {
    started,
    close: () => {
      over = true;
      timers.forEach(clearTimeout);
      for (const t of all) t.close();
    },
  };
}

function openOne(port: number, on: TunnelEvents): Tunnel {
  const child = spawn('cloudflared', ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'], { env: childEnv(true), stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
  let text = '';
  let over = false;
  let fail: (e: Error) => void = () => {};
  const close = () => {
    over = true;
    killTree(child);
    fail(new Error('Going online was stopped.'));
  };
  const lost = (why: string, missing = false) => {
    if (over) return;
    fail(new Error(why));
    close();
    on.lost(why, missing);
  };
  const read = (d: Buffer) => {
    text = (text + d.toString()).slice(-20_000);
  };
  child.stdout?.on('data', read);
  child.stderr?.on('data', read);
  child.on('error', (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? lost(MISSING, true) : lost('The tunnel did not start. Try again.')));
  child.on('exit', () =>
    lost(
      tunnelUrl(text)
        ? 'The tunnel stopped.'
        : /\b429\b|too many requests/i.test(text)
          ? 'Cloudflare gives out no new addresses to this network right now. Try again in some minutes.'
          : 'The tunnel did not start. Check the internet connection and try again.',
    ),
  );

  const started = new Promise<void>((resolve, reject) => {
    fail = reject;
    void (async () => {
      for (const end = Date.now() + 40_000; !over && !tunnelUrl(text); await sleep(200)) if (Date.now() > end) lost('The tunnel did not start. Check the internet connection and try again.');
      if (over) return;
      resolve();
      const host = tunnelUrl(text)!;
      on.log?.(`The internet address is on its way: wss://${host}`);
      const why = await works(host, () => over);
      if (over) return;
      if (why) lost(why);
      else on.online(`wss://${host}`);
    })();
  });
  started.catch(() => {}); // `lost` tells it too
  return { started, close };
}

/** Waits until a new address answers from outside. Returns why it does not. */
async function works(host: string, gone: () => boolean): Promise<string | undefined> {
  const url = `wss://${host}`;
  const start = Date.now();
  let named = 0;
  while (!gone()) {
    const ips = await newName(host, gone);
    if (ips.length) {
      named ||= Date.now();
      if ((await reachable(url, 6000, ips)) || (await reachable(url, 6000))) return;
      if (Date.now() - named > 90_000) return 'The internet address is there, but this network does not let this laptop reach it. Try another network, for example the hotspot of a phone.';
      await sleep(2000);
      continue;
    }
    if (Date.now() - start > 30 * 60_000) return 'Cloudflare did not make the address work.';
    // Nobody can be asked here, so only trying is left. Rarely, because the system remembers a "no" for a minute.
    await sleep(Math.max(0, 25_000 - (Date.now() - start)));
    if (gone() || (await reachable(url, 6000))) return;
    await sleep(65_000);
  }
}
