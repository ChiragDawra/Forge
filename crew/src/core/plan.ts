// The main orchestrator is called once per goal. It gets a compact view (goal, file
// list, roster) and returns contracts plus tasks as structured JSON. Everything after
// that (scheduling, merging, conflict repair, status) is plain code, so it costs no tokens.
import { globsOverlap, matchesAny } from './glob.js';
import type { MemberInfo, ProviderId, Task } from './protocol.js';

export interface PlannedTask {
  id: string;
  title: string;
  prompt: string;
  owns: string[];
  dependsOn: string[];
  assignee?: string;
  provider?: string;
}

export interface Plan {
  contracts: string;
  tasks: PlannedTask[];
}

export const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['contracts', 'tasks'],
  properties: {
    contracts: { type: 'string', description: 'Markdown: shared interfaces, file layout, names, data shapes and commands every task must follow.' },
    tasks: {
      type: 'array',
      minItems: 1,
      maxItems: 24,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'title', 'prompt', 'owns', 'dependsOn'],
        properties: {
          id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,30}$' },
          title: { type: 'string' },
          prompt: { type: 'string', description: 'Self-contained instructions for the worker.' },
          owns: { type: 'array', minItems: 1, items: { type: 'string' }, description: 'Paths or globs this task alone may change.' },
          dependsOn: { type: 'array', items: { type: 'string' } },
          assignee: { type: 'string', description: 'Member name, optional.' },
          provider: { type: 'string', enum: ['claude', 'antigravity', 'codex', 'opencode', 'mock'] },
        },
      },
    },
  },
} as const;

export function planPrompt(goal: string, repoMap: string, roster: MemberInfo[]): string {
  const team = roster.map((m) => `- ${m.name}: ${m.providers.map((p) => p.id + (p.model ? ` (${p.model})` : '')).join(', ') || 'no providers'}${m.connectors.length ? `; connectors: ${m.connectors.join(', ')}` : ''}`).join('\n');
  return [
    'You are the lead planner for a team of AI coding agents on different laptops. Do not write code. Plan only.',
    '',
    `Goal: ${goal}`,
    '',
    'Team (one line per laptop, with the coding CLIs each one has):',
    team,
    '',
    'Files in the repository (paths only):',
    repoMap || '(empty repository)',
    '',
    'Return JSON with:',
    '1. contracts: the shared decisions every worker must follow: folder layout, module names, exported function and type signatures, API routes and payloads, env variable names, and the commands to run and test. Keep it under 120 lines.',
    '2. tasks: split the work so each task changes a separate set of files. "owns" lists the paths or globs only that task may touch; no two tasks may own the same file. Shared root files such as package.json belong to exactly one task. Use dependsOn when a task needs another task merged first. Give each task a prompt a worker can follow without seeing the others.',
    'Prefer 2 to 8 tasks, sized so each takes one agent 10 to 40 minutes. Assign tasks to members and providers that suit them, and spread the work across laptops.',
  ].join('\n');
}

/** Validate the orchestrator's plan. Returns a list of problems; empty means valid. */
export function validatePlan(plan: Plan, repoFiles: string[] = []): string[] {
  const problems: string[] = [];
  if (!plan || typeof plan.contracts !== 'string' || !Array.isArray(plan.tasks)) return ['The plan is not in the expected shape.'];
  const ids = new Set<string>();
  for (const t of plan.tasks) {
    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(t.id)) problems.push(`Task id "${t.id}" is not valid.`);
    if (ids.has(t.id)) problems.push(`Task id "${t.id}" is used twice.`);
    ids.add(t.id);
    if (!t.owns?.length) problems.push(`Task ${t.id} owns no files.`);
    for (const g of t.owns ?? []) if (g.includes('..') || g.startsWith('/') || /^[A-Za-z]:/.test(g)) problems.push(`Task ${t.id} owns a path outside the repo: ${g}`);
  }
  for (const t of plan.tasks) for (const d of t.dependsOn ?? []) if (!ids.has(d)) problems.push(`Task ${t.id} depends on unknown task ${d}.`);

  // No cycles.
  const state = new Map<string, number>();
  const byId = new Map(plan.tasks.map((t) => [t.id, t]));
  const visit = (id: string): boolean => {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2) return false;
    state.set(id, 1);
    for (const d of byId.get(id)?.dependsOn ?? []) if (byId.has(d) && visit(d)) return true;
    state.set(id, 2);
    return false;
  };
  for (const t of plan.tasks) if (visit(t.id)) {
    problems.push('The task dependencies form a loop.');
    break;
  }

  // One owner per file.
  for (let a = 0; a < plan.tasks.length; a++)
    for (let b = a + 1; b < plan.tasks.length; b++) {
      const A = plan.tasks[a];
      const B = plan.tasks[b];
      const clash = A.owns.find((ga) => B.owns.some((gb) => globsOverlap(ga, gb))) ?? repoFiles.find((f) => matchesAny(f, A.owns) && matchesAny(f, B.owns));
      if (clash) problems.push(`Tasks ${A.id} and ${B.id} both own ${clash}.`);
    }
  return problems;
}

const PROVIDERS: ProviderId[] = ['claude', 'antigravity', 'codex', 'opencode', 'mock'];

/**
 * Turn a valid plan into tasks and pick a member and provider for each.
 * Keeps the planner's choice when that member has that provider; otherwise
 * spreads tasks across members by current load.
 */
export function toTasks(plan: Plan, roster: MemberInfo[]): Task[] {
  const load = new Map(roster.map((m) => [m.id, 0]));
  return plan.tasks.map((p) => {
    const named = roster.find((m) => m.name.toLowerCase() === (p.assignee ?? '').toLowerCase());
    let member = named && named.providers.length ? named : undefined;
    if (!member) member = [...roster].filter((m) => m.providers.length).sort((a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0))[0];
    if (member) load.set(member.id, (load.get(member.id) ?? 0) + 1);
    const wanted = PROVIDERS.includes(p.provider as ProviderId) ? (p.provider as ProviderId) : undefined;
    const provider = member?.providers.find((x) => x.id === wanted)?.id ?? member?.providers[0]?.id;
    return {
      id: p.id,
      title: p.title,
      prompt: p.prompt,
      owns: p.owns,
      dependsOn: p.dependsOn ?? [],
      assignee: member?.id,
      provider,
      state: 'waiting',
      branch: `crew/${p.id}`,
      attempts: 0,
    };
  });
}

/** The prompt a worker CLI gets. Contracts plus its own task, nothing about other tasks. */
export function workerPrompt(task: Task, contracts: string): string {
  return [
    `You are one of several AI agents building a shared project. Your task: ${task.title}`,
    '',
    task.prompt,
    '',
    `You may only create or change these paths: ${task.owns.join(', ')}. Changes anywhere else are thrown away.`,
    `Write a short handoff note at .crew/notes/${task.id}.md: what you built, the exact names other tasks can use, and anything left undone. Keep it under 30 lines.`,
    'Follow these team contracts exactly. If a contract is wrong, say so in your note instead of changing it:',
    '',
    contracts,
  ].join('\n');
}

export function fixPrompt(task: Task): string {
  return [
    `Your branch ${task.fixOf} has merge conflicts with the team's integration branch. The conflicts are already in the files.`,
    'Resolve every conflict so both sides\' intended behaviour is kept, remove all conflict markers, and make sure the code still builds.',
    `Only change files inside: ${task.owns.join(', ')}.`,
  ].join('\n');
}
