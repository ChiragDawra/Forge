// The hub runs on the team owner's laptop. It is the main orchestrator's desk:
// it asks the chosen orchestrator provider for one plan, then does all scheduling,
// merging and repair in plain code, reading only the short summaries that each
// laptop's mini orchestrator sends back.
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HubLink } from './link.js';
import { commit, defaultBranch, ensureClone, git, merge, remoteBranchExists, repoMap } from './git.js';
import { PLAN_SCHEMA, planPrompt, toTasks, validatePlan, type Plan } from './plan.js';
import type { AgentToHub, MemberInfo, ProviderId, Task } from './protocol.js';

export interface HubOptions {
  relay: string;
  team: string;
  passcode: string;
  /** Git remote every member can push to, e.g. a GitHub repo they are all collaborators on. */
  remote: string;
  workdir: string;
  teamName?: string;
  integration?: string;
  log?: (line: string) => void;
  planTimeoutMs?: number;
}

interface Member extends MemberInfo {
  running: number;
  /** Providers that hit a usage limit, with the time they may be used again. */
  cooldown: Map<ProviderId, number>;
}

export const LIMIT_COOLDOWN_MS = 30 * 60_000;

export class Hub extends EventEmitter {
  readonly link: HubLink;
  readonly members = new Map<string, Member>();
  tasks: Task[] = [];
  contracts = '';
  orchestrator?: { member: string; provider: ProviderId };
  private repo: string;
  private integration: string;
  private mergeQueue: Promise<void> = Promise.resolve();
  private planWaiters = new Map<string, (m: Extract<AgentToHub, { type: 'plan-result' }>) => void>();
  private declined = new Map<string, Set<string>>();
  private log: (l: string) => void;
  private ticker?: NodeJS.Timeout;

  constructor(private o: HubOptions) {
    super();
    this.link = new HubLink(o.relay, o.team, o.passcode);
    this.repo = join(o.workdir, 'hub-repo');
    this.integration = o.integration ?? 'crew/integration';
    this.log = o.log ?? (() => {});
  }

  async start(): Promise<void> {
    await ensureClone(this.o.remote, this.repo);
    if (!(await remoteBranchExists(this.repo, this.integration))) {
      const base = await defaultBranch(this.repo);
      const hasBase = await remoteBranchExists(this.repo, base);
      if (hasBase) await git(this.repo, ['checkout', '-B', this.integration, `origin/${base}`]);
      else {
        await git(this.repo, ['checkout', '--orphan', this.integration]);
        await writeFile(join(this.repo, 'CREW_CONTRACTS.md'), '# Contracts\n\nNot planned yet.\n');
        await git(this.repo, ['add', 'CREW_CONTRACTS.md']);
        await commit(this.repo, 'crew: start integration branch');
      }
      await git(this.repo, ['push', '-u', 'origin', this.integration]);
    }
    await git(this.repo, ['checkout', '-B', this.integration, `origin/${this.integration}`]);

    this.link.on('join', (id: string, name: string) => this.log(`${name} connected`));
    this.link.on('leave', (id: string) => {
      const m = this.members.get(id);
      this.members.delete(id);
      if (m) this.log(`${m.name} left`);
      // Its unfinished tasks go back in the pool and are spread across the other laptops.
      for (const t of this.tasks)
        if (t.assignee === id && (t.state === 'offered' || t.state === 'running')) {
          t.state = 'ready';
          t.assignee = undefined;
          t.resume = true;
          this.log(`${t.id} moved off ${m?.name ?? 'a laptop that left'}`);
        }
      this.schedule();
    });
    this.link.on('message', (from: string, m: AgentToHub) => this.onMessage(from, m));
    await this.link.open();
    // Re-check every minute so providers come back after their cooldown.
    this.ticker = setInterval(() => this.tasks.some((t) => t.state === 'ready') && this.schedule(), 60_000);
    this.ticker.unref();
  }

  /** Who should orchestrate: any connected member's provider, including the owner's own. */
  setOrchestrator(memberId: string, provider: ProviderId): void {
    const m = this.members.get(memberId);
    if (!m?.providers.some((p) => p.id === provider)) throw new Error('That member does not have that provider.');
    this.orchestrator = { member: memberId, provider };
    this.emit('update');
  }

  roster(): MemberInfo[] {
    return [...this.members.values()].map(({ running, ...m }) => ({ ...m, busy: running > 0 }));
  }

