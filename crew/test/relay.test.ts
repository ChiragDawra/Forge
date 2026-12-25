import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgentLink, HubLink } from '../src/core/link.js';
import { lanAddress, reachable } from '../src/core/net.js';
import { deriveKeys, makeInvite, newTeamCode, open, parseInvite, seal } from '../src/core/protocol.js';
import { startRelay, startRelayNear, type RelayHandle } from '../src/core/relay.js';
import { waitFor } from './helpers.js';
import { relayContract } from './relay-contract.js';

let relay: RelayHandle;
let strict: RelayHandle;
let quick: RelayHandle;
let url: string;
beforeAll(async () => {
  relay = await startRelay({ port: 0, host: '127.0.0.1', maxFailures: 1000 });
  strict = await startRelay({ port: 0, host: '127.0.0.1', maxFailures: 3 });
  process.env.CREW_HEARTBEAT_MS = '200';
  quick = await startRelay({ port: 0, host: '127.0.0.1' });
  url = `ws://127.0.0.1:${relay.port}`;
});
afterAll(async () => {
  delete process.env.CREW_HEARTBEAT_MS;
  for (const r of [relay, strict, quick]) await r.close();
});

describe('relay', () => {
  relayContract({ url: () => url, strict: () => `ws://127.0.0.1:${strict.port}`, quick: () => `ws://127.0.0.1:${quick.port}` });

  it('reconnects by itself, and moves to another relay when told to', async () => {
    const a = await startRelay({ port: 0, host: '127.0.0.1' });
    const b = await startRelay({ port: 0, host: '127.0.0.1' });
    const team = newTeamCode();
    const token = 'x'.repeat(32);
    const hubA = new HubLink(`ws://127.0.0.1:${a.port}`, team, 'p', token);
    await hubA.open();
    const hubB = new HubLink(`ws://127.0.0.1:${b.port}`, team, 'p', token);
    await hubB.open();
    expect(hubB.ownerToken).toBe(token); // a new relay keeps the token the team already has
    const agent = new AgentLink(`ws://127.0.0.1:${a.port}`, team, 'p', 'Asha');
    let ups = 0;
    agent.on('up', () => ups++);
    await agent.open();
    (agent as any).ws.terminate();
    await waitFor(() => ups === 2);
    agent.retarget(`ws://127.0.0.1:${b.port}`);
    await waitFor(() => ups === 3);
    const got: unknown[] = [];
    agent.on('message', (m) => got.push(m));
    hubB.broadcast({ type: 'log', line: 'from b' });
    await waitFor(() => got.length === 1);
    for (const x of [hubA, hubB, agent]) x.close();
    await a.close();
    await b.close();
  });

  it('takes the next free port, and says whether a relay answers', async () => {
    const one = await startRelayNear(relay.port, { host: '127.0.0.1' });
    expect(one.port).not.toBe(relay.port);
    expect(await reachable(`ws://127.0.0.1:${one.port}`)).toBe(true);
    await one.close();
    expect(await reachable(`ws://127.0.0.1:${one.port}`, 500)).toBe(false);
  });

  it('encrypts with a key the relay never gets', () => {
    const k = deriveKeys('ABCD-EFGH', 'secret-pass');
    const box = seal(k.enc, { line: 'TOP-SECRET-LINE' });
    expect(box).not.toContain('TOP-SECRET');
    expect(open(k.enc, box)).toEqual({ line: 'TOP-SECRET-LINE' });
    expect(() => open(deriveKeys('ABCD-EFGH', 'other').enc, box)).toThrow();
    const raw = Buffer.from(box, 'base64');
    raw[raw.length - 1] ^= 1;
    expect(() => open(k.enc, raw.toString('base64'))).toThrow(); // changed on the way
    expect(k.verifier).not.toEqual(k.auth);
  });

  it('round-trips invite links and explains bad ones', () => {
    const link = makeInvite('wss://relay.example.com', 'abcd-efgh', 'p4ss');
    expect(parseInvite(` ${link}\n`)).toEqual({ relay: 'wss://relay.example.com', team: 'ABCD-EFGH', pass: 'p4ss' });
    expect(parseInvite(makeInvite('wss://r.example.com', 'ABCDEFGH')).pass).toBeUndefined();
    expect(() => parseInvite('https://evil.example.com')).toThrow(/not a Forge Crew invite/);
    expect(() => parseInvite('hello')).toThrow(/not a Forge Crew invite/);
    expect(() => parseInvite('forgecrew://join?relay=file:///etc&team=ABCD-EFGH')).toThrow(/must start with/);
  });

  it('picks the address other laptops can use', () => {
    const net = (address: string, internal = false) => [{ address, internal, family: 'IPv4' as const, netmask: '', mac: '', cidr: null }];
    expect(lanAddress({ lo0: net('127.0.0.1', true), utun3: net('100.100.1.2'), en0: net('192.168.1.7') })).toBe('192.168.1.7');
    expect(lanAddress({ 'vEthernet (WSL)': net('172.20.0.1'), 'Wi-Fi': net('10.0.0.5') })).toBe('10.0.0.5');
    expect(lanAddress({ lo0: net('127.0.0.1', true) })).toBe('127.0.0.1');
  });
});
