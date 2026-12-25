// What every relay has to do. Run against the built-in one and against the Cloudflare Worker.
import { expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { AgentLink, HubLink } from '../src/core/link.js';
import { reachable } from '../src/core/net.js';
import { deriveKeys, newPasscode, newTeamCode } from '../src/core/protocol.js';
import { waitFor } from './helpers.js';

/** `strict` allows three wrong passcodes per minute; `quick` expects a ping every second or faster. */
export function relayContract(at: { url: () => string; strict: () => string; quick: () => string }): void {
  it('says that it is a relay', async () => {
    expect(await reachable(at.url())).toBe(true);
    expect(await (await fetch(`${at.url().replace('ws', 'http')}/relay`)).text()).toBe('forge-crew relay ok\n');
  });

  it('lets a browser in, which names its team in the address', async () => {
    const team = newTeamCode();
    const hub = new HubLink(at.url(), team, 'p');
    await hub.open();
    const joined: string[] = [];
    hub.on('join', (_id, name) => joined.push(name));
    const ws = new WebSocket(`${at.url()}/t/${team}`);
    await new Promise((ok, no) => (ws.once('open', ok), ws.once('error', no)));
    ws.send(JSON.stringify({ t: 'join', team, auth: deriveKeys(team, 'p').auth, name: 'Phone' }));
    await waitFor(() => joined.includes('Phone'));
    ws.terminate();
    hub.close();
  });

  it('lets a member in with the right passcode and passes encrypted messages both ways', async () => {
    const team = newTeamCode();
    const pass = newPasscode();
    const hub = new HubLink(at.url(), team, pass);
    await hub.open();
    const got: any[] = [];
    hub.on('message', (_from, m) => got.push(m));
    const agent = new AgentLink(at.url(), team.toLowerCase().replace('-', ''), pass, 'Asha');
    const fromHub: any[] = [];
    agent.on('message', (m) => fromHub.push(m));
    await agent.open();
    expect(agent.hubPresent).toBe(true);
    agent.send({ type: 'saved', taskId: 'x', lease: 1 });
    await waitFor(() => got.length === 1);
    expect(got[0]).toEqual({ type: 'saved', taskId: 'x', lease: 1 });
    hub.broadcast({ type: 'log', line: 'hello' });
    await waitFor(() => fromHub.length === 1);
    hub.close();
    agent.close();
  });

  it('sends to one member, or to all, and never from one team to another', async () => {
    const [team, other] = [newTeamCode(), newTeamCode()];
    const hub = new HubLink(at.url(), team, 'p');
    const ids: Record<string, string> = {};
    hub.on('join', (id, name) => (ids[name] = id));
    const stranger = new HubLink(at.url(), other, 'p');
    await Promise.all([hub.open(), stranger.open()]);
    const heard: string[] = [];
    const links = [new AgentLink(at.url(), team, 'p', 'Asha'), new AgentLink(at.url(), team, 'p', 'Ben'), new AgentLink(at.url(), other, 'p', 'Eve')];
    for (const [i, l] of links.entries()) l.on('message', (m: any) => heard.push(`${['Asha', 'Ben', 'Eve'][i]}: ${m.line}`));
    await Promise.all(links.map((l) => l.open()));
    await waitFor(() => !!ids.Asha && !!ids.Ben);
    hub.send(ids.Ben, { type: 'log', line: 'one' });
    hub.broadcast({ type: 'log', line: 'x'.repeat(1_500_000) });
    await waitFor(() => heard.length === 3);
    expect(heard.map((h) => h.slice(0, 8)).sort()).toEqual(['Asha: xx', 'Ben: one', 'Ben: xxx']);
    for (const l of [hub, stranger, ...links]) l.close();
  });

  it('refuses a wrong passcode and a second owner', async () => {
    const team = newTeamCode();
    const hub = new HubLink(at.url(), team, 'right-pass');
    await hub.open();
    await expect(new AgentLink(at.url(), team, 'wrong-pass', 'Eve').open()).rejects.toThrow(/wrong/);
    await expect(new AgentLink(at.url(), newTeamCode(), 'right-pass', 'Eve').open()).rejects.toThrow(/not open/);
    await expect(new HubLink(at.url(), team, 'right-pass').open()).rejects.toThrow(/in use/);
    hub.close();
  });

  it('really blocks an address after too many wrong passcodes', async () => {
    const team = newTeamCode();
    const hub = new HubLink(at.strict(), team, 'right');
    await hub.open();
    for (let i = 0; i < 3; i++) await expect(new AgentLink(at.strict(), team, `guess${i}`, 'Eve').open()).rejects.toThrow(/wrong/);
    await expect(new AgentLink(at.strict(), team, 'right', 'Eve').open()).rejects.toThrow(/Too many/);
    hub.close();
  });

  it('hands the seat to a hub that knows the token, and tells everyone', async () => {
    const team = newTeamCode();
    const first = new HubLink(at.url(), team, 'p');
    await first.open();
    const events: string[] = [];
    first.on('replaced', () => events.push('replaced'));
    const agent = new AgentLink(at.url(), team, 'p', 'Asha');
    agent.on('hub-back', () => events.push('hub-back'));
    agent.on('hub-left', () => events.push('hub-left'));
    await agent.open();
    const second = new HubLink(at.url(), team, 'p', first.ownerToken);
    const joined: string[] = [];
    second.on('join', (_id, name) => joined.push(name));
    await second.open();
    await waitFor(() => events.includes('replaced') && events.includes('hub-back') && joined.length === 1);
    expect(events).not.toContain('hub-left');
    second.close();
    await waitFor(() => events.includes('hub-left'));
    agent.close();
  });

  it('drops a connection that went silent', async () => {
    const team = newTeamCode();
    const hub = new HubLink(at.quick(), team, 'p');
    await hub.open();
    const left: string[] = [];
    hub.on('leave', (id) => left.push(id));
    // Joins and then never sends anything again, like a laptop whose lid was closed.
    const ws = new WebSocket(at.quick(), { headers: { 'x-crew-team': team } });
    ws.on('error', () => {});
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ t: 'join', team, auth: deriveKeys(team, 'p').auth, name: 'Sleepy' }));
    await waitFor(() => left.length === 1, 10_000);
    expect(hub.ready).toBe(true); // the hub answers its heartbeat and stays
    hub.close();
    ws.terminate();
  });
}
