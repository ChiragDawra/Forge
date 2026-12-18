# Forge Crew setup guide

This guide gets a hackathon team running on free services. You need one Git repo and each person's own coding CLI. Nothing here asks for a credit card.

## 1. What each laptop needs

| Item | Free? | Notes |
|---|---|---|
| Git and Node.js 20+ | Yes | `git --version`, `node --version` |
| At least one coding CLI, signed in once | Your plan | See the table below |
| Forge Crew | Yes | the desktop app, or `node dist/cli.js` |

Coding CLIs Forge Crew can drive:

| Provider | CLI | Sign in once with | Runs on |
|---|---|---|---|
| Claude | Claude Code (`claude`) | `claude`, then `/login` | your Claude Pro or Max plan |
| Gemini | Antigravity CLI (`agy`) | `agy`, then follow the sign-in | your Google AI plan |
| OpenAI | Codex (`codex`) | `codex login` | your ChatGPT plan (Codex is included even on Free and Go) |
| Free models | OpenCode (`opencode`) | none for Ollama; a free OpenRouter key otherwise | your own computer (Ollama) or OpenRouter's free models |

Run `crew doctor` to see what Forge Crew found on a laptop.

Forge Crew removes `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `CODEX_API_KEY` and the Gemini key variables from each run, so the CLIs use your subscription and not a paid API key. Set `"preferSubscription": false` in your profile if you want the API key used instead.

### Free model option

- **Fully local:** install Ollama, run `ollama pull qwen3:8b` (or another coding model your machine can hold), install OpenCode, and set `"models": { "opencode": "ollama/qwen3:8b" }` in your profile. No account, no limit, but speed depends on your laptop.
- **Free cloud models:** OpenRouter's `:free` models allow 20 requests a minute and 50 a day, or 1,000 a day after you have bought 10 credits once. Put `OPENROUTER_API_KEY` in your environment and set a model such as `openrouter/<vendor>/<model>:free`. A single agent task makes many requests, so 50 a day runs out quickly.

OpenCode support is experimental: connectors are not passed to it yet.

## 2. The rules, plainly

- **Each person uses their own account on their own laptop.** That is ordinary use of each official CLI, and it is how Forge Crew works.
- **Don't share logins or pool accounts across people.** Claude's consumer terms forbid sharing a login, and Antigravity's terms forbid pooling individual entitlements across users. Forge Crew never moves a login between laptops.
- **Don't rotate your own extra accounts to get around usage limits.** Claude's terms forbid bypassing protective measures, and limits for Pro and Max assume ordinary individual use. Forge Crew does not switch accounts for you.
- **Don't put a subscription login behind a proxy.** Anthropic does not allow third-party apps to route requests through a Pro or Max login, and Antigravity does not allow its CLI to be used as a raw model proxy. Tools such as OmniRoute are fine for API keys and free tiers, but not for these logins.
- **Antigravity explicitly allows** running its unmodified CLI headless, or as a tool from another harness.
- **Codex** reuses the CLI's saved sign-in for `codex exec`. Its docs call ChatGPT sign-in in CI an advanced path for when you need to run as your own account, and say not to use it for public repos. A teammate's own laptop, running tasks they approve on a private repo, is the ordinary case.

Sources: Claude Code legal page (code.claude.com/docs/en/legal-and-compliance), Claude consumer terms, Antigravity CLI terms (§6), Codex non-interactive mode docs.

## 3. Pick a relay (all free)

Members connect out to a relay, so nobody needs to open ports. The relay only routes encrypted messages.

| Option | Accounts | Good for | How |
|---|---|---|---|
| A. Relay on the owner's laptop + Cloudflare Quick Tunnel | none | hackathons | `crew host` starts a relay on port 7420; then `cloudflared tunnel --url http://localhost:7420` prints `https://<name>.trycloudflare.com`; use `wss://<name>.trycloudflare.com` as the public relay |
| B. Tailscale | free Tailscale account per person | teams that meet often | everyone joins one tailnet; use `ws://<owner's tailnet IP>:7420` |
| C. Always-on relay on a free server | a hosting account | a relay that outlives one laptop | `docker build -t forge-crew-relay crew && docker run -p 7420:7420 forge-crew-relay`, behind HTTPS (`wss://`) |

Notes:
- Cloudflare says Quick Tunnels are for testing and development, need no account, and allow 200 requests in flight. They do not mention WebSockets; I have not tested the relay through one, so try it before the event.
- With option A the team stops when the owner's laptop sleeps. Keep it plugged in and awake.
- A free server tier changes often. Check the provider's current free limits before you rely on it, and expect a free web service that sleeps when idle to drop WebSockets.

## 4. Git setup (free)

1. Make a private GitHub repo and add each teammate as a collaborator.
2. Each person makes sure `git push` to it works on their laptop (their own SSH key or GitHub sign-in).
3. Forge Crew never pushes to `main`. All work lands on `crew/<task>` branches and is merged into `crew/integration`. The owner reviews `crew/integration` and merges it into `main` with a normal pull request.

## 5. Connectors for every provider on a laptop

