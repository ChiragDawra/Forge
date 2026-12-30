# System design

How the parts work together. For which file does what, see [ARCHITECTURE.md](ARCHITECTURE.md).

## 1. Parts

```mermaid
flowchart TB
  subgraph L1["Laptop 1: currently the main laptop"]
    T1["Team: connection, election"]
    H["Hub: roster, plan, scheduler, merger, ledger"]
    F1["Foreman"]
    W1["Workers: CLI processes"]
    T1 --- H
    T1 --- F1
    F1 --> W1
  end
  subgraph L2["Laptop 2"]
    T2["Team + snapshot of the hub"]
    F2["Foreman"]
    W2["Workers"]
    T2 --- F2 --> W2
  end
  subgraph L3["Laptop 3"]
    T3["Team + snapshot of the hub"]
    F3["Foreman"]
    W3["Workers"]
    T3 --- F3 --> W3
  end
  R(("Relay<br/>ciphertext only"))
  G[("Git remote<br/>code, contracts, notes,<br/>work in progress, beacon")]
  H <--> R
  F1 <--> R
  T2 <--> R
  T3 <--> R
  H --> G
  F1 --> G
  F2 --> G
  F3 --> G
```

| Part | File | Job |
|---|---|---|
| Hub | `core/hub.ts` | The single writer of team state. Plans through the Captain, schedules, merges, keeps the ledger. One is active at a time. |
| Foreman | `core/agent.ts` | One per laptop. Asks its person, runs workers in separate git worktrees, guards file ownership, saves progress, reports. |
| Team | `core/team.ts` | Keeps the laptop connected, elects a new hub, steps down when a newer hub exists. |
| Relay | `core/relay.ts`, `relay-worker/` | Forwards sealed envelopes between one hub and its members. |
| Drivers | `core/drivers/*` | Turn one CLI into `run(prompt) → activity events + result`. |
| Crew tools | `core/mcp.ts` | MCP server each worker gets: context, search, messages, skills. |
| Phones | `core/phones.ts`, `src/web/` | Signs phones in on the hub, and the page they show. |

The desktop app and the `crew` command are both thin shells over `Team`.

## 2. State, and where it lives

| State | Owner | Copies |
|---|---|---|
| Code, contracts, handoff notes | Git remote | every clone |
| Roster, tasks, captain, messages, ledger | Active hub | every laptop holds the latest snapshot, on disk |
| Work in progress | The worker's worktree | saved to the task's branch on the remote every 45 seconds |
| Who is the main laptop | branch `crew/beacon-…`, named after a hash of the team code | |
| Profile, connectors, sign-ins, token counts | Each laptop | connector values and sign-ins never leave it |

On each laptop everything is under `~/.forge-crew`: the profile, daily token counts, own skills, and one folder per team.

## 3. Shared context

Different providers cannot share one literal context window: each model holds its own. What they can share is the text that goes into it. So the team keeps one **ledger**: the goal, the contracts, and a list of decisions, answers, finished tasks and failed tasks. The hub is its only writer. It keeps the last 200 entries.

From the ledger the hub renders one **brief** of at most 6,000 characters:

| Part | Largest share |
|---|---|
| Contracts | 45 % |
| Finished work | 24 % |
| Decisions and answers | 14 % |
| Who does what now | 12 % |

When a list is too long, its newest entries stay. Long contracts are cut, and the brief then points to `CREW_CONTRACTS.md`. The brief has a version number that rises when its text changes. The same brief:

- opens every worker's prompt, on every laptop and provider;
- goes into every planning, answering and repair call, so a different provider can take over as Captain and know what the last one knew;
- can be read again during work with the `crew_context` tool;
- is committed to git as `.crew/brief.md` at the start and with each merge.

Two workers that start at brief version 12 therefore start from identical text. Decisions and finished work carry over into the team's next goal.

## 4. A goal, start to finish

