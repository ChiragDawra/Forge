# Forge Crew

One orchestrator plans, and every teammate's laptop builds its part with the AI coding tools that person already has.

[![Forge Crew, 25 second video](brag-output/brag.jpg)](brag-output/brag.mp4)

The video shows the real app with its demo team. Music: Sascha Ende, [ende.app](https://ende.app), CC BY 4.0. All credits are in [brag-output](brag-output/README.md).

- **Any provider can lead.** The owner picks who plans (the Captain) and with which provider and model. The others work as sub-agents: Claude Code, Antigravity, OpenCode, Codex, Gemini CLI, or a command of your own.
- **A team of laptops.** Create a team, send the invite link or the code and passcode. Each laptop runs its own workers and asks its person before it takes work.
- **One shared context.** Contracts, plan, decisions and results are one brief that every worker reads. Workers can ask each other questions, also across laptops and providers.
- **It keeps going.** A tool at its limit rests and its task moves on. A laptop that disappears loses its tasks to the others. If the main laptop disappears, another one takes over.
- **No API keys.** It runs the official tools with the sign-ins you already have. It does not read or pass on those sign-ins.
- **You can watch it.** All laptops, workers, tasks and messages are on one table in the app, for teams of up to 15.
- **You can steer it from your phone.** Scan a code, type your password, and do what you can do at your laptop.

## Download

Installers for Mac, Windows and Linux are on the [release page](https://github.com/ChiragDawra/Forge/releases/latest). Which file, and what your system asks the first time: [Sharing](SHARING.md#2-what-each-friend-does).

## Start from the source code

Needs Node 20 or newer, and git.

```bash
cd crew
npm install
npm run dev
```

Press **Practice run** first. It shows the whole flow with pretend agents and uses no tokens.

## Teams on different networks

| Way | What it needs |
| --- | --- |
| Same Wi-Fi | nothing |
| Go online | `cloudflared` on the main laptop, no account; the address changes each time |
| Your own relay | `relay-worker/` on Cloudflare's free plan: `cd relay-worker && npm install && npm run deploy` |

Relays only pass on encrypted messages. They never see passcodes, code or tasks.

## Check and package

```bash
npm test                              # everything except the window
npm run build && npm run smoke        # uses the real app, including two copies as two laptops
npm test --prefix relay-worker        # the Cloudflare relay, on this computer
npm run notices                       # licences of the packages inside, after changing them
npm run package                       # installers for the system you are on
```

Installers are not signed, so macOS and Windows ask once whether to open them.

## State of things

| Part | Checked with |
| --- | --- |
| Claude Code, OpenCode | real runs, two members on one Mac |
| Antigravity | one small real run, not in a team |
| Codex | real single runs: files, commands, team tools, structured answers. Not yet in a team |
| Gemini CLI | not run yet |
| Big teams | 15 laptops with 60 workers, and one laptop with 15, with practice agents on one Mac |
| Go online, phone page | through a real Cloudflare tunnel, in a phone-sized browser window. Not yet on a real phone. A new address took between 2 and 17 minutes on 30 December 2026, and once did not come within 15 |
| Installers of 0.1.3 | installed on [GitHub's computers](https://github.com/ChiragDawra/Forge/actions/runs/52817221782), on Windows and Ubuntu also over 0.1.2, then a run with practice agents: Mac with Apple and Intel chip, Windows, Ubuntu 24.04 and 26.04, AppImage |
| Windows, Linux, Mac | tests and a run of the real app with practice agents passed on [GitHub's computers](https://github.com/ChiragDawra/Forge/actions/runs/51910945874). Nobody has used it by hand on Windows or Linux yet |
| [Website for phones](https://forge-ebon-eta.vercel.app) | runs on Vercel, the same files as a build here, and it reached a meeting point over the internet. Nobody has signed in there yet |
| Relay on Cloudflare, Docker image | not deployed yet; page and relay were checked locally |
| Two physical laptops | not tried yet |

## Documents

- **[Guide](GUIDE.md):** setting up a team, connecting laptops, permissions, phone, and what to do when something goes wrong.
- **[Sharing](SHARING.md):** giving the app to others, and what happens on their laptops.
- **[Improvement plan](docs/09-IMPROVEMENT-PLAN.md):** what was found and fixed, and what comes next.

[Reference study](docs/01-REFERENCE-STUDY.md) · [Product requirements](docs/02-PRD.md) · [Tech stack](docs/03-TECH-STACK.md) · [System design](docs/04-SYSTEM-DESIGN.md) · [Agents](docs/05-AGENT-DESIGN.md) · [App flow](docs/06-APP-FLOW.md) · [Simulation and UI](docs/07-SIMULATION-AND-UI.md) · [Build and test plan](docs/08-BUILD-AND-TEST-PLAN.md) · [Map of the code](docs/ARCHITECTURE.md)

## Licence

[MIT](LICENSE), © 2026 Chirag Dawra. The packages and fonts inside have their own licences: [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
