// The owner's day: every call the window can make and every order an owner can give, in the order
// a person would use them, plus the wrong clicks.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { RunInput } from '../src/core/drivers/types.js';
import { newId } from '../src/core/protocol.js';
import { METHODS, type AppEvent, type TeamView } from '../src/desktop/api.js';
import { Session, type SessionOptions } from '../src/desktop/session.js';
import { makeRemote, MOCK, sh, tmp, waitFor, withMock } from './helpers.js';

beforeAll(() => {
  process.env.FORGE_CREW_HOME = tmp('owner-home-');
});
const open: Session[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.quit();
});

function laptop(name: string, more: object = {}, options: Partial<SessionOptions> = {}) {
  const home = tmp(`owner-${name}-`);
  writeFileSync(join(home, 'profile.json'), JSON.stringify({ memberId: newId(), name, connectors: [], autoApprove: true, ...more }));
  const events: AppEvent[] = [];
  const outside: string[] = [];
  const s = new Session({
    version: '1.0.0', detect: async () => MOCK, home, results: join(home, 'results'), openPath: (p) => outside.push(p), openLink: (u) => outside.push(u), pickFolder: async () => '/a/folder',
    team: { port: 0, listen: '127.0.0.1', address: () => '127.0.0.1', timings: { checkMs: 250, pollMs: 100, graceMs: 300, stepMs: 700, challengeMs: 900 }, hub: { graceMs: 600, retryMs: 100 }, saveMs: 200, boxMs: 50 },
    ...options,
  });
  open.push(s);
  s.on('event', (e: AppEvent) => events.push(e));
  const view = () => (events.filter((e) => e.type === 'team').at(-1) as { view: TeamView } | undefined)?.view as TeamView;
  const state = () => view().state;
  const task = (id: string) => state().tasks.find((t) => t.title === id)!;
  const at = (id: string, ...states: string[]) => waitFor(() => states.includes(task(id)?.state), 20_000, `${id} to be ${states}, now ${task(id)?.state} ${task(id)?.error ?? ''}`);
  return { s, home, events, outside, view, state, task, at };
}

const piece = (id: string, more: object = {}) => ({ id, title: id, prompt: `Write ${id}`, owns: [`${id}.js`], dependsOn: [] as string[], ...more });

/** Tasks wait at this gate until the test lets them through. */
function gate() {
  const doors = new Map<string, () => void>();
  const run = async (i: RunInput, original: (i: RunInput) => Promise<any>) => {
    if (i.task) {
      const id = i.task.title;
      await new Promise<void>((r) => {
        doors.set(id, r);
        i.signal?.addEventListener('abort', () => (doors.get(id) === r && doors.delete(id), r()), { once: true });
      });
      if (i.signal?.aborted) return { ok: false, text: '', error: 'Stopped.' };
    }
    return original(i);
  };
  const pass = async (id: string) => {
    await waitFor(() => doors.has(id), 15_000, `${id} to start`);
    doors.get(id)!();
    doors.delete(id);
  };
  return { run, pass };
}

async function pair() {
  const { remote, root } = makeRemote();
  const a = laptop('Asha', { maxWorkers: 2 });
  const b = laptop('Ben', { maxWorkers: 2 });
  await a.s.host({ name: 'Shop', remote, connect: 'lan' });
  await b.s.join({ invite: a.view().invite });
  await waitFor(() => a.view()?.state.members.filter((m) => m.online).length === 2 && b.view()?.state.members.length === 2);
  return { a, b, remote, root };
}

