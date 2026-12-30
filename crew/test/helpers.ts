import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Agent, type AgentOptions } from '../src/core/agent.js';
import type { Profile } from '../src/core/connectors.js';
import { drivers } from '../src/core/drivers/index.js';
import type { RunInput, RunResult } from '../src/core/drivers/types.js';
import { Hub, type HubOptions } from '../src/core/hub.js';
import { newMemberKey } from '../src/core/identity.js';
import { newId, newPasscode, newTeamCode, type MemberInfo, type ProviderInfo } from '../src/core/protocol.js';
import { startRelay } from '../src/core/relay.js';

export const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

export const tmp = (name = 'crew-') => realpathSync(mkdtempSync(join(tmpdir(), name)));

/** A bare "GitHub" remote with one commit on main. */
export function makeRemote(): { root: string; remote: string } {
  const root = tmp();
  const remote = join(root, 'remote.git');
  sh(root, 'init', '--bare', '-b', 'main', remote);
  const seed = join(root, 'seed');
  sh(root, 'clone', remote, seed);
  writeFileSync(join(seed, 'README.md'), '# demo\n');
  sh(seed, 'add', '.');
  sh(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'init');
  sh(seed, 'push', 'origin', 'HEAD:main');
  return { root, remote };
}

/** A fresh copy of the integration branch, byte for byte as it is in the repository. */
export function checkout(root: string, remote: string, branch = 'crew/integration'): string {
  const dir = join(root, `check-${newId(3)}`);
  sh(root, 'clone', '-q', '-c', 'core.autocrlf=false', '-b', branch, remote, dir);
  return dir;
}

export const waitFor = async (cond: () => boolean | Promise<boolean>, ms = 20000, what = '') => {
  const t = Date.now();
  while (!(await cond())) {
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what || cond.toString().slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

export const profile = (name: string, more: Partial<Profile> = {}): Profile => ({ memberId: newId(), memberKey: newMemberKey(), name, connectors: [], autoApprove: true, maxWorkers: 1, ...more });

export const memberInfo = (id: string, name: string, providers: ProviderInfo[], more: Partial<MemberInfo> = {}): MemberInfo => ({
  id, name, providers, workers: [], maxWorkers: 3, connectors: [], skills: [], autoApprove: true, usage: {}, online: true, joinedAt: 0, ...more,
});

export const MOCK: ProviderInfo[] = [{ id: 'mock', version: 'mock' }];

/** A relay, a hub and a way to add laptops, all in this process. */
export async function setup(hubOptions: Partial<HubOptions> = {}) {
  const { root, remote } = makeRemote();
  const relay = await startRelay({ port: 0, host: '127.0.0.1' });
  const url = `ws://127.0.0.1:${relay.port}`;
  const team = newTeamCode();
  const pass = newPasscode();
  const logs: string[] = [];
  const hub = new Hub({ relay: url, team, passcode: pass, remote, workdir: join(root, 'owner'), graceMs: 300, log: (l) => logs.push(l), ...hubOptions });
  await hub.start();
  const agents: Agent[] = [];
  const join_ = async (name: string, more: Partial<Profile> = {}, options: Partial<AgentOptions> = {}): Promise<Agent> => {
    const a = new Agent({ relay: url, team, passcode: pass, workdir: tmp(`crew-${name}-`), profile: profile(name, more), providers: MOCK, approve: async () => true, saveMs: 200, boxMs: 50, log: (l) => logs.push(`${name}: ${l}`), ...options });
    agents.push(a);
    await a.start();
    await waitFor(() => !!hub.members.get(a.id)?.online && a.connected);
    return a;
  };
  const close = async () => {
    for (const a of agents) a.close();
    hub.close();
    await relay.close();
  };
  return { root, remote, relay, url, team, pass, hub, logs, laptop: join_, close };
}

/** Swap what the practice agent does, for one test. */
export async function withMock<T>(run: (i: RunInput, original: (i: RunInput) => Promise<RunResult>) => Promise<RunResult>, fn: () => Promise<T>): Promise<T> {
  const original = drivers.mock.run;
  drivers.mock.run = (i) => run(i, original);
  try {
    return await fn();
  } finally {
    drivers.mock.run = original;
  }
}

export const finished = (hub: Hub) => new Promise<void>((r) => hub.once('finished', () => r()));

export const task = (id: string, owns: string[], more: Record<string, unknown> = {}) => ({ id, title: id, prompt: `Do ${id}`, owns, dependsOn: [] as string[], ...more });

/**
 * A network between a laptop and a relay that can go wrong. "open" lets everything through, "shut" refuses and cuts
 * what is there, "dead" swallows everything without a word, as when the Wi-Fi changes under a connection.
 */
export async function door(port: number) {
  const pairs = new Set<[Socket, Socket]>();
  let mode: 'open' | 'shut' | 'dead' = 'open';
  const server = createServer((c) => {
    if (mode === 'shut') return void c.destroy();
    const to = connect(port, '127.0.0.1');
    const pair: [Socket, Socket] = [c, to];
    pairs.add(pair);
    for (const [a, b] of [pair, [to, c]]) {
      a.on('data', (d) => mode !== 'dead' && b.write(d));
      a.on('error', () => {});
      a.on('close', () => {
        pairs.delete(pair);
        if (mode !== 'dead') b.destroy();
      });
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const cut = () => pairs.forEach((p) => p.forEach((s) => s.destroy()));
  return {
    url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`,
    connections: () => pairs.size,
    set: (m: typeof mode) => {
      mode = m;
      if (m === 'shut') cut();
    },
    close: () => {
      cut();
      server.close();
    },
  };
}
