// The agent is each laptop's mini orchestrator. It owns its laptop's providers:
// it asks its person before taking work, picks which local CLI runs each task,
// runs up to one task per provider at a time in separate git worktrees, throws away
// edits outside the task's files, pushes the branch, and sends the main orchestrator
// only a short summary. The full detail stays in the branch and its handoff note.
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentLink } from './link.js';
import { changedFiles, commit, ensureClone, git, revertFiles } from './git.js';
import { matchesAny } from './glob.js';
import { fixPrompt, workerPrompt } from './plan.js';
import { getDriver } from './drivers/index.js';
import { isLimitError } from './drivers/types.js';
import { remoteBranchExists } from './git.js';
import type { Connector, Profile } from './connectors.js';
import type { HubToAgent, ProviderId, ProviderInfo, Task } from './protocol.js';

export type ApprovalRequest =
  | { kind: 'task'; task: Task; provider: ProviderId }
  | { kind: 'plan'; provider: ProviderId; promptChars: number };

export interface AgentOptions {
  relay: string;
  team: string;
  passcode: string;
  workdir: string;
  profile: Profile;
  providers: ProviderInfo[];
  /** Ask the person on this laptop. Resolve true to accept. */
  approve: (req: ApprovalRequest) => Promise<boolean>;
  log?: (line: string) => void;
  taskTimeoutMs?: number;
  /** Path to the built crew CLI (dist/cli.js); enables the team-memory connector. */
  crewCli?: string;
}

export class Agent extends EventEmitter {
  readonly link: AgentLink;
  private repo: string;
  private remote = '';
  private integration = 'crew/integration';
  private busy = new Map<ProviderId, string>();
  /** Local providers resting after a usage limit. The mini orchestrator tries another local CLI first. */
  private resting = new Map<ProviderId, number>();
  private queue: { task: Task; contracts: string }[] = [];
  private log: (l: string) => void;
  private chain: Promise<void> = Promise.resolve();
  board: Pick<Task, 'id' | 'title' | 'state' | 'assignee' | 'provider'>[] = [];

  constructor(private o: AgentOptions) {
    super();
    this.link = new AgentLink(o.relay, o.team, o.passcode, o.profile.name);
    this.repo = join(o.workdir, 'repo');
    this.log = o.log ?? (() => {});
  }

  async start(): Promise<void> {
    this.link.on('message', (m: HubToAgent) => void this.onMessage(m).catch((e) => this.log(`error: ${String(e)}`)));
    this.link.on('hub-left', () => this.log('The team owner went offline. Waiting for them to come back.'));
    await this.link.open();
    this.link.send({ type: 'hello', name: this.o.profile.name, providers: this.o.providers, connectors: this.o.profile.connectors.map((c) => c.name) });
  }

  /** Serialize git operations on the shared clone; the CLIs themselves run in parallel. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn);
    this.chain = p.then(() => undefined, () => undefined);
    return p;
  }

  private async onMessage(m: HubToAgent): Promise<void> {
    if (m.type === 'welcome') {
      this.remote = m.remote;
      this.integration = m.integration;
      await this.serial(() => ensureClone(this.remote, this.repo));
      this.log(`Joined ${m.teamName}`);
      this.emit('welcome', m);
    } else if (m.type === 'board') {
      this.board = m.tasks;
      this.emit('board', m.tasks);
    } else if (m.type === 'plan-request') {
      const ok = await this.o.approve({ kind: 'plan', provider: m.provider, promptChars: m.prompt.length });
      if (!ok) return this.link.send({ type: 'plan-result', jobId: m.jobId, ok: false, error: 'The orchestrator laptop declined to plan.' });
      await this.serial(async () => {
        await git(this.repo, ['fetch', 'origin']);
        await git(this.repo, ['checkout', '-B', this.integration, `origin/${this.integration}`]);
      });
      const r = await getDriver(m.provider).run({
        cwd: this.repo,
        prompt: m.prompt,
        schema: m.schema,
        scratch: join(this.o.workdir, 'scratch', `plan-${m.jobId}`),
        model: this.o.profile.models?.[m.provider],
        preferSubscription: this.o.profile.preferSubscription ?? true,
        timeoutMs: this.o.taskTimeoutMs,
      });
      this.link.send({ type: 'plan-result', jobId: m.jobId, ok: r.ok && r.structured !== undefined, output: r.structured, error: r.error ?? (r.structured === undefined ? 'No structured plan came back.' : undefined) });
    } else if (m.type === 'offer') {
      this.queue.push({ task: m.task, contracts: m.contracts });
      this.pump();
    }
  }

  /** Pick a free local provider: the one the hub suggested, otherwise any free one. */
  private pickProvider(t: Task): ProviderId | undefined {
    const now = Date.now();
    const free = this.o.providers.map((p) => p.id).filter((id) => !this.busy.has(id) && (this.resting.get(id) ?? 0) <= now);
    if (t.provider && free.includes(t.provider)) return t.provider;
    return free[0];
  }