describe('the owner gives every order there is', () => {
  it('plan, reject, plan again, start, pause, resume, add, move, cancel, retry', async () => {
    const { a, b } = await pair();
    const g = gate();
    await withMock(g.run, async () => {
      await a.s.command({ do: 'plan', goal: 'A small shop' });
      await waitFor(() => a.state().phase === 'review');
      await a.s.command({ do: 'drop-plan' });
      await waitFor(() => a.state().phase === 'idle' && !a.state().plan);
      await a.s.command({ do: 'plan', goal: 'A small shop', comment: 'Fewer files' });
      await waitFor(() => a.state().phase === 'review');

      // The owner may change the plan before it starts, but not into one where two tasks share a file.
      await expect(a.s.command({ do: 'run', plan: { contracts: 'c', tasks: [piece('x'), piece('y', { owns: ['x.js'] })] } })).rejects.toThrow();
      await a.s.command({ do: 'run', plan: { contracts: 'c', tasks: [piece('alpha'), piece('beta', { dependsOn: ['alpha'] })] } });
      await a.at('alpha', 'running');

      await a.s.command({ do: 'pause' });
      await waitFor(() => a.state().phase === 'paused');
      await g.pass('alpha');
      await a.at('alpha', 'merged');
      await new Promise((r) => setTimeout(r, 300));
      expect(a.task('beta').state).toMatch(/waiting|ready/); // nothing new starts while paused
      await a.s.command({ do: 'resume' });
      await a.at('beta', 'running');

      // One more task while the team works, then moved to the other laptop.
      await a.s.command({ do: 'add-task', task: piece('gamma') });
      await a.at('gamma', 'running');
      const ben = a.state().members.find((m) => m.name === 'Ben')!;
      const asha = a.state().members.find((m) => m.name === 'Asha')!;
      const other = a.task('gamma').assignee === ben.id ? asha : ben;
      const lease = a.task('gamma').lease;
      await a.s.command({ do: 'assign', taskId: a.task('gamma').id, member: other.id });
      await waitFor(() => a.task('gamma').assignee === other.id && a.task('gamma').state === 'running' && a.task('gamma').lease > lease, 15_000, 'gamma to move');

      await a.s.command({ do: 'cancel', taskId: a.task('gamma').id });
      await a.at('gamma', 'cancelled');
      await a.s.command({ do: 'retry', taskId: a.task('gamma').id });
      await a.at('gamma', 'running');
      await g.pass('gamma');
      await g.pass('beta');
      await waitFor(() => a.state().phase === 'finished' && b.state().phase === 'finished', 20_000);
      expect(a.state().tasks.map((t) => t.state)).toEqual(['merged', 'merged', 'merged']);
    });
  });

  it('stops everything, and can start again after that', async () => {
    const { a } = await pair();
    const g = gate();
    await withMock(g.run, async () => {
      await a.s.command({ do: 'run', plan: { contracts: 'c', tasks: [piece('one'), piece('two'), piece('three', { dependsOn: ['one'] })] } });
      await a.at('one', 'running');
      await a.at('two', 'running');
      await a.s.command({ do: 'stop' });
      await waitFor(() => a.state().phase === 'finished' && a.state().tasks.every((t) => t.state === 'cancelled'));
      await a.s.command({ do: 'run', plan: { contracts: 'c', tasks: [piece('four')] } });
      await g.pass('four');
      await a.at('four', 'merged');
    });
  });

  it('chooses the Captain, and passes the main role on without losing the ownership', async () => {
    const { a, b } = await pair();
    const ben = a.state().members.find((m) => m.name === 'Ben')!.id;
    const asha = a.view().me;
    await a.s.command({ do: 'captain', captain: { member: ben, provider: 'mock', model: 'practice-careful' } });
    await waitFor(() => b.state().captain?.member === ben && b.state().captain?.model === 'practice-careful');
    await expect(a.s.command({ do: 'captain', captain: { member: ben, provider: 'claude' } })).rejects.toThrow();
    await expect(a.s.command({ do: 'handover', to: asha })).rejects.toThrow(/already runs/);
    await expect(a.s.command({ do: 'handover', to: 'nobody' })).rejects.toThrow(/not online/);

    await a.s.command({ do: 'handover', to: ben });
    await waitFor(() => a.state().hub === ben && b.view().status.host && a.view().status.link === 'online', 15_000, 'Ben to run the team');
    await waitFor(() => a.state().members.every((m) => m.online));
    await a.s.command({ do: 'add-task', task: piece('later') });
    await a.at('later', 'merged');
  });

  it('talks to a person, to everyone, to the Captain and to nobody', async () => {
    const { a, b } = await pair();
    await a.s.say('Ben', 'Take the login page');
    await a.s.say('all', 'Lunch at one');
    await a.s.say('captain', 'Which names do we use?');
    await a.s.say('Zoe', 'Are you there?');
    await a.s.say('all', '   ');
    await waitFor(() => a.view().history.some((m) => m.from.role === 'captain') && a.view().history.some((m) => /Nobody is called "Zoe"/.test(m.text)));
    await waitFor(() => b.view().history.some((m) => m.text === 'Lunch at one'));
    expect(a.view().history.some((m) => !m.text.trim())).toBe(false);
    const q = b.view().history.find((m) => m.text === 'Take the login page')!;
    await b.s.say('Asha', 'On it', q.id);
    await waitFor(() => a.view().history.some((m) => m.text === 'On it' && m.replyTo === q.id));
  });

  it('gets a clear answer for every wrong click', async () => {
    const { a, b } = await pair();
    for (const c of [{ do: 'cancel', taskId: 'x' }, { do: 'retry', taskId: 'x' }, { do: 'assign', taskId: 'x', member: a.view().me }] as const) await expect(a.s.command(c)).rejects.toThrow(/does not exist/);
    await expect(a.s.command({ do: 'add-task', task: piece('bad', { owns: ['../outside.js'] }) })).rejects.toThrow();
    await expect(a.s.command({ do: 'add-task', task: piece('bad', { owns: [] }) })).rejects.toThrow();
    await expect(a.s.command({ do: 'plan', goal: '  ' })).rejects.toThrow();
    await expect(a.s.command({ do: 'nonsense' } as never)).rejects.toThrow();
    await a.s.command({ do: 'add-task', task: piece('fine') });
    await a.at('fine', 'merged');
    await expect(a.s.command({ do: 'cancel', taskId: a.task('fine').id })).rejects.toThrow(/already over/);
    await expect(a.s.command({ do: 'retry', taskId: a.task('fine').id })).rejects.toThrow(/failed or cancelled/);
    await expect(a.s.command({ do: 'assign', taskId: a.task('fine').id, member: b.view().me })).rejects.toThrow(/cannot be moved/);
    // Everything but sharing a skill and stopping the own task is for the owner.
    const id = a.task('fine').id;
    const orders = [{ do: 'pause' }, { do: 'resume' }, { do: 'stop' }, { do: 'drop-plan' }, { do: 'plan', goal: 'x' }, { do: 'run', plan: { contracts: '', tasks: [] } }, { do: 'retry', taskId: id }, { do: 'assign', taskId: id, member: b.view().me }, { do: 'add-task', task: piece('z') }, { do: 'handover', to: b.view().me }, { do: 'captain', captain: { member: b.view().me, provider: 'mock' } }] as const;
    for (const c of orders) await expect(b.s.command(c as never), c.do).rejects.toThrow(/owner/);
  });
});

