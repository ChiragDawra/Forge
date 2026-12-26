// Everything a model is asked for, and the rules its answer must pass. The Captain is
// called once per goal; scheduling, merging, repair and status after that are plain code.
import { globsOverlap, matchesAny } from './glob.js';
import type { MemberInfo, SplitPart, Task, TeamState } from './protocol.js';
import { PROVIDER_IDS, type ProviderId } from './providers.js';

export interface PlannedTask {
  id: string;
  title: string;
  prompt: string;
  owns: string[];
  dependsOn: string[];
  role?: string;
  assignee?: string;
  provider?: string;
  model?: string;
  split?: boolean;
}

export interface Hire {
  role: string;
  /** Laptop by name. */
  member: string;
  provider: string;
  model?: string;
}

export interface Plan {
  contracts: string;
  hires?: Hire[];
  tasks: PlannedTask[];
}

/** The most tasks one plan may have, whoever wrote it. */
export const MAX_TASKS = 120;

/** How many tasks to ask the Captain for: enough that nobody waits, without cutting work into crumbs. */
export function taskRange(workers: number): [number, number] {
  const most = Math.min(60, Math.max(8, Math.ceil(workers * 1.5) + 1));
  return [Math.max(2, Math.floor(most / 4)), most];
}

// Every field is required because some CLIs only accept schemas like that; "" means "you choose".
const str = (description: string) => ({ type: 'string', description });
const obj = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const list = (items: unknown, description?: string) => ({ type: 'array', items, ...(description ? { description } : {}) });

export const PLAN_SCHEMA = obj({
  contracts: str('Markdown: shared interfaces, file layout, names, data shapes and commands every task must follow.'),
  hires: list(obj({ role: str('What this extra worker is for, e.g. "tester".'), member: str('Laptop name.'), provider: str('One of that laptop\'s providers.'), model: str('Model, or "".') }), 'Extra workers. Empty if the listed ones are enough.'),
  tasks: list(
    obj({
      id: str('Short lowercase id: letters, digits and dashes.'),
      title: str('A few words.'),
      prompt: str('Self-contained instructions for the worker.'),
      owns: list({ type: 'string' }, 'Paths or globs this task may change.'),
      dependsOn: list({ type: 'string' }, 'Ids of tasks that must be merged first.'),
      role: str('builder, frontend, backend, designer, tester, writer, or another one word role.'),
      assignee: str('Laptop name, or "".'),
      provider: str('Provider id, or "".'),
      model: str('Model, or "".'),
      split: { type: 'boolean', description: 'True if it is large and its laptop may divide it among its own workers.' },
    }),
  ),
});

export const SPLIT_SCHEMA = obj({
  parts: list(obj({ id: str('Short lowercase id.'), title: str('A few words.'), prompt: str('Self-contained instructions.'), owns: list({ type: 'string' }), dependsOn: list({ type: 'string' }, 'Ids of other parts.') })),
});

export const RESCUE_SCHEMA = obj({ giveUp: { type: 'boolean', description: 'True if no change of instructions can help.' }, prompt: str('New instructions for the next worker.') });

export const ANSWER_SCHEMA = obj({ answer: str('The answer, at most 120 words.') });

export function rosterLines(members: MemberInfo[], resting: (member: string, provider: ProviderId) => boolean = () => false): string {
  return members
    .map((m) => {
      const provs = m.providers.map((p) => `${p.id}${p.model ? ` (${p.model})` : ''}${resting(m.id, p.id) ? ' [resting after a usage limit]' : ''}`).join(', ') || 'no providers';
      const workers = m.workers.map((w) => `${w.name} = ${w.provider}${w.model ? ` ${w.model}` : ''}${w.effort ? `, ${w.effort} effort` : ''}${w.role ? `, ${w.role}` : ''}`).join('; ');
      const extra = Math.max(0, m.maxWorkers - m.workers.length);
      return `- ${m.name}: ${provs}. Workers: ${workers || 'none'}. Can add ${extra} more.${m.connectors.length ? ` Connectors: ${m.connectors.join(', ')}.` : ''}${m.skills.length ? ` Skills: ${m.skills.slice(0, 12).join(', ')}.` : ''}`;
    })
    .join('\n');
}