  private pump(): void {
    while (this.queue.length) {
      const next = this.queue[0];
      const provider = this.pickProvider(next.task);
      if (!provider) return;
      this.queue.shift();
      this.busy.set(provider, next.task.id);
      void this.handle(next.task, next.contracts, provider).finally(() => {
        this.busy.delete(provider);
        this.pump();
      });
    }
  }

  private async handle(task: Task, contracts: string, provider: ProviderId): Promise<void> {
    const ok = await this.o.approve({ kind: 'task', task, provider });
    if (!ok) return this.link.send({ type: 'decline', taskId: task.id });
    this.link.send({ type: 'accept', taskId: task.id });
    try {
      let r = await this.runTask(task, contracts, provider);
      if (r.limited) {
        this.resting.set(provider, Date.now() + 30 * 60_000);
        // Mini orchestrator first tries another CLI on this same laptop.
        const other = this.o.providers.map((p) => p.id).find((id) => id !== provider && !this.busy.has(id) && (this.resting.get(id) ?? 0) <= Date.now());
        if (other) {
          this.log(`${task.id}: ${provider} hit its limit, continuing with ${other}`);
          this.busy.set(other, task.id);
          try {
            r = await this.runTask({ ...task, resume: r.wip || task.resume }, contracts, other);
            if (r.limited) this.resting.set(other, Date.now() + 30 * 60_000);
          } finally {
            this.busy.delete(other);
          }
        }
      }
      this.link.send({ type: 'result', taskId: task.id, ...r });
    } catch (e) {
      this.link.send({ type: 'result', taskId: task.id, ok: false, summary: '', error: String((e as Error).message ?? e).slice(0, 600) });
    }
  }

