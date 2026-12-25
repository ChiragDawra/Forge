# Reference study: Munder Difflin and the old Forge Crew

Source read: `HarnessMD/munder-difflin` v0.6.0 at `1cad807` (MIT code, separately licensed art). Nothing in Forge Crew is copied from it: no code, art, characters or text. This page records which ideas we took, which we changed, and why.

## What Munder Difflin is

One Electron app on one computer. Each agent is a real CLI process (Claude Code, Codex, Gemini and others) in a terminal. One orchestrator agent hands out work. Agents talk through folders of plain files (`outbox/`, `inbox/`) that the app moves and commits to a local git repo. An animated office shows who is doing what.

## Ideas worth taking

| Idea there | What we do with it |
|---|---|
| Run the official CLIs people already pay for, never an API key | Same. This is what makes the build free. |
| Any provider and model per agent, mixed in one floor | Same, and across many laptops. |
| One orchestrator to talk to | Same: the Captain. Any member's provider and model can be the Captain. |
| Mailbox messages between agents, one JSON file per message, atomic rename | Same mechanism inside a laptop; encrypted relay between laptops. |
| Single committer | Same: only the hub merges into the integration branch. |
| "Ask me" for risky decisions | Same, on the laptop where the work would run. |
| Circuit breaker for loops, silence and spend | Same idea, simpler rules (see system design, section 6). |
| Usage limits shown per engine | We track tokens per run and rest a provider when its CLI reports a limit. |
| Movement on screen carries information | Same principle, new world: laptops on a hackathon table. |
| Skills and MCP servers managed in the app | Same, and skills can be shared with the whole team through git. |
| Make and edit an agent in a form: engine, model, instructions, grants | Same: kinds of workers to start from, model, effort, instructions, commands and skills per worker. |

## What it does not do, and we must

| Gap | Our answer |
|---|---|
| One computer only | A team of laptops joined by link or team code. |
| No way to split one repository safely between people | The plan gives every file one owner at a time; edits outside are undone. |
| If the computer sleeps, everything stops | Another laptop takes over tasks, and even the main orchestrator role. |
| Interactive terminals need `node-pty`, a native module | Headless CLI runs with JSON events. No native modules, so one build recipe covers macOS, Windows and Linux. |
| A large always-on orchestrator session spends tokens while idle | The Captain is called only for a plan, a repair or a direct question. Everything else is plain code. |

## What the old Forge Crew already had, and what was missing

Kept: encrypted relay, team codes, one plan per goal, file ownership, ordered merges, conflict repair by the laptop that caused it, handover of a task on a usage limit.

Missing, and added in this build:

1. Choosing a **model**, not only a provider, for the Captain and for each worker.
2. **Several workers per laptop**, and workers the Captain hires on its own.
3. **Messages** between workers on different laptops and providers.
4. **Shared context**: every worker on every laptop starts from the same brief.
5. **Failover of the owner's laptop**, not only of members. Before, the whole team stopped.
6. **Reconnect**. Before, a Wi-Fi blip dropped a member for good.
7. **Saving work in progress** while a task runs, so a dead laptop loses about a minute of work, not the whole task.
8. Cancel, retry, pause and reassign. The old `cancel` message existed in the protocol but nothing handled it.
9. The team memory tools were blocked in Claude Code's headless mode, because MCP tools need explicit permission there, and were never switched on in the desktop app.
10. A real interface and the simulation.
