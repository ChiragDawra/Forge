# Forge Crew architecture

## High-level design

```mermaid
flowchart TB
  subgraph Owner["Owner laptop (Forge Crew app)"]
    HUB["Hub = main orchestrator desk<br/>roster, plan, scheduler, merger"]
    MO0["Mini orchestrator<br/>(owner's own laptop)"]
    P0["Owner's CLIs<br/>Claude Code / Antigravity / Codex / OpenCode"]
    HUB --- MO0
    MO0 --> P0
  end

  RELAY[("Relay<br/>WebSocket router<br/>rooms by team code<br/>sees only ciphertext")]

  subgraph M1["Member laptop A"]
    MO1["Mini orchestrator<br/>approvals, provider pick,<br/>worktrees, scope guard"]
    P1["A's CLIs (A's own logins)"]
    MEM1["crew-memory MCP<br/>+ A's connectors"]
    MO1 --> P1
    P1 --> MEM1
  end

  subgraph M2["Member laptop B"]
    MO2["Mini orchestrator"]
    P2["B's CLIs (B's own logins)"]
    MEM2["crew-memory MCP<br/>+ B's connectors"]
    MO2 --> P2
    P2 --> MEM2
  end

  GIT[("Git remote (GitHub)<br/>crew/integration + crew/&lt;task&gt; branches<br/>CREW_CONTRACTS.md, .crew/notes")]

  HUB <-->|encrypted| RELAY
  MO1 <-->|encrypted| RELAY
  MO2 <-->|encrypted| RELAY
  MO0 <-->|encrypted| RELAY
  MO1 <-->|push task branch| GIT
  MO2 <-->|push task branch| GIT
  HUB <-->|merge into crew/integration| GIT
```

What travels where:

- Relay: plan requests, task offers, approvals, short summaries (at most 800 characters per task), board updates. All of it is AES-256-GCM encrypted with a key made from the passcode, so the relay cannot read it.
- Git: the actual code, the contracts and every task's handoff note. This is the single shared store, so every laptop's view is in sync after a fetch.
- Each CLI's login: never leaves its laptop. The app never reads, stores or sends a password, token or API key.

## Workflow

```mermaid
sequenceDiagram
  autonumber
  actor Owner
  participant Hub as Hub (owner laptop)
  participant Relay
  participant MiniA as Mini orchestrator A
  participant MiniB as Mini orchestrator B
  participant Git as Git remote

  Owner->>Hub: Create team (repo URL)
  Hub->>Git: create crew/integration from main
  Hub->>Relay: create room (team code, verifier)
  Owner-->>MiniA: share invite link (or code + passcode)
  MiniA->>Relay: join (passcode proof)
  MiniB->>Relay: join
  MiniA->>Hub: hello: my CLIs + connector names
  MiniB->>Hub: hello
  Owner->>Hub: pick orchestrator (any member's CLI) and type the goal
  Hub->>MiniA: plan request (goal + file list + roster, JSON schema)
  MiniA->>MiniA: person allows, one CLI call in plan mode
  MiniA->>Hub: plan (contracts + tasks with owned files and dependencies)
  Hub->>Hub: validate: one owner per file, no loops, no paths outside repo
  Owner->>Hub: start
  Hub->>Git: commit CREW_CONTRACTS.md and .crew/plan.json
  loop until every task is merged or failed (plain code, no model calls)
    Hub->>MiniB: offer task whose dependencies are merged
    MiniB->>MiniB: person allows, pick a free local CLI, new worktree
    MiniB->>MiniB: CLI does the task, scope guard reverts edits outside owned files
    MiniB->>Git: push crew/<task>
    MiniB->>Hub: result: ok + short summary
    Hub->>Git: merge crew/<task> into crew/integration
    alt merge conflict
      Hub->>MiniB: fix task (same laptop resolves its own branch)
    end
  end
  Owner->>Git: review crew/integration and merge it into main
```

## Why it stays in sync

1. Contracts first: names, routes, types and commands are decided once and committed before any code.
2. One owner per file: the plan is rejected if two tasks could touch the same path. Edits outside a task's files are thrown away.
3. Dependencies wait: a task starts only after the tasks it needs are merged, from the latest integration branch.
4. Ordered merges: the hub merges one branch at a time; a conflict goes back to the laptop that made it.
5. Shared memory through git: handoff notes in `.crew/notes/` reach every laptop on fetch, and each laptop serves them to its own CLIs through the `crew-memory` MCP server (search first, full note on request).

## Token budget of the main orchestrator

| Step | Model calls |
|---|---|
| Plan | 1 (a second only if the plan breaks a rule) |
| Scheduling, merging, status, retries | 0 (plain code) |
| Conflict repair | 0 for the orchestrator; the owning laptop's CLI fixes it |
| Reading results | 0 extra; it gets at most 800 characters per task |

The planner sees the goal, the file list (paths only, capped at 400) and the roster. It never reads file contents or full worker logs.

## Failover: a laptop drops off or a CLI hits its limit

```mermaid
flowchart TD
  R[Task running on a laptop] --> Q{What happened?}
  Q -->|Laptop offline: no heartbeat for about 60 s, or socket closed| O[Hub moves its offered and running tasks back to ready, clears the assignee, marks resume]
  Q -->|CLI reports a usage or rate limit| L[Mini orchestrator commits partial work to crew/&lt;task&gt; and pushes it]
  L --> M{Another free CLI on the same laptop?}
  M -->|Yes| S[Same laptop continues with that CLI, from the saved branch]
  M -->|No| H[Hub rests that CLI for 30 minutes, task back to ready with resume]
  O --> P[Scheduler offers it to the least-loaded laptop with a usable CLI]
  H --> P
  P --> N[New laptop checks out crew/&lt;task&gt;, merges integration, carries on]
  N --> D[Normal path: scope guard, push, ordered merge]
```

- Nothing is lost when a laptop disappears, because every task's work lives on its own branch on the git remote. A laptop that drops mid-task without pushing loses only the edits since the last push; the next laptop starts from the last saved state or from the integration branch.
- Limits are detected from the CLI's own error text (usage limit, rate limit, quota, 429, "resets at", "try again later"). A CLI that is resting is not offered new work until its cooldown ends.
- Forge Crew never switches to another account of the same person to get around a limit; it moves work to a different CLI or a different person.
- Capacity is one task per usable CLI per laptop, so when one laptop leaves, the waiting tasks spread across the others in order of load.