```mermaid
sequenceDiagram
  autonumber
  actor Owner
  participant Hub
  participant Cap as Captain (any laptop)
  participant F as Foreman
  participant W as Worker CLI
  participant Git
  Owner->>Hub: goal
  Hub->>Cap: brief + goal + file list + roster
  Cap-->>Hub: contracts, hires, tasks
  Hub->>Hub: check ownership, loops, paths
  Hub-->>Owner: plan to review
  Owner->>Hub: start
  Hub->>Git: contracts, plan and brief on crew/integration
  Hub->>F: hire workers, offer task
  F->>F: ask the person, or auto-accept
  F->>W: brief + task, in its own worktree
  loop while it works
    W-->>F: activity events, messages
    F-->>Hub: activity, messages
    F->>Git: save work in progress
  end
  F->>F: undo edits outside the task's files
  F->>Git: push task branch
  F->>Hub: result, short summary
  Hub->>Git: merge into crew/integration
  Hub->>Hub: ledger, unlock dependent tasks
```

## 5. Tasks

```mermaid
stateDiagram-v2
  [*] --> waiting
  waiting --> ready: dependencies merged
  ready --> offered: worker free
  offered --> running: accepted
  offered --> ready: declined or no answer
  running --> done: branch pushed
  running --> merged: checked, nothing to change
  running --> ready: laptop left, limit reached, stuck, failed once
  running --> split: divided on its laptop
  split --> merged: all parts merged
  split --> failed: a part did not finish
  done --> merged
  done --> ready: conflict, to be repaired
  done --> failed: third conflict
  running --> failed: failed again after the Captain's rewrite
  ready --> failed: everyone online declined
  failed --> waiting: retry
  cancelled --> waiting: retry
  ready --> cancelled
  running --> cancelled
```

**Lease.** Each hand-out raises the task's lease number and gives it a fresh branch: `crew/api`, then `crew/api-r2`. In the team's second goal the name is `crew/g2-api`. Results carry the lease and the hub ignores old ones, so a laptop that was thought dead and comes back cannot overwrite the work that replaced it.

**Ownership.** `owns` lists paths or globs. Two tasks may overlap only if one depends on the other, directly or through others, so they never run at the same time.

**Choosing a worker.** Ready tasks go out in order of how many other tasks wait for them. Among the free workers whose provider is not resting, the highest score wins:

| Reason | Points |
|---|---|
| The laptop the plan asked for | +4 |
| The provider the plan asked for | +3 |
| The same role | +2 |
| The model the plan asked for | +1 |
| Each task that laptop holds now | −2 |
| Each task that laptop already finished | −0.2 |
| This worker failed on this task before | −6 |

If no worker is free and a laptop is under its limit, the hub hires one there. Hired workers leave when the goal is finished.

**No answer.** A task that waits for a person's "Allow" moves on after three minutes if another laptop has a free worker.

**Failing.** After the first failure somebody else tries. After the second the Captain rewrites the instructions, once. If that does not help either, the task is marked failed and a person can retry it.

**Conflicts.** The task goes back to the laptop that made it, with the conflict already in its files. If that laptop is gone, another one repairs it. After two repairs, a third conflict marks the task failed.

## 6. Fallback

| What goes down | Noticed by | What happens |
|---|---|---|
| Provider limit | CLI error text | Progress saved; that provider rests on that laptop until the time it stated, or 30 minutes. Another worker on the same laptop continues, else another laptop. |
| Daily token cap | own count | That provider rests until midnight. |
| Worker stuck | no output for 8 minutes, longer than 45 minutes, or the same action 12 times in a row | Stopped, progress saved, task handed on. |
| Member laptop | relay heartbeat, up to 25 s, then 20 s of grace for blips | Its tasks go back in the pool with saved progress and are spread by load. |
| Captain's provider | failed or timed out call | Other tools on the same laptop, then on other laptops, skipping resting ones. Same brief. |
| Main laptop, relay alive | relay says the hub left | Election, section 7. |
| Main laptop and its relay | connection lost, no answer through git | Election; the new main laptop starts a relay and publishes its address in the beacon. |
| Only the relay | main laptop loses its own connection | It opens a new relay after 6 s and publishes the address. The others follow. |
| Git remote | push or fetch fails | Work continues locally; pushes and merges are tried again every few seconds. |

### Connections