export function planPrompt(o: { goal: string; repoMap: string; roster: string; workers: number; brief?: string; comment?: string; previous?: Plan }): string {
  const [low, high] = taskRange(o.workers);
  return [
    'You are the Captain of a team of AI coding agents on different laptops. Do not write code. Plan only.',
    '',
    `Goal: ${o.goal}`,
    ...(o.brief ? ['', 'What the team already has:', o.brief] : []),
    '',
    'Laptops, with the AI tools and workers each one has:',
    o.roster,
    '',
    'Files in the repository (paths only):',
    o.repoMap || '(empty repository)',
    'If CLAUDE.md or AGENTS.md is among them, read it first and plan by its rules.',
    ...(o.previous ? ['', 'Your previous plan:', JSON.stringify(o.previous)] : []),
    ...(o.comment ? ['', `The team owner asks for this change to it: ${o.comment}`] : []),
    '',
    'Return JSON with:',
    '1. contracts: the shared decisions every worker must follow: folder layout, module names, exported function and type signatures, API routes and payloads, environment variable names, and the commands to install, run and test. Under 100 lines.',
    '2. hires: extra workers you want on a laptop, only if more tasks can run at once than there are workers.',
    `3. tasks: ${low} to ${high} tasks, each 10 to 40 minutes for one agent. ${o.workers} workers are ready, so let as many of them work at once as the goal really needs, and use fewer tasks when it is small. Rules:`,
    '   - "owns" lists the paths or globs the task may change. Two tasks may own the same file only if one depends on the other. Shared root files such as package.json belong to one early task.',
    '   - Use dependsOn only where a task needs the merged result of another, so that as much as possible runs at the same time.',
    '   - Each prompt must make sense to a worker who sees only the contracts and that prompt.',
    '   - Spread tasks across laptops. Give the hardest tasks (shared foundations, tricky logic, security, the final integration) to the strongest model available, and small routine ones (docs, simple tests, styling) to lighter models. Judge by model and effort, not by brand. Name the provider for both kinds. Leave assignee, provider and model as "" when it does not matter.',
    '   - The last task depends on all others, owns whatever it needs, runs the project, and fixes what does not fit together.',
  ].join('\n');
}

const slug = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 31);

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : []);

/** Forgive harmless slips: small models often get spelling right but form wrong. */
export function normalizePlan(raw: unknown): Plan {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const opt = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const tasks = Array.isArray(p.tasks) ? p.tasks : [];
  return {
    contracts: typeof p.contracts === 'string' ? p.contracts : p.contracts ? JSON.stringify(p.contracts, null, 2) : '',
    hires: (Array.isArray(p.hires) ? p.hires : []).filter((h: any) => h && opt(h.member) && opt(h.provider)).map((h: any) => ({ role: opt(h.role) ?? 'builder', member: String(h.member), provider: String(h.provider), model: opt(h.model) })),
    tasks: tasks.map((t: any) => ({
      id: slug(t?.id || t?.title),
      title: String(t?.title ?? t?.id ?? ''),
      prompt: String(t?.prompt ?? t?.description ?? ''),
      owns: strings(t?.owns).map((g) => g.trim().replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean),
      dependsOn: strings(t?.dependsOn ?? t?.depends_on).map(slug).filter(Boolean),
      role: opt(t?.role),
      assignee: opt(t?.assignee),
      provider: opt(t?.provider),
      model: opt(t?.model),
      split: t?.split === true,
    })),
  };
}

const badPath = (g: string) => g.split('/').includes('..') || g.startsWith('/') || /^[A-Za-z]:/.test(g) || g === '.git' || g.startsWith('.git/');

