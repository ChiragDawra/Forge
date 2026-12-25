# Product requirements: Forge Crew

## Problem

At a hackathon everyone on the team vibe codes on their own laptop with their own AI tool. The tools do not know about each other, so the parts do not fit: different names, duplicate files, broken merges at 3 a.m. One person's monthly tokens also run out halfway.

## Product in one line

One Captain plans the project, and every teammate's laptop builds its part with the AI tools that person already has, in sync, on one screen.

## Users

- **Owner**: creates the team, picks the Captain, types the goal, starts the work.
- **Member**: joins with a link or code, decides what their laptop may do, watches and helps.
- **Solo user**: the same app with a team of one, using several providers on one laptop.
- **Anybody on the move**: the same team on a phone, signed in as themselves.

## Principles

1. **No API keys and no paid servers.** Work runs in official CLIs on each person's own sign-in, or on free models.
2. **Spend tokens on building, not on coordinating.** Scheduling, merging, status and failover are plain code.
3. **Nobody's laptop does something its person did not allow.**
4. **No single laptop is essential.** Any one can leave, including the owner's.
5. **What you see is what is happening.** The simulation shows only real state.

## Requirements

Each has an id used by the test plan. P0 is needed for a hackathon, P1 makes it good.

### Team
- **T1 (P0)** Create a team and get an invite link, a team code and a passcode.
- **T2 (P0)** Join by link, or by address + code + passcode.
- **T3 (P0)** Work on one network with no internet service in between, and over the internet at no cost.
- **T4 (P0)** Traffic between laptops is end-to-end encrypted.
- **T5 (P1)** A laptop that loses its connection comes back by itself and keeps its place.

### Orchestrator and agents
- **O1 (P0)** Pick any connected member's provider **and model** as Captain.
- **O2 (P0)** Each laptop has several workers, each with its own provider, model and role.
- **O3 (P0)** The Captain can hire workers itself, within the limit each laptop sets.
- **O4 (P0)** Workers on different laptops and providers can message each other, the Captain and people.
- **O5 (P0)** Every worker starts from the same shared context, and can read the newest version while it works.
- **O6 (P1)** A laptop with free workers can split a large task among them.
- **O7 (P0)** The owner reviews the plan before any work starts.
- **O8 (P0)** A person makes their own workers: kind, role, tool, model, effort, instructions, commands and skills.
- **O9 (P0)** Up to 15 workers on one laptop, and teams of up to 15 people.

### Staying in sync
- **S1 (P0)** Shared contracts are fixed before coding starts.
- **S2 (P0)** Two tasks may touch the same file only when one waits for the other.
- **S3 (P0)** Edits outside a task's files are undone.
- **S4 (P0)** Work is merged one branch at a time into `crew/integration`. `main` is never changed. Only a repository that is still empty gets a first `main` with a README.
- **S5 (P0)** A merge conflict goes back to the laptop that made it, or to another one if that laptop is gone.

### Fallback
- **F1 (P0)** A laptop leaves: its unfinished tasks are divided among the rest, with saved progress.
- **F2 (P0)** A provider reaches its limit: another worker, or another laptop, continues.
- **F3 (P0)** The owner's laptop leaves: another laptop takes over the main role and the run continues.
- **F4 (P0)** The Captain's provider fails: the next available provider takes the call with the same brief.
- **F5 (P0)** Never two main laptops at once.
- **F6 (P1)** A stuck worker is stopped and its task moves on.

### Control and tools
- **C1 (P0)** Pause, resume, cancel, retry and reassign.
- **C2 (P0)** Approve work per task, or switch on auto-accept for this laptop.
- **C3 (P0)** One list of connectors (MCP servers) per laptop, used by every provider except a custom command.
- **C4 (P1)** Skills can be kept per laptop and shared with the team.
- **C5 (P1)** Token use per provider and laptop, with an optional daily cap.