| Rule | Why |
|---|---|
| Invite, state and beacon carry every address of the main laptop: Wi-Fi, other network cards, tunnel or meeting server | One link works nearby and far away |
| A laptop dials all of them at once. Addresses on the same network get a head start of 0.2 s | The nearest way wins, and a dead address costs no time |
| An address that refuses is tried again every 0.7 s while another one is still silent. Later tries are at most 4 s apart | One dead address cannot hold back a good one |
| An address that says nothing for 2 s gets another attempt next to the first, three at most | A lost packet on a crowded Wi-Fi does not cost 8 s |
| Once online, the main laptop has two seats: its own relay for the Wi-Fi, and one at the tunnel or meeting server | Going online, or losing the internet, does not touch the people nearby |
| Every 2 s a laptop looks whether its network changed or it was asleep, and if so asks for a sign of life at once | A dead connection looks alive for up to 25 s |

## 7. Electing a new main laptop

Every snapshot lists a succession order: owner first, then members by join time. Laptops that were offline are skipped. All laptops hold the snapshot, so they agree on the order without talking.

```mermaid
flowchart TD
  A[Hub unreachable] --> B[Read the beacon from git]
  B -->|git does not answer| W[Wait and keep working] --> B
  B -->|names another relay| G[Go there and rejoin]
  B -->|same as before| C{"My turn?<br/>6 s, plus 5 s per place in line"}
  C -->|not yet| B
  C -->|yes, but this laptop cannot push| B
  C -->|yes| D{Does the relay itself<br/>say the hub left?}
  D -->|yes| H[Push a new beacon, epoch + 1,<br/>only if unchanged since I read it]
  D -->|the relay is silent too| E[Write a question into the beacon]
  E -->|answered| X["The main laptop lives, only the way to it<br/>is blocked: say so and keep trying"]
  E -->|22 s without an answer| H
  H -->|rejected: someone was faster| B
  H -->|accepted| I[Start the hub from the snapshot,<br/>open a relay if needed]
```

Git's compare-and-swap push (`--force-with-lease` with the exact old value) is the lock, so at most one laptop wins each epoch. The beacon's content is encrypted with the team key.

**Why the question.** A laptop that lost its own Wi-Fi route sees the same silence as one whose main laptop died. The main laptop looks at the beacon every 10 seconds and answers the question. So nobody takes over from a main laptop that is alive.

**Stepping down.** Before a merge the hub makes sure the beacon still names it, unless it looked within the last seconds. If it finds a newer epoch it becomes a member. An owner whose Wi-Fi died for ten minutes therefore returns as a member. The owner can take the role back: click a laptop, "Make it the main laptop".

**What the old one knew.** The next in line may have been cut off for a while and know less than others. Three things keep work from getting lost or done twice:

1. Everybody says which state they have seen last. If somebody has a newer one, the new main laptop asks for it and goes on from there.
2. Git tells the rest. The commit with the plan and every merge carry a line that names the team, the run and the task (`Crew-Plan`, `Crew-Task`). So a plan that had just started, or a merge nobody heard of, is found.
3. The new main laptop hands out nothing until everybody has said what they are working on, for 3 seconds at most.

**Leaving in good order.** Closing the app or pressing Leave saves the work and passes the role on first, so the others do not wait for the timers.

**Measured:** 31 to 32 seconds from killing the main app, with its relay, to the next copy leading, with up to six copies on one computer. The others were back within two seconds after that. A team that was online does not take longer: the new main laptop leads at its local address first and opens a tunnel in the background. The beacon says that an internet address is on its way (`soon`), and laptops elsewhere come back when it is there.

Limits of this design:

- With no connection to the git remote nobody can be elected. Without the remote nothing could be merged either.
- Someone has to be able to open a relay that the others reach. On networks that block traffic between laptops, use a tunnel or an own relay.

## 8. Security