/** Validate a plan. Returns a list of problems; empty means valid. */
export function validatePlan(plan: Plan, repoFiles: string[] = []): string[] {
  const problems: string[] = [];
  if (!plan || typeof plan.contracts !== 'string' || !Array.isArray(plan.tasks)) return ['The plan is not in the expected shape.'];
  if (!plan.tasks.length) return ['The plan has no tasks.'];
  if (plan.tasks.length > MAX_TASKS) problems.push(`The plan has ${plan.tasks.length} tasks. The most is ${MAX_TASKS}.`);
  const ids = new Set<string>();
  for (const t of plan.tasks) {
    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(t.id)) problems.push(`Task id "${t.id}" is not valid.`);
    if (ids.has(t.id)) problems.push(`Task id "${t.id}" is used twice.`);
    ids.add(t.id);
    if (!t.prompt?.trim()) problems.push(`Task ${t.id} has no instructions.`);
    if (!t.owns?.length) problems.push(`Task ${t.id} owns no files.`);
    for (const g of t.owns ?? []) if (badPath(g)) problems.push(`Task ${t.id} owns a path outside the repo: ${g}`);
  }
  for (const t of plan.tasks) for (const d of t.dependsOn ?? []) if (!ids.has(d)) problems.push(`Task ${t.id} depends on unknown task ${d}.`);

  const byId = new Map(plan.tasks.map((t) => [t.id, t]));
  const reach = new Map<string, Set<string>>();
  for (const t of plan.tasks) {
    const seen = new Set<string>();
    const walk = (id: string) => {
      for (const d of byId.get(id)?.dependsOn ?? [])
        if (!seen.has(d)) {
          seen.add(d);
          walk(d);
        }
    };
    walk(t.id);
    reach.set(t.id, seen);
  }
  if (plan.tasks.some((t) => reach.get(t.id)!.has(t.id))) problems.push('The task dependencies form a loop.');

  // One owner per file at a time: sharing is fine only when one task waits for the other.
  for (let a = 0; a < plan.tasks.length; a++)
    for (let b = a + 1; b < plan.tasks.length; b++) {
      const A = plan.tasks[a];
      const B = plan.tasks[b];
      if (reach.get(A.id)!.has(B.id) !== reach.get(B.id)!.has(A.id)) continue;
      const clash = A.owns.find((ga) => B.owns.some((gb) => globsOverlap(ga, gb))) ?? repoFiles.find((f) => matchesAny(f, A.owns) && matchesAny(f, B.owns));
      if (clash) problems.push(`Tasks ${A.id} and ${B.id} both own ${clash} and could run at the same time. Give it to one, or make one depend on the other.`);
    }
  return problems;
}

/** Parts must stay inside the task they came from, and pass the same rules. */
export function validateParts(parts: SplitPart[], task: Pick<Task, 'owns'>): string[] {
  const problems = validatePlan({ contracts: '', tasks: parts });
  if (parts.length < 2) problems.push('Divide it into at least two parts.');
  if (parts.length > 6) problems.push('Use at most six parts.');
  for (const p of parts)
    for (const g of p.owns) {
      const literal = !/[*?]/.test(g);
      const inside = task.owns.some((o) => o === g || (literal ? matchesAny(g, [o]) : /\*\*$|\/$/.test(o) && g.startsWith(o.replace(/\*\*$/, ''))));
      if (!inside) problems.push(`Part ${p.id} owns ${g}, which is outside the task.`);
    }
  return problems;
}

const asProvider = (p?: string) => (PROVIDER_IDS as readonly string[]).includes(p ?? '') ? (p as ProviderId) : undefined;

export const findMember = (members: MemberInfo[], name?: string) => {
  const n = (name ?? '').trim().toLowerCase();
  return n ? members.find((m) => m.name.toLowerCase() === n || m.id === name) : undefined;
};

export function newTask(t: Pick<Task, 'id' | 'title' | 'prompt' | 'owns'> & Partial<Task>): Task {
  return { dependsOn: [], state: 'waiting', lease: 0, branch: `crew/${t.id}`, conflicts: 0, attempts: 0, ...t };
}

/** Turn a valid plan into tasks. Who runs each is decided when it is ready, by who is free then. */
export function toTasks(plan: Plan, roster: MemberInfo[]): Task[] {
  return plan.tasks.map((p) => {
    const m = findMember(roster, p.assignee);
    const provider = asProvider(p.provider);
    return newTask({
      id: p.id,
      title: p.title,
      prompt: p.prompt,
      owns: p.owns,
      dependsOn: p.dependsOn ?? [],
      role: p.role,
      split: p.split,
      wants: m || provider ? { member: m?.id, provider, model: provider ? p.model : undefined } : undefined,
    });
  });
}

export interface WorkerPromptOptions {
  name: string;
  /** Its own role, when the task names none. */
  role?: string;
  /** What its person always wants from this worker. */
  instructions?: string;
  brief: string;
  /** The CLI can reach the crew tools. */
  tools: boolean;
  skills?: { name: string; description: string }[];
  inbox?: string[];
}

