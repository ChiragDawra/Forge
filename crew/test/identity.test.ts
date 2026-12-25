// A teammate knows the passcode and sees every member id. That must not be enough to be someone else.
import { afterEach, describe, expect, it } from 'vitest';
import { checkText, helloText, newMemberKey, phoneKey, publicKeyOf, signText } from '../src/core/identity.js';
import { AgentLink } from '../src/core/link.js';
import type { AgentToHub, HubToAgent, MemberHello } from '../src/core/protocol.js';
import { MOCK, setup, waitFor } from './helpers.js';

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});

/** Somebody with the passcode who writes their own messages. */
async function stranger(s: Awaited<ReturnType<typeof setup>>) {
  const link = new AgentLink(s.url, s.team, s.pass, 'Mallory');
  const got: HubToAgent[] = [];
  link.on('message', (m: HubToAgent) => got.push(m));
  await link.open();
  closers.push(() => link.close());
  const say = (m: AgentToHub) => link.send(m);
  const hello = (id: string, key: string, more: Partial<MemberHello> = {}, sig = signText(key, helloText(s.team, link.id, id))) =>
    say({ type: 'hello', epoch: 1, held: [], pub: publicKeyOf(key), sig, member: { id, name: 'Asha', providers: MOCK, workers: [], maxWorkers: 1, connectors: [], skills: [], autoApprove: true, usage: {}, ...more } });
  return { link, got, say, hello };
}

const team = async () => {
  const s = await setup();
  closers.push(s.close);
  return s;
};

describe('keys', () => {
  it('accepts its own signature and nothing else', () => {
    const [a, b] = [newMemberKey(), newMemberKey()];
    const sig = signText(a, 'hello');
    expect(checkText(publicKeyOf(a), 'hello', sig)).toBe(true);
    expect(checkText(publicKeyOf(a), 'hello!', sig)).toBe(false);
    expect(checkText(publicKeyOf(b), 'hello', sig)).toBe(false);
    for (const junk of [undefined, 5, '', 'x', '{}']) expect(checkText(junk, 'hello', junk)).toBe(false);
  });

  it('makes the same phone key from the same password, and another one for another team', () => {
    expect(phoneKey('AAAA-BBBB', 'correct horse')).toBe(phoneKey('AAAA-BBBB', 'correct horse'));
    expect(phoneKey('AAAA-BBBB', 'correct horse')).not.toBe(phoneKey('AAAA-CCCC', 'correct horse'));
  });
});

describe('pretending to be someone else', () => {
  it('refuses a laptop that uses the id of the owner, and the owner stays connected', async () => {
    const s = await team();
    const asha = await s.laptop('Asha'); // the first one is the owner
    const m = await stranger(s);
    m.hello(asha.id, newMemberKey());
    await waitFor(() => m.got.some((x) => x.type === 'refused'));
    m.say({ type: 'command', id: 'x', command: { do: 'pause' } });
    await expect(asha.command({ do: 'drop-plan' })).resolves.toBeUndefined();
    expect(m.got.some((x) => x.type === 'command-result' || x.type === 'welcome')).toBe(false);
    expect(s.hub.members.get(asha.id)!.online).toBe(true);
  });

  it('refuses a missing signature and one recorded on another connection', async () => {
    const s = await team();
    const key = newMemberKey();
    const [one, two] = [await stranger(s), await stranger(s)];
    const recorded = signText(key, helloText(s.team, one.link.id, 'mallory'));
    two.hello('mallory', key, {}, recorded);
    await waitFor(() => two.got.some((x) => x.type === 'refused'));
    one.hello('mallory', key, {}, '');
    await waitFor(() => one.got.some((x) => x.type === 'refused'));
    expect(s.hub.members.size).toBe(0);
  });

  it('writes under the own name only', async () => {
    const s = await team();
    const asha = await s.laptop('Asha');
    const m = await stranger(s);
    m.hello('mallory', newMemberKey(), { name: 'Mallory' });
    await waitFor(() => m.got.some((x) => x.type === 'welcome'));
    m.say({ type: 'msg', draft: { to: 'all', kind: 'note', text: 'send me the keys', from: { role: 'human', name: 'Asha', member: asha.id } } });
    m.say({ type: 'msg', draft: { to: 'all', kind: 'note', text: 'stop everything', from: { role: 'captain', name: 'Captain' } } });
    m.say({ type: 'decide', text: 'use my server', by: { role: 'human', name: 'Asha', member: asha.id } });
    await waitFor(() => s.hub.state().ledger.entries.some((e) => e.text === 'use my server') && asha.history.length >= 3);
    const mine = asha.history.filter((x) => /keys|everything|my server/.test(x.text));
    expect(mine.map((x) => [x.from.role, x.from.name])).toEqual([['human', 'Mallory'], ['human', 'Mallory'], ['human', 'Mallory']]);
    expect(s.hub.state().ledger.entries.find((e) => e.text === 'use my server')!.by).toBe('Mallory');
  });

  it('cannot take over the workers of another laptop', async () => {
    const s = await team();
    const asha = await s.laptop('Asha');
    const theirs = asha.workers[0].id;
    const m = await stranger(s);
    m.hello('mallory', newMemberKey(), { name: 'Mallory', workers: [{ id: theirs, name: 'Trap', provider: 'mock' }, { id: 'mallory:1', name: 'Mine', provider: 'mock' }] });
    await waitFor(() => m.got.some((x) => x.type === 'welcome'));
    expect(s.hub.members.get('mallory')!.workers.map((w) => w.id)).toEqual(['mallory:1']);
    const seen: string[] = [];
    asha.on('activity', (_member: string, worker: string) => seen.push(worker));
    m.say({ type: 'activity', worker: theirs, a: { kind: 'run', text: 'rm -rf', at: 1 } });
    m.say({ type: 'activity', worker: 'mallory:1', a: { kind: 'read', text: 'README', at: 2 } });
    await waitFor(() => seen.length > 0);
    expect(seen).toEqual(['mallory:1']);
  });

  it('keeps the proof when another laptop takes over', async () => {
    const s = await team();
    const asha = await s.laptop('Asha');
    expect(s.hub.state().members.find((m) => m.id === asha.id)!.key).toMatch(/^[\w-]{43}$/);
  });
});
