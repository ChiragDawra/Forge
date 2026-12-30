// Connections: every address of a team is tried at once, and what breaks heals by itself.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { AgentLink, HubLink, HubLinks, RelayError } from '../src/core/link.js';
import { startOnline, takeSeat, type OnlineEvents } from '../src/core/online.js';
import { newPasscode, newTeamCode } from '../src/core/protocol.js';
import { startRelay } from '../src/core/relay.js';
import { door, waitFor } from './helpers.js';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const later = <T extends { close(): unknown }>(x: T): T => (cleanups.push(() => x.close()), x);
const relay = async () => {
  const r = later(await startRelay({ port: 0, host: '127.0.0.1' }));
  return `ws://127.0.0.1:${r.port}`;
};
const portOf = (url: string) => Number(new URL(url).port);
const team = newTeamCode();
const pass = newPasscode();
const hubAt = async (url: string, code = team, p = pass, token?: string) => {
  const h = later(new HubLink(url, code, p, token));
  await h.open();
  return h;
};
const member = (url: string, also: string[] = [], p = pass) => later(new AgentLink(url, team, p, 'Ben', also));

/** Something at an address that is no relay: it opens, and never says a word. */
async function mute() {
  const http = createServer();
  const wss = new WebSocketServer({ server: http });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  later({ close: () => (wss.clients.forEach((c) => c.terminate()), wss.close(), http.close()) });
  return `ws://127.0.0.1:${(http.address() as AddressInfo).port}`;
}

describe('one laptop, several addresses', () => {
  it('is in at once when only the last address is right', async () => {
    const [good, strange] = [await relay(), await relay()];
    await hubAt(good);
    await hubAt(strange, newTeamCode());
    const wrongPass = await relay();
    await hubAt(wrongPass, team, newPasscode());
    const a = member('ws://127.0.0.1:1', ['not an address', strange, wrongPass, good]);
    const at = Date.now();
    await a.open();
    expect(a.url).toBe(good);
    expect(a.hubPresent).toBe(true);
    expect(Date.now() - at).toBeLessThan(1500);
  });

  it('says what is wrong when no address works', async () => {
    const strange = await relay();
    await hubAt(strange, team, newPasscode());
    await expect(member('ws://127.0.0.1:1').open()).rejects.toMatchObject({ code: 'unreachable' });
    await expect(member('ws://127.0.0.1:1', [strange]).open()).rejects.toMatchObject({ code: 'bad-join' });
    expect(await member('ws://127.0.0.1:1', [strange]).open().catch((e) => e)).toBeInstanceOf(RelayError);
  });

  it('goes on through another address when the one in use breaks', async () => {
    const url = await relay();
    const hub = await hubAt(url);
    const [a, b] = [later(await door(portOf(url))), later(await door(portOf(url)))];
    b.set('shut');
    const link = member(a.url, [b.url]);
    await link.open();
    expect(link.url).toBe(a.url);
    const got: string[] = [];
    link.on('message', (m) => got.push(m.type));
    b.set('open');
    a.set('shut');
    await waitFor(() => link.ready && link.url === b.url, 3000, 'the other address');
    hub.broadcast({ type: 'log', line: 'hello' });
    await waitFor(() => got.length === 1, 3000);
  });

  it('is not held up by something that opens and stays silent', async () => {
    const [silent, url] = [await mute(), await relay()];
    const late = later(await door(portOf(url)));
    await hubAt(url);
    late.set('shut');
    const link = member(silent, [late.url]);
    const opened = link.open();
    setTimeout(() => late.set('open'), 500);
    await opened;
    expect(link.url).toBe(late.url);
  }, 15_000);

  it('does not wait long for an attempt that got lost', async () => {
    const good = await relay();
    await hubAt(good);
    const way = later(await door(portOf(good)));
    way.set('dead');
    const link = member(way.url);
    const at = Date.now();
    const up = link.open();
    await new Promise((r) => setTimeout(r, 300));
    way.set('open'); // the first attempt is lost for good, the next one gets through
    await up;
    expect(Date.now() - at).toBeLessThan(3500);
    await waitFor(() => way.connections() <= 2);
  });

  it('keeps one connection only, however often it moves', async () => {
    const url = await relay();
    const hub = await hubAt(url);
    const here = new Set<string>();
    hub.on('join', (id: string) => here.add(id));
    hub.on('leave', (id: string) => here.delete(id));
    const [a, b] = [later(await door(portOf(url))), later(await door(portOf(url)))];
    const link = member(a.url, [b.url]);
    await link.open();
    for (let n = 0; n < 12; n++) {
      link.retarget(n % 2 ? a.url : b.url, [n % 2 ? b.url : a.url]);
      if (n % 3 === 0) await new Promise((r) => setTimeout(r, 15));
    }
    await waitFor(() => link.ready && here.size === 1 && a.connections() + b.connections() === 1, 5000, 'one connection');
    await new Promise((r) => setTimeout(r, 300));
    expect([link.ready, here.size, a.connections() + b.connections()]).toEqual([true, 1, 1]);
  });

  it('notices a dead connection as soon as the network changes', async () => {
    const url = await relay();
    await hubAt(url);
    const [a, b] = [later(await door(portOf(url))), later(await door(portOf(url)))];
    b.set('shut');
    const link = member(a.url, [b.url]);
    await link.open();
    a.set('dead');
    b.set('open');
    const at = Date.now();
    link.nudge(300);
    await waitFor(() => link.ready && link.url === b.url, 5000, 'the other address');
    expect(Date.now() - at).toBeLessThan(2500);
    // A living connection is left alone.
    let downs = 0;
    link.on('down', () => downs++);
    link.nudge(200);
    await new Promise((r) => setTimeout(r, 400));
    expect(downs).toBe(0);
  });

  it('does not hammer a relay that refuses it', async () => {
    const url = await relay();
    const first = await hubAt(url);
    const link = member(url);
    await link.open();
    let tries = 0;
    first.close();
    link.on('down', () => tries++);
    const strange = await relay();
    await hubAt(strange, team, newPasscode());
    const gate = later(await door(portOf(strange)));
    const before = gate.connections;
    let seen = 0;
    const count = setInterval(() => (seen = Math.max(seen, before())), 5);
    link.retarget(gate.url);
    await new Promise((r) => setTimeout(r, 1500));
    clearInterval(count);
    expect(link.ready).toBe(false);
    expect((link as unknown as { tries: number }).tries).toBeLessThan(5);
  });
});

