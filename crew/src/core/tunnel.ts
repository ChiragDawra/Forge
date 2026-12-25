// Lets people on other networks join: a free Cloudflare quick tunnel to the relay on this
// laptop. It needs the `cloudflared` program, no account, and carries only ciphertext.
import spawn from 'cross-spawn';
import { Resolver } from 'node:dns/promises';
import { childEnv, killTree, version } from './drivers/spawn.js';
import { reachable, sleep } from './net.js';

export interface Tunnel {
  /** wss:// address for invites. */
  url: string;
  close(): void;
  onExit(fn: () => void): void;
}

export const hasTunnel = async () => !!(await version('cloudflared'));

/** The address in cloudflared's log, if this text has it. */
export const tunnelUrl = (log: string) => log.match(/https:\/\/(?!api\.)([a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com)/)?.[1];

/**
 * Waits until a new name exists, and returns its addresses. It often takes twenty seconds, and a system that
 * asks too early remembers "no such name" for minutes. So public name servers are asked, not the system.
 * Empty when this network does not let us ask them.
 */
export async function newName(host: string, gone: () => boolean, ask = askPublic(), waits = { again: 700, blind: 20_000, all: 60_000 }): Promise<string[]> {
  const start = Date.now();
  let silent = 0;
  while (!gone() && Date.now() - start < waits.all) {
    try {
      const ips = await ask(host);
      if (ips.length) return ips;
    } catch (e) {
      const no = ['ENOTFOUND', 'ENODATA'].includes((e as NodeJS.ErrnoException).code ?? '');
      if (!no && ++silent >= 3) {
        await sleep(Math.max(0, waits.blind - (Date.now() - start)));
        return [];
      }
    }
    await sleep(waits.again);
  }
  return [];
}

function askPublic(): (host: string) => Promise<string[]> {
  const dns = new Resolver({ timeout: 1500, tries: 1 });
  dns.setServers(['1.1.1.1', '8.8.8.8']);
  return (host) => dns.resolve4(host);
}

export async function startTunnel(port: number, log: (l: string) => void = () => {}): Promise<Tunnel> {
  if (!(await hasTunnel())) throw new Error('Going online needs the free program "cloudflared". Install it, then try again. On macOS: brew install cloudflared. On Windows: winget install Cloudflare.cloudflared.');
  const child = spawn('cloudflared', ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'], { env: childEnv(true), stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
  let text = '';
  let exited = false;
  const listeners: (() => void)[] = [];
  const read = (d: Buffer) => {
    text = (text + d.toString()).slice(-20_000);
  };
  child.stdout?.on('data', read);
  child.stderr?.on('data', read);
  child.on('error', () => (exited = true));
  child.on('exit', () => {
    exited = true;
    for (const fn of listeners) fn();
  });
  const close = () => {
    listeners.length = 0;
    killTree(child);
  };

  const end = Date.now() + 40_000;
  while (!tunnelUrl(text)) {
    if (exited || Date.now() > end) {
      close();
      throw new Error('The tunnel did not start. Check the internet connection and try again.');
    }
    await sleep(200);
  }
  const host = tunnelUrl(text)!;
  const url = `wss://${host}`;
  log(`Tunnel address: ${url}`);
  const ips = await newName(host, () => exited);
  const until = Date.now() + 25_000;
  while (!(await reachable(url, 6000, ips))) {
    if (exited || Date.now() > until) {
      close();
      throw new Error('The tunnel started but does not answer. Try again in a minute.');
    }
    await sleep(2000);
  }
  return { url, close, onExit: (fn) => void listeners.push(fn) };
}