### Phone
- **M1 (P0)** Sign in on a web page with a password of one's own, and steer the team as at the laptop.
- **M2 (P0)** The password never leaves the phone, and a signed-in phone can be signed out from the laptop.
- **M3 (P0)** What may run on a laptop, and its connectors, cannot be changed from a phone.
- **M4 (P1)** It works in the same Wi-Fi and from anywhere, at no cost.

### Interface
- **G1 (P0)** One screen shows every laptop, worker, task and message as a live simulation.
- **G2 (P0)** The same view on every laptop.
- **G3 (P0)** Click a worker to see what it is doing and to message it.
- **G4 (P1)** A demo that plays without any sign-in, tokens or team.
- **G5 (P0)** Usable by keyboard, readable in light and dark, respects reduced motion.
- **G6 (P0)** Readable with 15 laptops, and on a window, a tablet and a phone.

### Platforms
- **P1 (P0)** macOS, Windows and Linux desktop app.
- **P2 (P0)** A command line version for machines without a desktop.
- **P3 (P0)** An open licence, with the licences of everything inside.

## Not in this version

- Editing code inside the app. People use their own editor on the integration branch.
- Automatic merge into `main`, or automatic deployment.
- Pooling or sharing one person's sign-in with others. Each CLI stays with its own user.
- Phones and tablets as workers: the AI CLIs do not run there. They can steer.

## Targets

| Target | Known today |
|---|---|
| A four-person team has joined within five minutes of a fresh start | Not measured. Joining by link was tried with two copies of the app on one computer. |
| Losing any one laptop during a run does not stop the run | Tested for members and for the main laptop. When the main app was killed together with its relay, the other copy led after 31 seconds. |
| Coordination costs one Captain call per goal when nothing goes wrong | True by design: only planning calls a model. A test counts one call. |

## Status of each requirement

"Tests" are automatic and use real git and real sockets, with a practice agent in place of an AI tool. "App run" is `npm run smoke`, which operates the real desktop app, also with practice agents. Last run on 25 December 2026, on one Mac.

| Id | Built | Checked by |
|---|---|---|
| T1, T2 | yes | tests, app run |
| T3 | yes | "Go online" through real Cloudflare tunnels, on one computer. A deployed Cloudflare relay was never tried; its code passes the relay tests on Cloudflare's local runtime |
| T4 | yes | tests |
| T5 | yes | tests |
| O1 to O6 | yes | tests |
| O7 | yes | app run |
| O8 | yes | tests, by hand on the phone page |
| O9 | yes | tests with practice agents: 15 laptops with 30 workers, one laptop with 15. Once with 60 workers and 61 tasks |
| M1 to M3 | yes | tests, by hand in a phone-sized browser window; not on a real phone |
| M4 | yes | tests; app run with `--online`, where the code in the picture was read and led to the page |
| S1 to S5 | yes | tests |
| F1 to F6 | yes | tests; F3 also in the app run |
| C1 to C4 | yes | tests |
| C5 | yes | counting is tested; the cap is set in the Toolbox |
| G1, G3 | yes | tests of the simulation's logic, app run, looked at by eye |
| G2 | yes | tests, app run |
| G4 | yes, twice | "Practice run" is the real app with practice agents, and part of the app run. "Watch the demo" is a scripted team, looked at by eye |
| G5 | yes | looked at by eye; not tried with a screen reader |
| G6 | yes | tests of the layout, looked at by eye |
| P1 | macOS on Apple silicon | the packaged app passed the app run, and its dmg and zip were built. On GitHub's computers the installers for macOS (both chips), Windows and Linux were installed and passed the app run too. Nobody has used it by hand on Windows or Linux yet |
| P2 | yes | used on macOS as two "laptops" with OpenCode and Claude Code |
| P3 | yes | MIT; `npm run notices -- --check` |

Not tried at all yet: two physical laptops, a physical phone, and the Gemini CLI. The other tools are listed with their state in the [tech stack](03-TECH-STACK.md).