describe('the two seats of the main laptop', () => {
  const both = async () => {
    const [near, far] = [await relay(), await relay()];
    const links = later(new HubLinks(near, team, pass));
    const log: string[] = [];
    links.on('join', (_id, name) => log.push(`+${name}`));
    links.on('leave', (_id, ours) => log.push(ours ? '-ours' : '-'));
    links.on('down', () => log.push('down'));
    await links.open();
    return { near, far, links, log };
  };

  it('hears and reaches everybody, whichever way they came in', async () => {
    const { near, far, links } = await both();
    await links.addFar(far).open();
    expect(links.far!.ownerToken).toBe(links.ownerToken);
    const heard: string[] = [];
    links.on('message', (peer: string, m: { type: string }) => (heard.push(m.type), links.send(peer, { type: 'log', line: `to ${peer}` })));
    const people = [member(near), member(far)];
    const got: string[][] = [[], []];
    for (const [i, p] of people.entries()) {
      p.on('message', (m) => got[i].push(m.line));
      await p.open();
      expect(p.hubPresent).toBe(true);
      p.send({ type: 'activity', worker: 'w', a: {} } as never);
    }
    await waitFor(() => heard.length === 2 && got.every((g) => g.length === 1), 3000);
    expect(got.map((g, i) => g[0] === `to ${people[i].id}`)).toEqual([true, true]);
    links.broadcast({ type: 'log', line: 'all' });
    await waitFor(() => got.every((g) => g.length === 2), 3000);
  });

  it('loses only those of the far seat when that one breaks, and waits before judging them', async () => {
    const { near, far, links, log } = await both();
    const way = later(await door(portOf(far)));
    await links.addFar(way.url).open();
    const [home, away] = [member(near), member(far)];
    await home.open();
    await away.open();
    away.send({ type: 'activity' } as never);
    home.send({ type: 'activity' } as never);
    await waitFor(() => log.length === 2);
    way.set('shut');
    await waitFor(() => log.includes('-ours'));
    expect([links.near.ready, links.ready, links.sees, home.ready, home.hubPresent]).toEqual([true, true, false, true, true]);
    expect(log).not.toContain('down');
    await waitFor(() => !away.hubPresent);
    way.set('open');
    await waitFor(() => links.sees && away.hubPresent, 5000, 'the far seat again');
    expect(log.filter((l) => l === '-ours').length).toBe(1);
  });

  it('is online with the meeting server at once, tells a long break, and ignores a short one', async () => {
    const { far, links } = await both();
    const way = later(await door(portOf(far)));
    const said: string[] = [];
    const seat = later(takeSeat(links, way.url, { online: (u) => said.push(u), lost: (w) => said.push(w) }, 1200));
    await seat.started;
    await waitFor(() => said.length === 1);
    way.set('shut');
    await new Promise((r) => setTimeout(r, 100));
    way.set('open');
    await waitFor(() => links.sees, 3000);
    await new Promise((r) => setTimeout(r, 1300));
    expect(said).toEqual([way.url]);
    way.set('shut');
    await waitFor(() => said.length === 2, 4000);
    expect(said[1]).toMatch(/meeting server/);
    expect([links.far, links.sees]).toEqual([undefined, true]);
  });
});