Add an MCP connector once, and every CLI on that laptop gets it in its own format (Claude `--mcp-config`, Codex `-c mcp_servers.*`, Antigravity `.agents/mcp_config.json`).

```bash
crew connector add github --command npx --args "-y,@modelcontextprotocol/server-github" --env GITHUB_PERSONAL_ACCESS_TOKEN
crew connector add docs --url https://mcp.example.com/mcp --bearer-env DOCS_TOKEN
crew connector list
```

Secrets stay in your environment. The profile (`~/.forge-crew/profile.json`) stores only variable names, and each value is read when a task starts. The Antigravity file is kept out of commits.

Every run also gets the built-in `crew-memory` connector: `crew_search` returns short hits from the contracts, the plan and the other tasks' handoff notes, and `crew_get` returns one item in full. (CLI only for now; the desktop app does not add it yet.)

## 6. Run a hackathon session

Owner:

```bash
crew host --remote git@github.com:you/hack.git --public-relay wss://<name>.trycloudflare.com
```

It prints the team code, passcode and invite link. Share the passcode separately if you share the link in a public channel. Then, at the prompt:

```
members                         # who joined and which CLIs they shared
orchestrator 2 codex            # member 2's Codex will plan
plan Build a todo app with a REST API and a React UI
board                           # watch the tasks
```

Members:

```bash
crew join "forgecrew://join?relay=wss://...&team=ABCD-EFGH"      # asks for the passcode
```

Each laptop asks its person before planning or taking a task. `--auto-approve` skips that on a laptop you trust.

The desktop app does the same with buttons: Create team, Join a team, pick the orchestrator, Plan, Start, and an "Ask me" list for approvals.

## 7. What happens when things go wrong

| Situation | What Forge Crew does |
|---|---|
| A laptop sleeps or loses Wi-Fi | The relay drops it within about a minute; its unfinished tasks go to the other laptops by load |
| A CLI hits its usage limit | Partial work is committed to the task's branch; the same laptop tries another of its CLIs, otherwise the task moves to another laptop, which continues from the saved work; that CLI rests for 30 minutes |
| A CLI edits files outside its task | Those edits are thrown away and logged |
| A merge conflict | The laptop that owns the task gets a fix task; after two failed fixes the task is marked failed for you |
| A task fails twice | It is marked failed and the rest continue |
| The owner's laptop goes offline | Members wait; the owner restarts `crew host` (the plan and work are safe in git) |

A plan can't be split into more pieces after it starts. If one laptop has a long queue, the hub spreads waiting tasks across every free laptop.

## 8. Shared storage: why git, not an SSD or a cloud RAG

Making one laptop's SSD the team's knowledge store looks simple but causes problems:

- **Reachability:** an SSD is only reachable while that laptop is awake and online, and serving it to others means running a server and exposing it.
- **Consistency:** several agents writing to one store at once need locking or merging. Git already does this, with history.
- **Staleness:** a vector index has to be rebuilt every time files change; agents then read old answers.
- **Limits and cost:** free vector databases have small storage caps, and embedding every change uses up free quotas.
- **Privacy:** putting a team's code in a third-party cloud index is a step to agree on, not a default.

What Forge Crew does instead: the Git repo is the one source of truth. The contracts, the plan and each task's handoff note (`.crew/notes/<task>.md`) are committed, so every laptop has the same memory after a fetch. Each mini orchestrator serves that memory to its own CLIs through `crew-memory`, and the CLIs read code from their own checkout. The main orchestrator never needs the whole context: it gets a summary of up to 800 characters per task.

If you later need search over large documents (PDFs, datasets), add a document-search MCP server as a connector for the laptops that need it, rather than a shared store everyone writes to.

## 9. Ideas borrowed, and what was left out

- **Munder Difflin** (a single-computer multi-agent desktop app): a shared git repo of plain files as the team's memory, an "Ask me" queue for decisions, and limits that stop runaway agents. Forge Crew takes these across laptops.
- **claude-mem** (memory for Claude Code): search first, then fetch the full item, so memory costs few tokens. `crew-memory` works the same way, on a much smaller scale.
- **OmniRoute** (an AI gateway): routing and fallback across providers. Forge Crew falls back at the level of whole tasks between official CLIs instead, because routing subscription logins through a gateway breaks the providers' terms. You can still put OmniRoute in front of OpenCode for API-key and free-tier models.

## 10. Build and ship

```bash
cd crew
npm install
npm test
npm run package
```

Build each installer on its own OS (macOS for `.dmg`, Windows for `.exe`, Linux for AppImage and `.deb`), or use GitHub Actions with a macOS, Windows and Linux runner (free for public repos, with monthly free minutes for private ones). Unsigned builds show a warning on macOS and Windows; signing needs paid developer certificates.

## 11. Known limits of this first version

- Real Claude Code, Antigravity, Codex and OpenCode runs are tested with fake CLIs that mimic their documented output, not against the live services.
- The relay keeps teams in memory; restarting it means everyone reconnects.
- The desktop app does not yet add the `crew-memory` connector or show per-task logs.
- One plan per goal; a new goal needs a new plan.
