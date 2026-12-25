// Workers of different laptops and providers, the Captain and people talk to each other,
// and people steer the work.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { callCrewTool } from '../src/core/mcp.js';
import { Box } from '../src/core/mailbox.js';
import type { Message, Task } from '../src/core/protocol.js';
import { checkout, finished, setup, task, waitFor, withMock } from './helpers.js';

const boxOf = (scratch: string) => new Box(join(scratch, 'box'));

describe('messages', () => {
  it('a worker asks a worker on another laptop and gets the answer inside its run', async () => {
    const s = await setup();
    const asha = await s.laptop('Asha', { workers: [{ name: 'Ada', provider: 'mock' }] });
    const ben = await s.laptop('Ben', { workers: [{ name: 'Lin', provider: 'mock' }] });
    const heard: Message[] = [];
    asha.on('message', (m) => heard.push(m));
    let answer = '';
    await withMock(
      async (i, original) => {
        const box = boxOf(i.scratch);
        if (i.task!.id === 'ui') answer = (await callCrewTool('crew_ask', { to: 'Lin', question: 'Which route?' }, i.cwd, box))!;
        else {
          for (let n = 0; n < 200 && !box.unread(); n++) await new Promise((r) => setTimeout(r, 25));
          const text = (await callCrewTool('crew_inbox', {}, i.cwd, box))!;
          await callCrewTool('crew_send', { to: 'Ada', text: 'POST /sum', reply_to: text.match(/id (\w+)/)![1] }, i.cwd, box);
        }
        return original(i);
      },
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'c', tasks: [task('ui', ['ui.js'], { assignee: 'Asha' }), task('api', ['api.js'], { assignee: 'Ben' })] });
        await end;
      },
    );
    expect(answer).toBe('Lin answers: POST /sum');
    expect(heard.map((m) => [m.from.name, m.to, m.kind])).toEqual([['Ada', 'Lin', 'ask'], ['Lin', 'Ada', 'answer']]);
    expect(heard[1].thread).toBe(heard[0].thread);
    expect(ben.history).toHaveLength(2);
    await s.close();
  });

  it('the Captain answers from the brief when the one asked is not working, and the answer joins the brief', async () => {
    const s = await setup();
    const asha = await s.laptop('Asha', { workers: [{ name: 'Ada', provider: 'mock' }] });
    await s.laptop('Ben', { workers: [{ name: 'Lin', provider: 'mock' }] });
    let answer = '';
    await withMock(
      async (i, original) => {
        if (i.task) answer = (await callCrewTool('crew_ask', { to: 'Lin', question: 'Which names?' }, i.cwd, boxOf(i.scratch)))!;
        return original(i);
      },
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'c', tasks: [task('ui', ['ui.js'], { assignee: 'Asha' })] });
        await end;
      },
    );
    expect(answer).toBe('Captain answers: Use the names in the contracts.');
    await waitFor(() => asha.brief.text.includes('Which names? Use the names in the contracts.'));
    expect(s.hub.captainCalls).toBe(1);
    await s.close();
  });

  it('a decision reaches the brief of every laptop and the next worker', async () => {
    const s = await setup();
    await s.laptop('Asha');
    const ben = await s.laptop('Ben');
    let second = '';
    await withMock(
      async (i, original) => {
        if (i.task!.id === 'a') await callCrewTool('crew_decide', { decision: 'Prices are in cents' }, i.cwd, boxOf(i.scratch));
        else second = i.prompt;
        return original(i);
      },
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'c', tasks: [task('a', ['a.js']), task('b', ['b.js'], { dependsOn: ['a'] })] });
        await end;
      },
    );
    expect(second).toContain('Prices are in cents');
    expect(ben.brief.text).toContain('Prices are in cents');
    await s.close();
  });

  it('tells a worker who used a wrong name, and sends endless exchanges to a person', async () => {
    const s = await setup();
    const asha = await s.laptop('Asha', { workers: [{ name: 'Ada', provider: 'mock' }] });
    const ada = { role: 'worker' as const, name: 'Ada', member: asha.id, worker: `${asha.id}:1` };
    asha.link.send({ type: 'msg', draft: { from: ada, to: 'Zorro', kind: 'note', text: 'hello?' } });
    await waitFor(() => s.hub.history.length === 2);
    expect(s.hub.history[1].text).toMatch(/Nobody is called "Zorro"\. Names: captain, human, all, Ada, Asha/);

    let last = s.hub.history[0].id;
    for (let n = 0; n < 8; n++) {
      const count = s.hub.history.length;
      asha.link.send({ type: 'msg', draft: { from: ada, to: 'Ada', kind: 'answer', text: `again ${n}`, replyTo: last } });
      await waitFor(() => s.hub.history.length > count);
      last = s.hub.history.at(-1)!.id;
    }
    expect(s.hub.history.at(-1)).toMatchObject({ to: 'human' });
    expect(s.hub.history.at(-1)!.text).toMatch(/comes to you/);
    await s.close();
  });
});