  /** One orchestrator call (plus one retry only if its plan breaks the rules). */
  async plan(goal: string): Promise<{ plan: Plan; problems: string[] }> {
    if (!this.orchestrator) throw new Error('Pick an orchestrator first.');
    await git(this.repo, ['fetch', 'origin']);
    await git(this.repo, ['reset', '--hard', `origin/${this.integration}`]);
    const map = await repoMap(this.repo);
    const files = map.split('\n');
    let prompt = planPrompt(goal, map, this.roster());
    let plan = (await this.askPlanner(prompt)) as Plan;
    let problems = validatePlan(plan, files);
    if (problems.length) {
      this.log('Plan broke a rule, asking once more');
      prompt += `\n\nYour previous plan had these problems. Fix them:\n- ${problems.join('\n- ')}`;
      plan = (await this.askPlanner(prompt)) as Plan;
      problems = validatePlan(plan, files);
    }
    return { plan, problems };
  }

  private askPlanner(prompt: string): Promise<unknown> {
    const o = this.orchestrator!;
    const jobId = randomBytes(6).toString('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.planWaiters.delete(jobId);
        reject(new Error('The orchestrator did not answer in time.'));
      }, this.o.planTimeoutMs ?? 15 * 60_000);
      this.planWaiters.set(jobId, (m) => {
        clearTimeout(timer);
        if (m.ok) resolve(m.output);
        else reject(new Error(m.error ?? 'Planning failed.'));
      });
      this.link.send(o.member, { type: 'plan-request', jobId, provider: o.provider, prompt, schema: PLAN_SCHEMA });
    });
  }

  /** Commit the contracts to the integration branch and start handing out tasks. */
  async run(plan: Plan): Promise<void> {
    const problems = validatePlan(plan);
    if (problems.length) throw new Error(problems.join(' '));
    this.contracts = plan.contracts;
    this.tasks = toTasks(plan, this.roster());
    await git(this.repo, ['fetch', 'origin']);
    await git(this.repo, ['reset', '--hard', `origin/${this.integration}`]);
    await writeFile(join(this.repo, 'CREW_CONTRACTS.md'), plan.contracts.trim() + '\n');
    await mkdir(join(this.repo, '.crew'), { recursive: true });
    await writeFile(join(this.repo, '.crew', 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
    await git(this.repo, ['add', 'CREW_CONTRACTS.md', '.crew/plan.json']);
    if ((await git(this.repo, ['diff', '--cached', '--name-only'])).trim()) await commit(this.repo, 'crew: contracts and plan');
    await git(this.repo, ['push', 'origin', this.integration]);
    this.schedule();
  }

  private onMessage(from: string, m: AgentToHub): void {
    if (m.type === 'hello') {
      const capacity = Math.max(1, m.providers.length);
      this.members.set(from, { id: from, name: m.name, providers: m.providers, connectors: m.connectors, busy: false, running: 0, cooldown: this.members.get(from)?.cooldown ?? new Map() });
      void capacity;
      this.link.send(from, { type: 'welcome', teamName: this.o.teamName ?? this.o.team, remote: this.o.remote, integration: this.integration, orchestrator: this.orchestrator });
      this.log(`${m.name} shared ${m.providers.map((p) => p.id).join(', ') || 'no providers'}`);
      this.schedule();
      return;
    }
    if (m.type === 'plan-result') {
      this.planWaiters.get(m.jobId)?.(m);
      this.planWaiters.delete(m.jobId);
      return;
    }
    const t = this.tasks.find((x) => x.id === (m as { taskId: string }).taskId);
    const member = this.members.get(from);
    if (!t || t.assignee !== from) return;
    if (m.type === 'accept') {
      t.state = 'running';
      if (member) member.running++;
    } else if (m.type === 'decline') {
      t.state = 'ready';
      if (!this.declined.has(t.id)) this.declined.set(t.id, new Set());
      this.declined.get(t.id)!.add(from);
      t.assignee = undefined;
      this.log(`${member?.name ?? from} declined ${t.id}`);
    } else if (m.type === 'progress') {
      this.emit('progress', t.id, m.line.slice(0, 300));
      return;
    } else if (m.type === 'result') {
      if (member) member.running = Math.max(0, member.running - 1);
      t.summary = m.summary.slice(0, 800);
      if (m.reverted?.length) this.log(`${t.id}: threw away changes outside its files: ${m.reverted.slice(0, 5).join(', ')}`);
      if (!m.ok && m.limited && member) {
        // A usage limit is not the task's fault: park that provider and hand the task on at once.
        const p = m.provider ?? t.provider;
        if (p) member.cooldown.set(p, Date.now() + LIMIT_COOLDOWN_MS);
        t.state = 'ready';
        t.assignee = undefined;
        t.resume = !!m.wip || t.resume;
        this.log(`${member.name}'s ${p ?? 'CLI'} hit a usage limit on ${t.id}; moving it${m.wip ? ' with its saved progress' : ''}`);
      } else if (m.ok) {
        t.state = 'done';
        t.commit = m.commit;
        this.enqueueMerge(t);
      } else {
        t.attempts++;
        t.error = m.error?.slice(0, 600);
        t.state = t.attempts < 2 ? 'ready' : 'failed';
        this.log(`${t.id} failed: ${t.error ?? 'unknown error'}`);
      }
    }
    this.schedule();
  }

  private enqueueMerge(t: Task): void {
    this.mergeQueue = this.mergeQueue.then(() => this.mergeTask(t)).catch((e) => this.log(`merge error: ${String(e)}`));
  }

  private async mergeTask(t: Task): Promise<void> {
    // A fix task repairs another task's branch; merge that branch.
    const target = t.fixOf ? this.tasks.find((x) => x.branch === t.fixOf) : t;
    if (!target) return;
    await git(this.repo, ['fetch', 'origin']);
    await git(this.repo, ['reset', '--hard', `origin/${this.integration}`]);
    const ok = await merge(this.repo, `origin/${target.branch}`, `crew: merge ${target.id} (${target.title})`);
    if (ok) {
      await git(this.repo, ['push', 'origin', this.integration]);
      target.state = 'merged';
      if (t !== target) t.state = 'merged';
      this.log(`merged ${target.id}`);
    } else {
      // Conflict: hand the repair to the same laptop, not the orchestrator.
      const n = this.tasks.filter((x) => x.fixOf === target.branch).length + 1;
      if (n > 2) {
        target.state = 'failed';
        target.error = 'Merge conflicts were not resolved after two tries.';
      } else {
        this.tasks.push({
          id: `${target.id}-fix${n}`,
          title: `Resolve merge conflicts in ${target.id}`,
          prompt: '',
          owns: target.owns,
          dependsOn: [],
          assignee: target.assignee,
          provider: target.provider,
          state: 'ready',
          branch: target.branch,
          fixOf: target.branch,
          attempts: 0,
        });
        this.log(`${target.id} conflicts with the integration branch; asked its laptop to fix it`);
      }
    }
    this.schedule();
  }

  /** Plain-code scheduler: unlock tasks whose dependencies merged, offer within each laptop's capacity. */
  schedule(): void {
    const merged = new Set(this.tasks.filter((t) => t.state === 'merged').map((t) => t.id));
    for (const t of this.tasks) if (t.state === 'waiting' && t.dependsOn.every((d) => merged.has(d))) t.state = 'ready';

    const now = Date.now();
    const usable = (x: Member) => x.providers.filter((p) => (x.cooldown.get(p.id) ?? 0) <= now);
    for (const t of this.tasks.filter((x) => x.state === 'ready')) {
      let m = t.assignee ? this.members.get(t.assignee) : undefined;
      if (m && !usable(m).length) m = undefined;
      const capacity = (x: Member) => usable(x).length;
      const offeredTo = (x: Member) => this.tasks.filter((y) => y.assignee === x.id && (y.state === 'offered' || y.state === 'running')).length;
      if (!m) {
        const refused = this.declined.get(t.id) ?? new Set();
        m = [...this.members.values()]
          .filter((x) => usable(x).length && !refused.has(x.id))
          .sort((a, b) => offeredTo(a) / capacity(a) - offeredTo(b) / capacity(b))[0];
        if (!m) continue;
        t.assignee = m.id;
        if (!usable(m).some((p) => p.id === t.provider)) t.provider = usable(m)[0]?.id;
      }
      if (offeredTo(m) >= capacity(m)) continue;
      if (!usable(m).some((p) => p.id === t.provider)) t.provider = usable(m)[0]?.id;
      t.state = 'offered';
      this.link.send(m.id, { type: 'offer', task: t, contracts: this.contracts });
    }
    this.link.broadcast({ type: 'board', tasks: this.tasks.map(({ id, title, state, assignee, provider }) => ({ id, title, state, assignee, provider })) });
    this.emit('update');
    if (this.tasks.length && this.tasks.every((t) => t.state === 'merged' || t.state === 'failed')) this.emit('finished', this.tasks);
  }

  close(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.link.close();
  }
}
