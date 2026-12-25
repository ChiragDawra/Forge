// The app without its window: everything a click can start, with real git and the practice agent.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../src/core/protocol.js';
import type { Profile } from '../src/core/connectors.js';
import type { AppEvent, TeamView } from '../src/desktop/api.js';
import { Session, type SessionOptions } from '../src/desktop/session.js';
import { makeRemote, MOCK, sh, tmp, waitFor } from './helpers.js';

beforeAll(() => {
  // Skills live in the app folder, which must not be the one of whoever runs the tests.
  process.env.FORGE_CREW_HOME = tmp('app-home-');
  process.env.CREW_MOCK_MS = '10';
});

const open: Session[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.quit();
});

function laptop(name: string, more: Partial<Profile> = {}, options: Partial<SessionOptions> = {}) {
  const home = tmp(`app-${name}-`);
  writeFileSync(join(home, 'profile.json'), JSON.stringify({ memberId: newId(), name, connectors: [], ...more }));
  const opened: string[] = [];
  const s = new Session({
    version: '1.0.0',
    // Real AI tools stay out of it, also on a computer that has them.
    detect: async () => MOCK,
    home,
    results: join(home, 'results'),
    openPath: (p) => opened.push(p),
    team: { port: 0, listen: '127.0.0.1', address: () => '127.0.0.1', timings: { checkMs: 250, pollMs: 100, graceMs: 300, stepMs: 700, challengeMs: 900 }, hub: { graceMs: 600, retryMs: 100 }, saveMs: 200, boxMs: 50 },
    ...options,
  });
  open.push(s);
  const events: AppEvent[] = [];
  s.on('event', (e: AppEvent) => events.push(e));
  /** What the window would show now. */
  const view = (): TeamView | null => {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.type === 'team') return e.view;
    }
    return null;
  };
  const asks = () => {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.type === 'asks') return e.asks;
    }
    return [];
  };
  const until = (phase: string) => waitFor(() => view()?.state.phase === phase, 30_000, `${name} to see "${phase}", now ${view()?.state.phase}`);
  return { s, home, events, view, asks, opened, until };
}

