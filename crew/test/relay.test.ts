import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgentLink, HubLink } from '../src/core/link.js';
import { deriveKeys, makeInvite, newPasscode, newTeamCode, open, parseInvite, seal } from '../src/core/protocol.js';
import { startRelay, type RelayHandle } from '../src/core/relay.js';
import { waitFor } from './helpers.js';

let relay: RelayHandle;
let url: string;
beforeAll(async () => {
  relay = await startRelay({ port: 0, host: '127.0.0.1' });
  url = `ws://127.0.0.1:${relay.port}`;
});
afterAll(() => relay.close());

describe('relay', () => {
  it('lets a member in with the right passcode and passes encrypted messages both ways', async () => {
    const team = newTeamCode();
    const pass = newPasscode();
    const hub = new HubLink(url, team, pass);
    await hub.open();
    const got: unknown[] = [];
    hub.on('message', (_from, m) => got.push(m));
    const agent = new AgentLink(url, team.toLowerCase().replace('-', ''), pass, 'Asha');
    const fromHub: unknown[] = [];
    agent.on('message', (m) => fromHub.push(m));
    await agent.open();
    agent.send({ type: 'hello', name: 'Asha', providers: [], connectors: [] });
    await waitFor(() => got.length === 1);
    expect(got[0]).toMatchObject({ type: 'hello', name: 'Asha' });
    hub.broadcast({ type: 'board', tasks: [] });
    await waitFor(() => fromHub.length === 1);
    hub.close();
    agent.close();
  });

  it('refuses a wrong passcode', async () => {
    const team = newTeamCode();
    const hub = new HubLink(url, team, 'right-pass');
    await hub.open();
    await expect(new AgentLink(url, team, 'wrong-pass', 'Eve').open()).rejects.toThrow(/wrong/);
    hub.close();
  });

  it('does not let a second owner take over a team code', async () => {
    const team = newTeamCode();
    const a = new HubLink(url, team, 'x');
    await a.open();
    await expect(new HubLink(url, team, 'y').open()).rejects.toThrow(/in use/);
    a.close();
  });

  it('encrypts with a key the relay never gets', () => {
    const k = deriveKeys('ABCD-EFGH', 'secret-pass');
    const box = seal(k.enc, { line: 'TOP-SECRET-LINE' });
    expect(box).not.toContain('TOP-SECRET');
    expect(open(k.enc, box)).toEqual({ line: 'TOP-SECRET-LINE' });
    // The relay holds only the verifier; a different passcode gives a different key.
    expect(() => open(deriveKeys('ABCD-EFGH', 'other').enc, box)).toThrow();
    expect(k.verifier).not.toEqual(k.auth);
  });

  it('round-trips invite links', () => {
    const link = makeInvite('wss://relay.example.com', 'abcd-efgh', 'p4ss');
    expect(parseInvite(link)).toEqual({ relay: 'wss://relay.example.com', team: 'ABCD-EFGH', pass: 'p4ss' });
    expect(() => parseInvite('https://evil.example.com')).toThrow();
  });
});
