# Agents

## Who is who

| Name | What it is | How many | Uses a model? |
|---|---|---|---|
| **Captain** | The main orchestrator. Makes the plan, repairs it, answers questions. | 1 per team | Yes, only when called |
| **Hub** | The code around the Captain: scheduling, merging, ledger | 1 active | No |
| **Foreman** | The orchestrator of one laptop | 1 per laptop | Only to split a large task |
| **Worker** | A sub-agent: a name, a role, a provider, a model, an effort level and instructions | 3 at once per laptop unless its person changes it, at most 15 | Yes |

The Captain can be any provider and model on any laptop, not only the owner's.

## Captain

**Input:** the brief, the goal, up to 400 file paths, the roster (laptops, providers, models, workers, connectors, skills).
**Output** (JSON, checked before use):

- `contracts`: layout, names, signatures, routes, commands, under 100 lines
- `hires`: extra workers with a role, a laptop, a provider and a model
- `tasks`: id, title, prompt, owned files, dependencies, role, suggested laptop, provider and model, `split` for large ones

It is asked for tasks of 10 to 40 minutes each. How many depends on the workers that are ready: 2 to 8 for up to four workers, 4 to 19 for twelve, never more than 60. The last task should run the project and fix what does not fit. It may own files of earlier tasks because it waits for them.

It is also told to give the hardest tasks to the strongest model and small routine ones to lighter models, judged by model and effort, not by brand. This is a wish: if that worker is busy or resting, the scheduler gives the task to another.

**Checked by code, not trusted:** ids, missing instructions, unknown or looping dependencies, paths outside the repository, overlapping ownership, more than 120 tasks. A broken plan goes back once with the list of problems.

**Forgiven by code:** a wish for a laptop or provider that does not exist is dropped, and hires beyond a laptop's limit are skipped. The scheduler then decides.

**Fallback order:** the chosen Captain, then other tools on the same laptop, then other laptops, skipping resting ones. The order of tools is Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, custom.

**Permission.** A Captain call runs on somebody's laptop. That person is asked first, like for a task, unless they started the call themselves or their laptop starts tasks without asking. A call started from a phone is asked for as well when another laptop runs the team, because only the phone and that laptop know who started it.

## Foreman

For each offered task:

1. Ask the person, unless auto-accept is on.
2. If the plan marked the task `split` and at least one other worker is free, make one planning call with this worker's model. It returns 2 to 6 parts, which may own only files inside the task. If that does not work out, the task is done in one piece.
3. Make a worktree from `crew/integration`, or from saved progress merged with it.
4. Run the worker. Pass on activity, deliver messages, save progress every 45 seconds.
5. Undo edits outside the owned files.
6. Commit, push, and report a short summary: the worker's handoff note or last words, and the list of files.

A first try that changes no file at all counts as failed, because some models only describe the work. So does a repair that leaves conflict markers behind.

## Worker prompt

In this order, so the shared part is identical across the team:

1. The brief
2. The worker's name and role, and the instructions its person wrote for it
3. Task title and instructions
4. Rules: which files it may change, follow the contracts, no git commands that change anything, no servers left running, write the handoff note `.crew/notes/<task>.md` in under 25 lines
5. If resumed: that earlier work is already in the files
6. If it failed before: the last error
7. Team tools it can use, and when
8. Up to 20 skills it can open, by name and description
9. Messages that waited for it

## Team tools (MCP server `crew`)

| Tool | Use |
|---|---|
| `crew_context` | The newest brief |
| `crew_search`, `crew_get` | Contracts, plan, notes from finished tasks |
| `crew_send` | Tell a worker, a laptop, `captain`, `human` or `all` something |
| `crew_ask` | Ask, and wait up to two minutes for the answer |
| `crew_inbox` | Read messages that arrived |
| `crew_decide` | Record a decision. It goes into the brief and to everyone as a message |
| `crew_add_task` | Request extra work outside this task's files, up to 8 per goal |
| `crew_skill` | Read a skill of this laptop or the team |

Custom commands get none of these tools. They still get the brief and the rules.

Messages have a hop count. After 6 replies in one thread the next goes to a person, so two agents cannot talk forever.

If the asked worker is not running, the Captain answers from the brief. If the Captain's 8 calls for this goal are used up, a person is asked.

## Permissions

Set per laptop, for all its workers. One worker can be given less than its laptop, never more:

| | Claude Code | Codex | OpenCode | Antigravity | Gemini CLI |
|---|---|---|---|---|---|
| **No commands** | edits only | its own sandbox: files in the worktree, and commands inside that sandbox | edits only | edits only | edits only |
| **Development commands** (default) | edits, plus a list of commands | the same sandbox | edits, plus the same list | edits only | edits only |
| **Everything** | any command | no sandbox | any command | no questions asked | no questions asked |

Three things to know:

- Codex has no switch for "edits only". With "No commands" it can still run commands, inside its own sandbox.
- Antigravity and Gemini CLI offer only modes, so "Development commands" means edits only there.
- A custom command runs with whatever rights it has itself. The app cannot limit it.

The list of development commands holds package managers, language runtimes, build tools and test runners, read-only git, and simple file commands such as `ls`, `cat` and `grep`. It is `DEV_COMMANDS` in `src/core/drivers/types.ts`.

Planning, answering and splitting calls are always read-only, except with a custom command.

## Roles

A role is one word in the worker's prompt, not a different program. The Captain may invent others. The scheduler prefers a worker whose role matches the task's.

The app offers eight kinds of workers as a start: builder, frontend, backend, tester, reviewer, designer, writer and researcher. A kind fills in role, effort and instructions; designer and writer start without commands. Everything can be changed. They are in `core/worker-types.ts`.

A task can also name one worker. Then it waits until that one is free.
