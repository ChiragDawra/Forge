// Small network helpers.
import { Agent } from 'node:https';
import type { LookupFunction } from 'node:net';
import { networkInterfaces } from 'node:os';
import { WebSocket } from 'ws';

const VIRTUAL = /^(lo|utun|tun|tap|docker|br-|veth|vmnet|vboxnet|virbr|awdl|llw|anpi|bridge|zt|wg)|vEthernet|VirtualBox|VMware|WSL|Loopback|Bluetooth/i;

/** The address other laptops in the same network can use. */
export function lanAddress(nets = networkInterfaces()): string {
  const found: { ip: string; score: number }[] = [];
  for (const [name, list] of Object.entries(nets))
    for (const a of list ?? []) {
      if (a.internal || a.family !== 'IPv4' || a.address.startsWith('169.254.')) continue;
      const isPrivate = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      found.push({ ip: a.address, score: (VIRTUAL.test(name) ? -10 : 0) + (isPrivate ? 3 : 0) + (/^(en|eth|wl)|Wi-?Fi|Ethernet/i.test(name) ? 2 : 0) });
    }
  found.sort((a, b) => b.score - a.score);
  return found[0]?.ip ?? '127.0.0.1';
}

/** Does a relay answer at this address? With `ips` the system is not asked for the name. */
export function reachable(url: string, ms = 5000, ips: string[] = []): Promise<boolean> {
  const lookup: LookupFunction = (_host, o, done) => (o.all ? done(null, ips.map((address) => ({ address, family: 4 }))) : done(null, ips[0], 4));
  return new Promise((resolve) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, { handshakeTimeout: ms, ...(ips.length ? { agent: new Agent({ lookup }) } : {}) });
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

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