  private async runTask(task: Task, contracts: string, provider: ProviderId): Promise<{ ok: boolean; summary: string; commit?: string; error?: string; reverted?: string[]; provider: ProviderId; limited?: boolean; wip?: boolean }> {
    const wt = join(this.o.workdir, 'worktrees', task.id);
    const scratch = join(this.o.workdir, 'scratch', task.id);
    const isFix = !!task.fixOf;
    const allowed = [...task.owns, `.crew/notes/${task.fixOf ? task.fixOf.replace(/^crew\//, '') : task.id}.md`];

    // Prepare a clean worktree.
    const before = new Map<string, Buffer | null>();
    await this.serial(async () => {
      await git(this.repo, ['fetch', 'origin']);
      if (existsSync(wt)) await git(this.repo, ['worktree', 'remove', '--force', wt], true);
      await git(this.repo, ['worktree', 'prune']);
      if (isFix) {
        await git(this.repo, ['worktree', 'add', '-B', `work/${task.id}`, wt, `origin/${task.fixOf}`]);
        await git(wt, ['merge', '--no-ff', '--no-commit', `origin/${this.integration}`], true);
        // Remember the merged state so only the CLI's own out-of-scope edits are undone.
        for (const f of await changedFiles(wt)) before.set(f, existsSync(join(wt, f)) ? await readFile(join(wt, f)) : null);
      } else if (task.resume && (await remoteBranchExists(this.repo, task.branch))) {
        // Another laptop saved partial work: continue from it, on top of the latest integration.
        await git(this.repo, ['worktree', 'add', '-B', `work/${task.id}`, wt, `origin/${task.branch}`]);
        await git(wt, ['merge', '--no-edit', `origin/${this.integration}`], true);
        await git(wt, ['merge', '--abort'], true);
      } else {
        await git(this.repo, ['worktree', 'add', '-B', `work/${task.id}`, wt, `origin/${this.integration}`]);
      }
    });

    const driver = getDriver(provider);
    this.log(`${task.id}: running with ${provider}`);
    const result = await driver.run({
      cwd: wt,
      prompt: isFix ? fixPrompt(task) : workerPrompt(task, contracts) + (task.resume ? '\n\nAnother agent started this task and its partial work is already in these files. Read what is there and finish it; do not start over.' : ''),
      connectors: [...this.o.profile.connectors, ...this.memoryConnector(wt)],
      model: this.o.profile.models?.[provider],
      scratch,
      task,
      preferSubscription: this.o.profile.preferSubscription ?? true,
      timeoutMs: this.o.taskTimeoutMs,
      onLog: (line) => this.link.send({ type: 'progress', taskId: task.id, line: line.slice(0, 300) }),
    });

    return this.serial(async () => {
      try {
        const limited = isLimitError(result);
        if (!result.ok && !limited) return { ok: false, summary: result.text.slice(0, 600), error: result.error ?? 'The CLI reported an error.', provider };
        const changed = await changedFiles(wt);
        const outside = changed.filter((f) => !matchesAny(f, allowed) && !before.has(f));
        await revertFiles(wt, outside);
        // Out-of-scope edits to files that were already part of the merge go back to the merged version.
        for (const [f, buf] of before) {
          if (matchesAny(f, allowed)) continue;
          const now = existsSync(join(wt, f)) ? await readFile(join(wt, f)) : null;
          if ((now === null) !== (buf === null) || (now && buf && !now.equals(buf))) {
            if (buf === null) await rm(join(wt, f), { force: true });
            else await writeFile(join(wt, f), buf);
            outside.push(f);
          }
        }
        await git(wt, ['add', '-A']);
        const staged = (await git(wt, ['diff', '--cached', '--name-only'])).trim();
        if (limited) {
          // Save partial work so whichever laptop takes over continues from it.
          if (staged && !isFix) {
            await commit(wt, `crew(${task.id}): partial work before ${provider} hit its usage limit`);
            await git(wt, ['push', '--force', 'origin', `HEAD:refs/heads/${task.branch}`]);
          }
          return { ok: false, limited: true, wip: !!staged && !isFix, summary: '', error: result.error ?? 'Usage limit reached.', provider, reverted: outside };
        }
        if (!staged && !isFix) return { ok: false, summary: result.text.slice(0, 600), error: 'The CLI finished without changing any of its files.', reverted: outside, provider };
        if (isFix) {
          const markers = (await git(wt, ['grep', '-l', '-E', '^(<<<<<<<|>>>>>>>) ', '--cached'], true)).trim();
          if (markers) return { ok: false, summary: '', error: `Conflict markers are still in: ${markers.split('\n').join(', ')}`, reverted: outside, provider };
        }
        await commit(wt, isFix ? `crew: resolve conflicts for ${task.fixOf}` : `crew(${task.id}): ${task.title}\n\nRun by ${provider} on ${this.o.profile.name}'s laptop.`);
        const target = isFix ? task.fixOf! : task.branch;
        // A task branch belongs to one task, so a retry may replace it; a fix only adds a merge commit.
        await git(wt, ['push', ...(isFix ? [] : ['--force']), 'origin', `HEAD:refs/heads/${target}`]);
        const sha = (await git(wt, ['rev-parse', 'HEAD'])).trim();
        const files = staged.split('\n').filter(Boolean);
        const summary = `${result.text.slice(0, 500)}\nFiles: ${files.slice(0, 12).join(', ')}${files.length > 12 ? ` and ${files.length - 12} more` : ''}`;
        return { ok: true, summary, commit: sha, reverted: outside, provider };
      } finally {
        await git(this.repo, ['worktree', 'remove', '--force', wt], true);
        await rm(scratch, { recursive: true, force: true });
      }
    });
  }

  /** The built-in team-memory connector, when the crew CLI is available to start it. */
  private memoryConnector(worktree: string): Connector[] {
    const cli = this.o.crewCli ?? process.env.FORGE_CREW_CLI;
    if (!cli) return [];
    return [{ name: 'crew-memory', command: process.execPath, args: [cli, 'memory-mcp', '--repo', worktree] }];
  }

  close(): void {
    this.link.close();
  }
}