describe('going online: the meeting server first, a tunnel when that fails', () => {
  /** A way online whose events the test sends. */
  const fake = () => {
    const made: { on: OnlineEvents; closed: boolean }[] = [];
    const open = (on: OnlineEvents) => {
      const t = { on, closed: false };
      made.push(t);
      return { started: Promise.resolve(), close: () => void (t.closed = true) };
    };
    return { made, open };
  };
  const start = (waits = { seat: 60, again: 80 }) => {
    const [seat, tunnel] = [fake(), fake()];
    const said: unknown[] = [];
    const way = startOnline({ online: (u) => said.push(u), lost: (w, missing) => said.push([w, missing]) }, seat.open, tunnel.open, waits);
    cleanups.push(() => way.close());
    return { seat: seat.made, tunnel: tunnel.made, said, way };
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('needs no tunnel when the server answers', async () => {
    const { seat, tunnel, said, way } = start();
    seat[0].on.online('server');
    await way.started;
    await wait(120);
    expect([tunnel.length, said]).toEqual([0, ['server']]);
    seat[0].on.lost('gone', false);
    await wait(10);
    expect(said).toEqual(['server', ['gone', false]]);
  });

  it('opens a tunnel next to a slow server, and closes it when the server wins', async () => {
    const { seat, tunnel, said } = start();
    await waitFor(() => tunnel.length === 1);
    seat[0].on.online('server');
    await waitFor(() => said.length === 1);
    expect([said, tunnel[0].closed]).toEqual([['server'], true]);
    tunnel[0].on.online('too late');
    expect(said).toEqual(['server']);
  });

  it('uses the tunnel when the server is down, and keeps asking the server until then', async () => {
    const { seat, tunnel, said } = start();
    seat[0].on.lost('no server', false);
    await waitFor(() => tunnel.length === 1 && seat.length === 2);
    tunnel[0].on.online('tunnel');
    expect([said, seat[1].closed]).toEqual([['tunnel'], true]);
    await wait(150);
    expect(seat.length).toBe(2);
    tunnel[0].on.lost('stopped', false);
    expect(said[1]).toEqual(['stopped', false]);
  });

  it('says that the server is the problem when there is no tunnel program', async () => {
    const { seat, tunnel, said, way } = start();
    seat[0].on.lost('no server', false);
    await waitFor(() => tunnel.length === 1);
    tunnel[0].on.lost('install cloudflared', true);
    expect(said).toEqual([['no server', false]]);
    await expect(way.started).resolves.toBeUndefined(); // the fake said that it runs
  });

  it('goes on with the server alone when the tunnel fails first', async () => {
    const { seat, tunnel, said } = start();
    await waitFor(() => tunnel.length === 1);
    tunnel[0].on.lost('install cloudflared', true);
    expect(said).toEqual([]);
    seat[0].on.online('server');
    await waitFor(() => said.length === 1);
    expect(said).toEqual(['server']);
  });
});