describe('people steer', () => {
  it('commands work from the owner on any laptop, and nobody else', async () => {
    const s = await setup();
    const owner = await s.laptop('Asha');
    const ben = await s.laptop('Ben');
    await owner.command({ do: 'plan', goal: 'Build it' });
    expect(owner.state!.phase).toBe('review');
    await expect(ben.command({ do: 'run', plan: owner.state!.plan! })).rejects.toThrow(/Only the team owner/);
    await owner.command({ do: 'drop-plan' });
    await waitFor(() => owner.state!.phase === 'idle');
    await expect(owner.command({ do: 'plan', goal: ' ' })).rejects.toThrow(/Type what you want/);
    await expect(owner.command({ do: 'captain', captain: { member: ben.id, provider: 'codex' } })).rejects.toThrow(/does not have/);
    await owner.command({ do: 'captain', captain: { member: ben.id, provider: 'mock', model: 'practice-fast' } });
    expect(s.hub.captain).toMatchObject({ member: ben.id, model: 'practice-fast' });
    await s.close();
  });

  it('pause, move, cancel, retry and add tasks', async () => {
    const s = await setup();
    const a = await s.laptop('Asha');
    const b = await s.laptop('Ben');
    const by = (id: string): Task => s.hub.tasks.find((t) => t.id === id)!;
    let hold = true;
    await withMock(
      async (i, original) => {
        while (hold && !i.signal!.aborted) await new Promise((r) => setTimeout(r, 20));
        return i.signal!.aborted ? { ok: false, text: '', error: 'Stopped.' } : original(i);
      },
      async () => {
        await s.hub.run({ contracts: 'c', tasks: [task('one', ['1.js'], { assignee: 'Asha' }), task('two', ['2.js'], { dependsOn: ['one'] }), task('three', ['3.js'], { dependsOn: ['one'] })] });
        await waitFor(() => by('one').state === 'running');
        await a.command({ do: 'assign', taskId: 'one', member: b.id }); // while it runs
        await waitFor(() => by('one').state === 'running' && by('one').assignee === b.id);
        expect(by('one').attempts).toBe(0);
        await waitFor(() => a.running().length === 0);
        await a.command({ do: 'cancel', taskId: 'three' });
        await a.command({ do: 'pause' });
        hold = false;
        await waitFor(() => by('one').state === 'merged');
        await new Promise((r) => setTimeout(r, 200));
        expect(by('two').state).toBe('ready'); // paused: nothing new starts
        await a.command({ do: 'add-task', task: { title: 'Fix the second file', prompt: 'p', owns: ['2.js'] } });
        expect(by('fix-the-second-file').dependsOn).toEqual(['two']); // same file, so it waits
        await a.command({ do: 'resume' });
        await waitFor(() => s.hub.phase === 'finished');
        await a.command({ do: 'retry', taskId: 'three' });
        await waitFor(() => by('three').state === 'merged');
      },
    );
    await waitFor(() => s.hub.phase === 'finished');
    expect(s.hub.tasks.every((t) => t.state === 'merged')).toBe(true);
    await s.close();
  });

  it('stopping a worker by hand sends its task to someone else, and never back', async () => {
    const s = await setup();
    const a = await s.laptop('Asha');
    const b = await s.laptop('Ben');
    await withMock(
      async (i, original) => {
        if (!i.scratch.includes('crew-Asha-')) return original(i);
        await new Promise((r) => i.signal!.addEventListener('abort', r));
        return { ok: false, text: '', error: 'Stopped.' };
      },
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'c', tasks: [task('one', ['1.js'], { assignee: 'Asha' })] });
        await waitFor(() => a.running().length === 1);
        a.stopTask('one');
        await end;
        expect(s.hub.tasks[0]).toMatchObject({ state: 'merged', assignee: b.id, declined: [a.id] });
      },
    );
    await s.close();
  });

  it('shares a skill with the whole team through the repository', async () => {
    const s = await setup();
    const ben = await s.laptop('Ben');
    await ben.command({ do: 'share-skill', name: 'pixel-art', content: '---\ndescription: Pixel art\n---\n16 colours' });
    expect(existsSync(join(checkout(s.root, s.remote), '.crew/skills/pixel-art/SKILL.md'))).toBe(true);
    let prompt = '';
    await withMock(
      (i, original) => ((prompt = i.prompt), original(i)),
      async () => {
        const end = finished(s.hub);
        await s.hub.run({ contracts: 'c', tasks: [task('one', ['1.js'])] });
        await end;
      },
    );
    expect(prompt).not.toContain('pixel-art'); // the practice agent has no team tools, so it is not told of any
    await s.close();
  });

  it('a laptop that may not push says so and gets no work', async () => {
    const s = await setup();
    await s.laptop('Asha');
    const { Agent } = await import('../src/core/agent.js');
    const original = (Agent.prototype as any).prepareRepo;
    (Agent.prototype as any).prepareRepo = async function () {
      this.remote = '/nowhere/at/all.git';
      return original.call(this);
    };
    const ben = await s.laptop('Ben');
    (Agent.prototype as any).prepareRepo = original;
    await waitFor(() => !!ben.problem);
    await waitFor(() => s.hub.members.get(ben.id)!.workers.length === 0);
    expect(ben.problem).toMatch(/cannot get the repository/);
    (ben as any).remote = s.remote;
    await ben.checkAgain();
    await waitFor(() => s.hub.members.get(ben.id)!.workers.length === 1);
    await s.close();
  });
});
