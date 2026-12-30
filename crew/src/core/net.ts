// Small network helpers.
import { Agent } from 'node:https';
import type { LookupFunction } from 'node:net';
import { networkInterfaces } from 'node:os';
import { WebSocket } from 'ws';
import { lookup as byName } from './lookup.js';

const VIRTUAL = /^(lo|utun|tun|tap|docker|br-|veth|vmnet|vboxnet|virbr|awdl|llw|anpi|bridge|zt|wg)|vEthernet|VirtualBox|VMware|WSL|Loopback|Bluetooth/i;

const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

function addresses(nets: ReturnType<typeof networkInterfaces>): { ip: string; score: number }[] {
  const found: { ip: string; score: number }[] = [];
  for (const [name, list] of Object.entries(nets))
    for (const a of list ?? []) {
      if (a.internal || a.family !== 'IPv4' || a.address.startsWith('169.254.')) continue;
      const isPrivate = PRIVATE.test(a.address);
      found.push({ ip: a.address, score: (VIRTUAL.test(name) ? -10 : 0) + (isPrivate ? 3 : 0) + (/^(en|eth|wl)|Wi-?Fi|Ethernet/i.test(name) ? 2 : 0) });
    }
  return found.sort((a, b) => b.score - a.score);
}

/** The address other laptops in the same network can use. */
export const lanAddress = (nets = networkInterfaces()): string => addresses(nets)[0]?.ip ?? '127.0.0.1';

/** All such addresses: a laptop can be on a cable and on Wi-Fi at once. VPNs and virtual machines are left out. */
export const lanAddresses = (nets = networkInterfaces()): string[] =>
  addresses(nets)
    .filter((a) => a.score > 0 && PRIVATE.test(a.ip))
    .map((a) => a.ip);

/** Why nobody answers at the address of an invite, and what to do about it. `mine` is this laptop's own address. */
export function whySilent(relay: string, mine = lanAddress()): string | undefined {
  let host: string;
  try {
    host = new URL(relay).hostname;
  } catch {
    return;
  }
  const ask = 'ask the owner to press "Go online" under Invite and to send you the new link';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)[\d.]+$/.test(host)) {
    const part = (ip: string) => ip.split('.').slice(0, 3).join('.');
    if (part(host) === part(mine)) return `The owner's laptop (${host}) does not answer, although it seems to be on the same network. Is Forge Crew open there? If it is, a firewall or this Wi-Fi keeps the laptops apart: ${ask}.`;
    return `This link works only on the owner's own network (${part(host)}.x). ${mine.startsWith('127.') ? 'This laptop is on no network' : `This laptop is on another one (${part(mine)}.x)`}. Join the same Wi-Fi, or ${ask}.`;
  }
  if (host.endsWith('.trycloudflare.com')) return 'The internet address in this link does not answer. It changes when the owner opens the team again, so ask for the newest link, and whether Forge Crew is open on their laptop.';
  if (host !== 'localhost' && !host.startsWith('127.')) return `Nobody answers at ${host}. Check that this laptop is on the internet, and ask the owner whether Forge Crew is open.`;
}

/** Does a relay answer at this address? With `ips` the system is not asked for the name. */
export function reachable(url: string, ms = 5000, ips: string[] = []): Promise<boolean> {
  const lookup: LookupFunction = (_host, o, done) => (o.all ? done(null, ips.map((address) => ({ address, family: 4 }))) : done(null, ips[0], 4));
  return new Promise((resolve) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, { handshakeTimeout: ms, ...(ips.length ? { agent: new Agent({ lookup }) } : { lookup: byName }) });
    } catch {
      return resolve(false);
    }
    const end = (ok: boolean) => {
      clearTimeout(timer);
      ws.removeAllListeners();
      ws.on('error', () => {});
      ws.terminate();
      resolve(ok);
    };
    const timer = setTimeout(() => end(false), ms);
    ws.on('open', () => ws.send('ping'));
    ws.on('message', (m) => end(m.toString() === 'pong'));
    ws.on('error', () => end(false));
    ws.on('close', () => end(false));
  });
}

/** The address that answers first, or nothing when none does. On one network that is the direct one. */
export function firstAnswering(urls: string[], ms = 8000, probe = reachable): Promise<string | undefined> {
  return new Promise((resolve) => {
    let left = urls.length;
    if (!left) return resolve(undefined);
    for (const url of urls)
      void probe(url, ms).then((ok) => {
        if (ok) resolve(url);
        else if (!--left) resolve(undefined);
      });
  });
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