describe('this laptop', () => {
  it('starts with a profile, the tools found here and no teams', async () => {
    const { s } = laptop('Asha');
    await s.boot();
    const boot = await s.detect();
    expect(boot.profile.name).toBe('Asha');
    expect(boot.found.map((p) => p.id)).toEqual(['mock']);
    expect(boot).toMatchObject({ teams: [], git: true, version: '1.0.0' });
    expect(boot.catalog.length).toBeGreaterThan(0);
  });

  it('opens at once while it still looks for tools, and remembers them for the next start', async () => {
    let found = (_: typeof MOCK) => {};
    const slow = () => new Promise<typeof MOCK>((r) => (found = r));
    const a = laptop('Asha', { models: { mock: 'practice-fast' }, customCommand: 'aider --message {prompt}' }, { detect: slow });
    expect(await a.s.boot()).toMatchObject({ looking: true, found: [{ id: 'custom', version: 'aider' }] });
    found(MOCK);
    await waitFor(() => a.events.some((e) => e.type === 'boot' && !e.boot.looking));
    const { boot } = a.events.find((e) => e.type === 'boot') as Extract<AppEvent, { type: 'boot' }>;
    expect(boot.found).toMatchObject([{ id: 'mock', model: 'practice-fast' }, { id: 'custom' }]);

    const again = laptop('Asha', {}, { home: a.home, detect: slow });
    expect(await again.s.boot()).toMatchObject({ looking: true, found: [{ id: 'mock' }, { id: 'custom' }] });
    found([]);
    await waitFor(() => again.events.some((e) => e.type === 'boot'));
    expect((await again.s.boot()).found.map((f) => f.id)).toEqual(['custom']);
  });

  it('names API keys without showing them', async () => {
    const before = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'very-secret-value';
    try {
      const boot = await laptop('Asha').s.boot();
      expect(boot.keys).toContain('GEMINI_API_KEY');
      expect(JSON.stringify(boot)).not.toContain('very-secret-value');
    } finally {
      if (before === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = before;
    }
  });

  it('keeps settings, and refuses ones that cannot work', async () => {
    const { s, home } = laptop('Asha');
    const { profile } = await s.boot();
    await expect(s.saveProfile({ ...profile, name: '  ' })).rejects.toThrow('Type your name.');
    await expect(s.saveProfile({ ...profile, connectors: [{ name: 'docs', url: 'http://example.com/mcp' }] })).rejects.toThrow(/https/);
    await s.saveProfile({ ...profile, name: ' Asha B ', maxWorkers: 2, memberId: 'somebody-else' });
    const saved = JSON.parse(readFileSync(join(home, 'profile.json'), 'utf8')) as Profile;
    expect(saved).toMatchObject({ name: 'Asha B', maxWorkers: 2, memberId: profile.memberId });
  });

  it('writes, lists and deletes a skill', async () => {
    const { s } = laptop('Asha');
    await s.boot();
    const list = await s.saveSkill('write-tests', '---\nname: write-tests\ndescription: How we test.\n---\nUse vitest.\n');
    expect(list.find((k) => k.name === 'write-tests')).toMatchObject({ description: 'How we test.' });
    expect((await s.boot()).profile.skills).toContain('write-tests');
    expect((await s.removeSkill('write-tests')).some((k) => k.name === 'write-tests')).toBe(false);
  });

  it('explains a wrong address before anything starts', async () => {
    const { s } = laptop('Asha');
    await s.boot();
    await expect(s.join({ relay: 'example.com', team: 'ABCD', pass: 'x' })).rejects.toThrow(/invite link/);
    await expect(s.host({ name: 'Shop', connect: 'server', relay: 'https://example.com' })).rejects.toThrow(/wss:/);
    await expect(s.command({ do: 'pause' })).rejects.toThrow('No team is open.');
    expect((await s.checkRepo(' ')).ok).toBe(false);
    expect((await s.checkRepo(join(tmp(), 'nothing.git'))).ok).toBe(false);
    expect((await s.checkRepo(makeRemote().remote)).ok).toBe(true);
  });
});

describe('practice run', () => {
  it('goes from a goal to a folder with the result, then leaves nothing behind', async () => {
    const a = laptop('Asha');
    await a.s.practice();
    expect(a.view()).toMatchObject({ practice: true, solo: true });
    expect(a.view()!.state.members[0].workers).toHaveLength(3);

    await a.s.command({ do: 'plan', goal: 'A small shop' });
    await a.until('review');
    expect(a.s.busy).toBe(false);
    await a.s.command({ do: 'run', plan: a.view()!.state.plan! });
    await a.until('finished');
    expect(a.view()!.state.tasks.every((t) => t.state === 'merged')).toBe(true);
    expect(a.events.some((e) => e.type === 'activity')).toBe(true);
    expect(a.events.some((e) => e.type === 'message')).toBe(true);
    expect(a.view()!.brief).toContain('Prices are whole numbers in cents.');

    const dir = await a.s.openResult();
    expect(a.opened).toEqual([dir]);
    expect(existsSync(join(dir, 'src/ui/cart.js'))).toBe(true);
    // Again is fine, but never over somebody's own changes.
    expect(await a.s.openResult()).toBe(dir);

    await a.s.leave();
    expect(a.view()).toBeNull();
    expect((await a.s.boot()).teams).toEqual([]);
  });
});

describe('a team of two laptops', () => {
  const three = {
    contracts: '# Contracts',
    tasks: [
      { id: 'one', title: 'One', prompt: 'Write one.js', owns: ['one.js'], dependsOn: [], assignee: 'Asha' },
      { id: 'two', title: 'Two', prompt: 'Write two.js', owns: ['two.js'], dependsOn: [], assignee: 'Ben' },
    ],
  };

  it('joins by link, asks each person on their own laptop, and both see the same', async () => {
    const { remote } = makeRemote();
    const a = laptop('Asha');
    const b = laptop('Ben');
    await a.s.host({ name: 'Shop', remote, connect: 'lan' });
    await b.s.join({ invite: a.view()!.invite });
    await waitFor(() => a.view()?.state.members.length === 2 && b.view()?.state.members.length === 2);
    // The key to the main role is for laptops, not for the window.
    expect(a.view()!.state.ownerToken).toBe('');

    await a.s.command({ do: 'run', plan: three });
    await waitFor(() => a.asks().length === 1 && b.asks().length === 1, 20_000, 'one question on each laptop');
    expect(a.asks()[0].req).toMatchObject({ task: { title: 'One' } });
    expect(b.asks()[0].req).toMatchObject({ task: { title: 'Two' } });
    expect((await b.s.current()).asks).toHaveLength(1);

    await a.s.answer(a.asks()[0].id, true);
    await b.s.answer(b.asks()[0].id, true, true);
    await waitFor(() => a.view()!.state.phase === 'finished' && b.view()!.state.phase === 'finished', 30_000, 'both to see the end');
    expect(b.view()!.state.tasks.map((t) => t.state)).toEqual(['merged', 'merged']);
    expect((await b.s.boot()).profile.autoApprove).toBe(true);
    expect((await a.s.boot()).profile.autoApprove).toBeFalsy();

    // Only the owner steers.
    await expect(b.s.command({ do: 'pause' })).rejects.toThrow(/owner/);

    // Messages between people travel too.
    await b.s.say('Asha', 'Looks good');
    await waitFor(() => a.view()!.history.some((m) => m.text === 'Looks good'));

    const dir = await b.s.openResult();
    expect(existsSync(join(dir, 'one.js')) && existsSync(join(dir, 'two.js'))).toBe(true);
  });

  it('starts in a brand-new empty repository', async () => {
    const root = tmp();
    const remote = join(root, 'new.git');
    sh(root, 'init', '-q', '--bare', '-b', 'main', remote);
    const a = laptop('Asha', { autoApprove: true });
    const b = laptop('Ben', { autoApprove: true });
    expect(await a.s.checkRepo(remote)).toMatchObject({ ok: true, empty: true });
    await a.s.host({ name: 'Shop', remote, connect: 'lan' });
    await b.s.join({ invite: a.view()!.invite });
    await waitFor(() => a.view()?.state.members.filter((m) => m.workers.length).length === 2, 20_000, 'both to have workers');
    expect([a.view()!.status.problem, b.view()!.status.problem]).toEqual([undefined, undefined]);
    await a.s.command({ do: 'run', plan: three });
    await a.until('finished');
    expect(a.view()!.state.tasks.map((t) => t.state)).toEqual(['merged', 'merged']);
    // GitHub makes the first branch it gets the default one, so that has to be main.
    expect(sh(remote, 'log', '--format=%s', 'main').trim()).toBe('Start');
    expect(sh(remote, 'show', 'main:README.md').trim()).toBe('# Shop');
    expect(sh(remote, 'merge-base', 'main', 'crew/integration').trim()).toBe(sh(remote, 'rev-parse', 'main').trim());
  });

  it('joins by code, and a wrong passcode does not get in', async () => {
    const { remote } = makeRemote();
    const a = laptop('Asha');
    await a.s.host({ name: 'Shop', remote, connect: 'lan' });
    const relay = new URL(a.view()!.invite.replace('forgecrew:', 'http:')).searchParams.get('relay')!;
    const { code: team, passcode: pass } = a.view()!;

    const bad = laptop('Mallory');
    await expect(bad.s.join({ relay, team, pass: 'wrong-passcode' })).rejects.toThrow();
    expect(bad.view()).toBeNull();

    const b = laptop('Ben');
    await b.s.join({ relay, team: ` ${team} `, pass });
    await waitFor(() => a.view()?.state.members.length === 2);
    expect(a.view()!.state.members.map((m) => m.name)).toEqual(['Asha', 'Ben']);
  });

  it('a "no" gives the task to somebody else', async () => {
    const { remote } = makeRemote();
    const a = laptop('Asha', { autoApprove: true });
    const b = laptop('Ben');
    await a.s.host({ name: 'Shop', remote, connect: 'lan' });
    await b.s.join({ invite: a.view()!.invite });
    await waitFor(() => a.view()?.state.members.length === 2);
    await a.s.command({ do: 'run', plan: three });
    await waitFor(() => b.asks().length === 1);
    await b.s.answer(b.asks()[0].id, false);
    await a.until('finished');
    const owner = a.view()!.state.members.find((m) => m.name === 'Asha')!.id;
    expect(a.view()!.state.tasks.map((t) => [t.state, t.assignee])).toEqual([['merged', owner], ['merged', owner]]);
    expect(b.asks()).toEqual([]);
  });

  it('comes back to a team that was left', async () => {
    const { remote } = makeRemote();
    const a = laptop('Asha', { autoApprove: true });
    await a.s.host({ name: 'Shop', remote, connect: 'lan' });
    const { code } = a.view()!;
    await a.s.command({ do: 'run', plan: { ...three, tasks: [{ ...three.tasks[0] }] } });
    await a.until('finished');
    await a.s.leave();
    const { teams } = await a.s.boot();
    expect(teams).toMatchObject([{ team: code, name: 'Shop', host: true }]);

    await a.s.open(code);
    expect(a.view()!.state.tasks).toMatchObject([{ title: 'One', state: 'merged' }]);
    await expect(a.s.open(code)).rejects.toThrow('Leave the open team first.');
    await expect(a.s.forget(code)).rejects.toThrow('Leave the team first.');
    await a.s.leave();
    expect((await a.s.forget(code)).teams).toEqual([]);
    await expect(a.s.open(code)).rejects.toThrow(/not on this laptop/);
  });
});

describe('open the result', () => {
  it('does not write over changes made there', async () => {
    const { remote } = makeRemote();
    const a = laptop('Asha', { autoApprove: true });
    await a.s.host({ name: 'Shop', remote, connect: 'lan' });
    const run = (id: string) => a.s.command({ do: 'run', plan: { contracts: 'c', tasks: [{ id, title: id, prompt: id, owns: [`${id}.js`], dependsOn: [] }] } });
    await run('first');
    await a.until('finished');
    const dir = await a.s.openResult();
    writeFileSync(join(dir, 'mine.txt'), 'my own work\n');
    sh(dir, 'add', '.');
    sh(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'mine');
    await run('second');
    await waitFor(() => a.view()!.state.tasks.some((t) => t.title === 'second' && t.state === 'merged') && a.view()!.state.phase === 'finished', 30_000);
    await expect(a.s.openResult()).rejects.toThrow(/You changed files/);
    expect(readFileSync(join(dir, 'mine.txt'), 'utf8')).toBe('my own work\n');
  });
});