/** The prompt a worker gets. The brief comes first and is the same for the whole team. */
export function workerPrompt(task: Task, o: WorkerPromptOptions): string {
  const out = [
    o.brief,
    '',
    '---',
    '',
    `You are ${o.name}, one of several AI agents on different laptops building this project together.${task.role || o.role ? ` Your role: ${task.role || o.role}.` : ''}`,
    ...(o.instructions ? ['', 'Standing instructions from the person you work for. The rules below win where they differ:', o.instructions, ''] : []),
    `Your task is "${task.id}": ${task.title}`,
    '',
    task.prompt,
    '',
    'Rules:',
    `- You may only create or change these paths: ${task.owns.join(', ')}. Changes anywhere else are thrown away.`,
    '- If the repository has a CLAUDE.md or AGENTS.md, read it first and follow it.',
    '- Follow the contracts in the brief exactly. If one is wrong, say so instead of changing it.',
    '- Do not run git commands that change anything. Saving, pushing and merging are done for you.',
    '- Do not leave servers running.',
    `- When you are done, write .crew/notes/${task.id}.md, under 25 lines: what you built, the exact names other tasks can use, and what is left undone.`,
  ];
  if (task.from) out.push('', 'Another agent started this task. Its work is already in these files. Read it and finish it; do not start over.');
  if (task.error && task.attempts) out.push('', `The last try failed with: ${task.error}`);
  if (o.tools)
    out.push(
      '',
      'Team tools (MCP server "crew"):',
      '- crew_context: the newest brief. crew_search and crew_get: contracts and notes of finished tasks.',
      '- crew_ask: ask another worker, "captain" or "human", only if you cannot go on without the answer.',
      '- crew_send: tell someone something they need. crew_decide: record a decision that affects others.',
      '- crew_inbox: read messages to you. Check it once before you finish.',
    );
  if (o.tools && o.skills?.length) out.push('', 'Skills you can open with crew_skill when they fit:', ...o.skills.slice(0, 20).map((s) => `- ${s.name}: ${s.description.slice(0, 160)}`));
  if (o.inbox?.length) out.push('', 'Messages for you:', ...o.inbox.map((m) => `- ${m}`));
  return out.join('\n').trim();
}

export function fixPrompt(task: Task, brief: string): string {
  return [
    brief,
    '',
    '---',
    '',
    `The work of task "${task.id}" (${task.title}) conflicts with what the team merged in the meantime. The conflicts are already marked in the files.`,
    'Resolve every conflict so that both sides keep their intended behaviour, remove all conflict markers, and make sure the code still builds.',
    `Only change files inside: ${task.owns.join(', ')}. Do not run git commands that change anything.`,
  ].join('\n').trim();
}

export function splitPrompt(task: Task, brief: string, workers: number): string {
  return [
    brief,
    '',
    '---',
    '',
    `You lead ${workers} AI workers on this laptop. Divide this task so they can work at the same time. Plan only; do not write code.`,
    `Task "${task.id}": ${task.title}`,
    task.prompt,
    '',
    `The task may change only: ${task.owns.join(', ')}. Each part must own a separate piece of that.`,
    `Return JSON with 2 to ${Math.min(6, Math.max(2, workers + 1))} parts. If parts must meet, let the last one depend on the others and own the file that joins them.`,
    'If the task is too small or too tangled to divide, return an empty list of parts.',
  ].join('\n').trim();
}

export function rescuePrompt(task: Task, brief: string): string {
  return [
    brief,
    '',
    '---',
    '',
    `You are the Captain. Task "${task.id}" failed ${task.attempts} times.`,
    `Instructions were: ${task.prompt}`,
    `Files it may change: ${task.owns.join(', ')}`,
    `Last error: ${task.error ?? 'unknown'}`,
    task.summary ? `Last report: ${task.summary}` : '',
    '',
    'Write new instructions for the next worker that avoid this failure. If that cannot work, set giveUp to true.',
  ].join('\n').trim();
}

export function answerPrompt(question: string, asker: string, brief: string, task?: Task): string {
  return [brief, '', '---', '', `You are the Captain. ${asker} asks${task ? ` while working on "${task.id}: ${task.title}"` : ''}:`, question, '', 'Answer from the brief in at most 120 words. If the brief does not settle it, decide, and say that it is a decision.'].join('\n').trim();
}

/** True when nothing is left that could still change. */
export const isOver = (tasks: Task[]) => tasks.length > 0 && tasks.every((t) => ['merged', 'failed', 'cancelled'].includes(t.state));

export type { TeamState };
