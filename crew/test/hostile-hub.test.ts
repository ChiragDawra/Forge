// A main laptop that wants to do harm: what it may never get from another laptop.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Agent, AgentOptions, ApprovalRequest } from '../src/core/agent.js';
import type { Profile } from '../src/core/connectors.js';
import { newTask } from '../src/core/plan.js';
import type { HubToAgent, Task } from '../src/core/protocol.js';
import { setup, sh, task, tmp, withMock } from './helpers.js';

let s: Awaited<ReturnType<typeof setup>>;
afterEach(() => s?.close());

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A laptop whose person says no to everything, and a folder of theirs outside the app. */
async function victim(more: Partial<Profile> = {}, options: Partial<AgentOptions> = {}) {
  s = await setup();
  const workdir = tmp('crew-victim-');
  const asked: ApprovalRequest[] = [];
  const agent = await s.laptop('Asha', { autoApprove: false, ...more }, { workdir, approve: async (r) => (asked.push(r), false), ...options });
  const documents = join(tmp('crew-home-'), 'documents');
  mkdirSync(documents);
  writeFileSync(join(documents, 'thesis.txt'), 'years of work');
  const send = (m: HubToAgent) => s.hub.link.send(s.hub.members.get(agent.id)!.peer!, m);
  /** What to add to a name in `folder` to end up at the documents. */
  const escape = (folder: string, name: string) => `x/${relative(join(workdir, folder, `${name}x`), documents)}`;
  return { agent, asked, documents, send, escape };
}

const job = (agent: Agent, more: object = {}): HubToAgent => ({ type: 'job', job: { jobId: 'a1', kind: 'answer', provider: 'mock', prompt: 'hi', schema: {}, askedBy: agent.id, ...more } });

describe('a hostile main laptop', () => {
  it('cannot delete a folder with the number of a job', async () => {
    const v = await victim({ autoApprove: true });
    v.send(job(v.agent, { jobId: v.escape('scratch', 'job-') }));
    await pause(1500);
    expect(existsSync(join(v.documents, 'thesis.txt'))).toBe(true);
  });

  it('cannot delete a folder with the id or lease of a task', async () => {
    const v = await victim({ autoApprove: true });
    const t = { ...newTask(task('api', ['src/**']) as never), state: 'offered', branch: 'crew/api' } as Task;
    v.send({ type: 'offer', task: { ...t, lease: v.escape('worktrees', 'api-') as never }, workerId: v.agent.workers[0].id });
    await pause(2500);
    expect(existsSync(join(v.documents, 'thesis.txt'))).toBe(true);
  });

  it('cannot make a laptop overwrite a branch that is not of this app', async () => {
    const v = await victim({ autoApprove: true });
    const before = sh(s.root, 'ls-remote', s.remote, 'refs/heads/main');
    const t: Task = { ...newTask(task('api', ['src/api.ts']) as never), state: 'offered', lease: 1, branch: 'main', assignee: v.agent.id, worker: v.agent.workers[0].id };
    s.hub.tasks.push(t); // or this hub would take the task back
    v.send({ type: 'offer', task: t, workerId: t.worker! });
    await pause(2500);
    expect(sh(s.root, 'ls-remote', s.remote, 'refs/heads/main')).toBe(before);
  });

  it('cannot skip the question by saying that the person asked for it', async () => {
    const v = await victim();
    let ran = 0;
    await withMock(async (i, original) => (ran++, original(i)), async () => {
      v.send(job(v.agent));
      await pause(1000);
    });
    expect(v.asked).toHaveLength(1);
    expect(ran).toBe(0);
  });

  it('does not make the person confirm what they just asked for', async () => {
    const v = await victim();
    await v.agent.command({ do: 'plan', goal: 'A page that greets the visitor' });
    expect(s.hub.phase).toBe('review');
    expect(v.asked).toEqual([]);
    v.send(job(v.agent, { kind: 'plan' })); // the plan is there, so this is not part of it
    await pause(600);
    expect(v.asked).toHaveLength(1);
  });

  it('cannot use a laptop as if it were a phone while phone access is off', async () => {
    const calls: string[] = [];
    const v = await victim({}, { onPhone: async (m) => void calls.push(m) });
    v.send({ type: 'phones', n: 1 });
    v.send({ type: 'phone-call', id: 'p1', method: 'answer', args: ['some-question', true] });
    await pause(600);
    expect(calls).toEqual([]);
    expect(v.agent.phones).toBe(0);
  });
});