describe('everything else the window can ask for', () => {
  it('stops a task on this laptop, and it goes to somebody else', async () => {
    const { a, b } = await pair();
    const g = gate();
    await withMock(g.run, async () => {
      await a.s.command({ do: 'run', plan: { contracts: 'c', tasks: [piece('solo', { assignee: 'Ben' })] } });
      await waitFor(() => a.task('solo')?.state === 'running' && a.task('solo').assignee === b.view().me);
      await b.s.stopTask(a.task('solo').id);
      await waitFor(() => a.task('solo').assignee === a.view().me && a.task('solo').state === 'running', 15_000, 'Asha to get it');
      await g.pass('solo');
      await a.at('solo', 'merged');
    });
  });

  it('shares a skill with the whole team', async () => {
    const { a, b, remote } = await pair();
    await b.s.saveSkill('house-style', '---\nname: house-style\ndescription: How we write.\n---\nShort sentences.\n');
    await b.s.shareSkill('house-style');
    await expect(b.s.shareSkill('no-such-skill')).rejects.toThrow(/not on this laptop/);
    expect(sh(remote, 'ls-tree', '-r', '--name-only', 'crew/integration')).toContain('house-style/SKILL.md');
    await waitFor(() => a.events.some((e) => e.type === 'log' && /shared the skill/.test(e.line)));
    expect((await b.s.skills()).some((k) => k.name === 'house-style')).toBe(true);
    await b.s.removeSkill('house-style');
  });

  it('opens only safe links, picks folders, checks again and goes online only where it can', async () => {
    const { a, b } = await pair();
    await a.s.openLink('https://example.com');
    await a.s.openLink('file:///etc/passwd');
    await a.s.openLink('javascript:alert(1)');
    expect(a.outside).toEqual(['https://example.com']);
    expect(await a.s.pickFolder()).toBe('/a/folder');
    await a.s.checkAgain();
    await expect(b.s.goOnline()).rejects.toThrow(/Only the laptop that runs the team/);
    expect((await a.s.current()).view?.state.team).toBe(a.view().code);
    await a.s.wake();
  });

  it('never shows the secret key of the laptop, and keeps it when settings are saved', async () => {
    const a = laptop('Asha');
    const { profile } = await a.s.boot();
    expect(profile.memberKey).toBeUndefined();
    const saved = () => JSON.parse(readFileSync(join(a.home, 'profile.json'), 'utf8')).memberKey as string;
    const key = saved();
    expect(key.length).toBeGreaterThan(80);
    await a.s.saveProfile({ ...profile, name: 'Asha B', memberKey: 'stolen.stolen' });
    expect(saved()).toBe(key);
    expect(JSON.stringify(a.events)).not.toContain(key);
  });

  it('has a method for every name the window may call', () => {
    const { s } = laptop('Asha');
    for (const m of METHODS) expect(typeof s[m], m).toBe('function');
  });

  it('answers without a team in words, not with a crash', async () => {
    const { s } = laptop('Asha');
    await s.boot();
    for (const call of [() => s.say('all', 'x'), () => s.stopTask('x'), () => s.goOnline(), () => s.checkAgain(), () => s.openResult()]) await expect(call()).rejects.toThrow('No team is open.');
    await expect(s.shareSkill('x')).rejects.toThrow();
    await s.answer('nothing', true);
    await s.leave();
    expect(await s.current()).toEqual({ view: null, asks: [] });
  });
});
