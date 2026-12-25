# Architecture

A map of the code for people who change it. How the system behaves, and why, is in the [system design](04-SYSTEM-DESIGN.md) and [agents](05-AGENT-DESIGN.md).

## Layers

```mermaid
flowchart TB
  subgraph shells["Three ways to use it"]
    UI["Window<br/>desktop/renderer"]
    CLI["crew command<br/>cli.ts"]
    WEB["Phone page<br/>the same window, web/remote.ts"]
  end
  MAIN["Electron main process<br/>desktop/main.ts, preload.ts"]
  SES["App without a window<br/>desktop/session.ts"]
  TEAM["Team<br/>core/team.ts"]
  HUB["Hub, only on the main laptop<br/>core/hub.ts"]
  AG["Foreman, on every laptop<br/>core/agent.ts"]
  DRV["Drivers<br/>core/drivers"]
  MCP["Team tools<br/>core/mcp.ts"]
  RELAY["Relay<br/>core/relay.ts or relay-worker"]
  GIT[("Git remote")]
  CLIS["claude, codex, agy, gemini, opencode, custom"]

  UI <-->|"calls and events of api.ts"| MAIN --> SES --> TEAM
  CLI --> TEAM
  TEAM --> HUB
  TEAM --> AG
  AG --> DRV --> CLIS
  CLIS <-->|stdio| MCP
  MCP <-->|"mailbox folder"| AG
  HUB <-->|encrypted| RELAY <-->|encrypted| AG
  WEB <-->|encrypted| RELAY
  HUB --> GIT
  AG --> GIT
  TEAM -->|beacon| GIT
```

Nothing under `core/` knows about Electron or React. `session.ts` does not either, so the whole app except its window is tested with plain Node.

## Files

### `src/core`: the engine

| File | What is in it |
|---|---|
| `team.ts` | `Team.host`, `join`, `open`. Owns the relay, the hub and the foreman of this laptop; election, handover, saved teams |
| `hub.ts` | Team state, planning, scheduling, merging, messages, commands of people |
| `agent.ts` | The foreman: approvals, worktrees, workers, saved progress, ownership check, splitting |
| `plan.ts` | JSON schemas, all prompts, and the rules a plan must pass |
| `ledger.ts` | The ledger, and the brief made from it |
| `protocol.ts` | All types on the wire, team codes, invites, encryption |
| `link.ts` | The two ends of a relay connection, with reconnecting |
| `relay.ts` | The built-in relay |
| `beacon.ts` | Who leads, stored in git, with a compare-and-swap push |
| `tunnel.ts`, `net.ts` | The Cloudflare quick tunnel; addresses, free ports, "does a relay answer" |
| `git.ts` | Every git command |
| `glob.ts` | Path patterns and whether two of them overlap |
| `mailbox.ts` | One folder per run, one file per message, between a worker's tools and the foreman |
| `mcp.ts` | The `crew_…` tools, as a small MCP server |
| `skills.ts`, `connectors.ts` | Skills; profile, connectors, and their format for each CLI |
| `limits.ts`, `usage.ts` | Reads "limit reached, resets at"; tokens per day and caps |
| `activity.ts`, `names.ts`, `providers.ts` | What a tool call means; worker names; provider ids, effort levels, most workers |
| `worker-types.ts` | The kinds of workers the app offers |
| `identity.ts` | The key of each laptop, signatures, the key made from a phone password |
| `phone.ts`, `phones.ts` | What page and laptops agree on; the hub's side of the phones |

### `src/core/drivers`: one file per AI tool

Each exports a `Driver`: `detect()`, `models()` and `run(input)`. `run` starts the CLI, turns its output into activity events, and returns text, JSON if asked for, tokens, and the limit if one was hit. `spawn.ts` starts and stops process trees. `mock.ts` is the practice agent.

### `src/desktop`: the app

| File | What is in it |
|---|---|
| `api.ts` | The complete list of calls and events between window and app |
| `session.ts` | Profile, found tools, the open team, questions to the person |
| `main.ts` | Window, invite links, notifications, sleep, closing in good order |
| `preload.ts` | Passes on exactly the calls in `api.ts` |
| `tools.ts` | Starts `mcp.ts` as a program of its own, for the AI tools |
| `renderer/App.tsx`, `store.ts`, `ui.tsx` | Which screen, the window's state, shared pieces |
| `renderer/styles.css`, `index.html` | All colors and sizes; the page. `electron.vite.config.ts` adds the page's security policy when building |
| `renderer/screens/` | Start, Setup, Table, Side, Board, PlanReview, Toolbox, Workers, Phone |
| `renderer/sim/` | `world.ts` decides, `render.ts` draws, `SimCanvas.tsx` connects both to React |
| `renderer/bridge.ts`, `demo.ts` | The real app, the team seen from a phone, or the scripted team |

