# Forge Crew

One orchestrator plans, and every teammate's laptop builds its part with its own AI coding CLI.

- **Teams over the internet.** The owner creates a team; others join with an invite link, or a team code and passcode.
- **Any provider can orchestrate.** The owner picks any member's Claude Code, Antigravity CLI, Codex or OpenCode as the planner.
- **Each laptop is a mini orchestrator.** It asks its person before taking work, picks which of its own CLIs runs each task, guards the task's files, and sends back only a short summary.
- **Subscription logins stay put.** Forge Crew runs the official CLIs that each person already signed in to. It never reads, stores or sends a password, token or API key.
- **Stays in sync.** Contracts first, one owner per file, dependencies wait, ordered merges, conflicts fixed by the laptop that caused them, shared notes through git.
- **Keeps going.** If a laptop drops off or a CLI hits its usage limit, the task moves to another laptop with its partial work.
- **Light orchestrator.** One planning call per goal. Scheduling, merging and repair are plain code.
- **One connector list per person.** Add MCP connectors once; every CLI on that laptop gets them, plus the built-in team memory.

Start with [GUIDE.md](GUIDE.md). The design is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

```bash
cd crew
npm install
npm test            # builds, then runs 20 tests with a mock CLI and local git remotes
npm run build:cli   # the `crew` command in dist/cli.js
npm run dev         # the desktop app (Electron)
npm run package     # installers for macOS, Windows and Linux (build on each OS)
```