- The passcode leaves a laptop only inside an invite its owner shares. Two keys are derived from it with scrypt: one proves membership to the relay, one encrypts traffic (AES-256-GCM).
- Every laptop has an Ed25519 key of its own. It signs its introduction together with the number the relay gave this connection, so knowing somebody's id, or recording their introduction, is not enough to act as them.
- The relay slows repeated wrong joins per address: 10 per minute.
- What the relay sees: team code, member names, the proof of the passcode, addresses, connection times. Not the passcode, not the content.
- Sign-ins stay inside each CLI. API-key variables are removed for Claude Code, Codex and Antigravity so plans are used, not keys. Gemini CLI, OpenCode and custom commands keep them, see [tech stack](03-TECH-STACK.md).
- Connector secrets are named by environment variable and read only on that laptop.
- Files under `~/.forge-crew/teams` hold the passcode of each team. On macOS and Linux only their user can read them.
- **A teammate's task is a prompt that runs on your laptop.** That is the main risk of this product. Defences: ask before each task by default, a worktree per task, only file edits plus a list of development commands by default, and no pushes by the app outside `crew/*` branches, except the first `main` of an empty repository. The development commands include `node`, `python` and `npm`, and those can run any program. Treat an allowed task like code from a teammate that you start yourself. Join only teams you trust.
- Members share the key that encrypts traffic, so all of them can read what the team sends. Orders are tied to the signed-in laptop. The main laptop sees everything and decides what counts. The team is one trust group.
- Any member can become the main laptop, so each laptop checks what it gets from there: ids and branch names that would lead out of the app's folders or `crew/*` are refused, a Captain call skips the question only if this laptop knows that its person asked for it, and calls from phones count only while phone access is on.
- Settings for Claude Code and OpenCode in the repository (`.claude/settings.json`, `opencode.json`) are not loaded, because their hooks and helpers run commands without asking. "Load my own plugins and settings" loads them again.
- The window has no Node access, a strict content policy, and a fixed list of calls into the main process.

## 9. The phone page

```mermaid
sequenceDiagram
  autonumber
  actor P as Person
  participant L as Their laptop
  participant H as Hub on the main laptop
  participant Ph as Phone page
  P->>L: chooses a password
  L->>L: password → key pair, keeps the public half
  L->>H: public half, with its signed introduction
  P->>Ph: scans the code: address, team code, passcode, name
  P->>Ph: types the password
  Ph->>Ph: password → the same key pair
  Ph->>H: signature over this connection's number, and a new key of its own
  H-->>Ph: signed in: team state, brief, messages
  Ph->>H: goal, start, message, ...
  H->>H: counts as if it came from that person's laptop
  Ph->>H: something about the laptop, such as a new worker
  H->>L: passed on
  L->>L: checks what a phone may change
  L-->>Ph: answer, through the hub
```

- The link's secret part stands after `#`, which browsers do not send to servers.
- The password never travels, and the hub knows only the public half of its key.
- "Stay signed in" keeps the phone's own key, not the password. The list of signed-in phones is part of the team state, so a new main laptop knows them too.
- Five wrong passwords lock the sign-in for a minute. A person can have five phones.
- A phone may change: name, workers, how many, hiring, tools on or off, models, effort, skills and caps. It may take commands away from a worker, never add any.
- The page is served by the laptops' own relay, by the Cloudflare relay, or by a website. It comes with a strict content policy.
- When the team's address changes in good order, connected phones are told the new one.

Limits: the main laptop could read what it passes on between a phone and its laptop, and while phone access is on it could answer that laptop's questions as if it were the phone. The first sign-in needs the person's own laptop connected. In the Wi-Fi the page itself comes over plain `http`.

## 10. Size

Measured with practice agents, everything on one Mac:

| | |
|---|---|
| 15 laptops, 60 workers, 61 tasks | All merged at the first try in 34 seconds, 60 at work at the same time |
| Team state after a change | At most 45 KB |
| Sent to each laptop during that run | 3.3 MB |

Real AI tools need far more memory per worker than the practice agent. How many a laptop can carry was not measured.

## 11. Token budget

| Step | Model calls |
|---|---|
| Plan a goal | 1, or 2 if the first plan breaks a rule |
| Scheduling, merging, status, election, messages between workers | 0 |
| A question to the Captain, or to a worker who is not working | 1 short call each |
| Dividing a large task on its laptop | 1, with that worker's model |
| A task that failed twice | 1 repair call |
| Cap | 8 Captain calls per goal, then questions go to people and failed tasks are not rewritten. Planning itself is not blocked by it |

Each task is one run of one worker. A repeat costs another run.

Claude Code workers start lean: the person's own plugins, hooks and unrelated MCP servers are left out of team runs unless they switch them on, because each adds tokens to every run.