### `src/web`: the phone page

It shows the window of the app. `window.crew` is then not Electron but `Remote`, which has the same calls and answers them over the relay.

| File | What is in it |
|---|---|
| `main.tsx`, `Login.tsx` | The start of the page; signing in |
| `connect.ts` | Reading the link, coming back, staying signed in |
| `remote.ts` | `Remote`: the calls of `api.ts` over the relay, reconnecting, following the team to a new address |
| `crypto.ts` | The same encryption and keys as `protocol.ts` and `identity.ts`, for a browser |
| `public/` | Icons and the manifest for the home screen |

`vite.web.config.ts` builds it into `out/web`. The relay in the app, `crew relay` and the Cloudflare relay serve that folder.

### The rest

| Path | What is in it |
|---|---|
| `src/cli.ts` | The `crew` command |
| `relay-worker/` | The same relay for Cloudflare Workers, with its own packages |
| `test/` | See the [build and test plan](08-BUILD-AND-TEST-PLAN.md) |
| `scripts/drive-app.mjs` | Operates the real app, for `npm run smoke` |
| `scripts/after-pack.cjs`, `make-icon.cjs` | Local signature of the Mac app; the icon |
| `scripts/notices.mjs` | Writes `THIRD-PARTY-NOTICES.txt`, and checks that no package is missing |
| `.github/workflows/crew.yml`, in the repository's root | Tests and installers on three systems, and a draft release for tags `crew-v…` |
| `Dockerfile` | The built-in relay with the phone page in a container |

## What travels where

| Way | Content |
|---|---|
| Relay, encrypted | Offers, approvals, activity, short results, messages, and the team state to every laptop |
| Git | Code, `CREW_CONTRACTS.md`, `.crew/plan.json`, `.crew/brief.md`, `.crew/notes/`, `.crew/skills/`, task branches, the beacon |
| Never leaves a laptop | Sign-ins, connector secrets, own skills that were not shared |

## One task through the code

1. `hub.ts` `schedule()` finds a ready task and the best free worker, and sends an `offer`.
2. `agent.ts` `onOffer()` asks the person through `session.ts` or `cli.ts`, then accepts.
3. `execute()` makes a worktree and a mailbox, builds the prompt with `plan.ts` `workerPrompt()`, and calls the driver.
4. The driver starts the CLI. Each line of output becomes an activity: the hub passes it to every laptop, and `sim/world.ts` moves the robot.
5. The CLI starts `mcp.ts` for the team tools. What it writes into the mailbox goes to the hub, answers come back the same way.
6. Afterwards the foreman undoes edits outside the task, commits, pushes the task branch and sends a `result`.
7. The hub merges the branch into `crew/integration`, adds the result to the ledger, renders a new brief, and schedules again.

## Rules for changes

- Only the hub changes team state. Everybody else sends it a message.
- Hub and foreman talk only through the types in `protocol.ts`, also on the same laptop.
- A result counts only if its lease is the task's current one.
- Git commands go through `git.ts`, processes of AI tools through `drivers/spawn.ts`, and never through a shell.
- A change of the relay protocol has to pass `test/relay-contract.ts` on both relays.
- A new AI tool needs a driver, an id in `providers.ts`, its connector format in `connectors.ts`, a color in `sim/render.ts`, and recorded output in `test/fixtures/`.
- No new runtime package without a strong reason. There are two.
- A new package that ends up in the app or the page: add it in `scripts/notices.mjs` and run `npm run notices`.
- `core/phone.ts`, `providers.ts` and `worker-types.ts` run in the browser too, so nothing from Node goes in there.
- A new call in `api.ts` needs an answer for the phone: allowed in `PHONE_METHODS`, handled in `web/remote.ts`, or refused with a reason.

## Environment variables

| Name | Use |
|---|---|
| `FORGE_CREW_HOME` | Another folder instead of `~/.forge-crew`, for example for a second copy |
| `PORT` | Port of `crew relay` |
| `CREW_ALLOW_MOCK=1` | Offers the practice agent next to real tools in the app |
| `CREW_LISTEN`, `CREW_HEARTBEAT_MS`, `CREW_ASK_WAIT_MS`, `CREW_MOCK_…`, `CREW_WORKER_URL` | For tests |
