# Forge Crew guide

How to set up a team, run a goal, and get out of trouble. How to give the app to others is in [Sharing](SHARING.md). What has been tried and what has not is at the [end](#not-tried-yet).

## 1. What each laptop needs

- **git**, signed in to the place where the repository is.
- **Node.js 20 or newer**, as long as you start the app from the source code.
- **At least one AI tool**, installed and signed in once. A laptop without one can still join, watch and steer.

| Tool | Install | Sign in once |
|---|---|---|
| Claude Code | `npm install -g @anthropic-ai/claude-code` | run `claude` (Claude plan) |
| Codex | `npm install -g @openai/codex`, or the Codex extension of VS Code (macOS and Linux) | run `codex` (ChatGPT plan) |
| Antigravity | from <https://antigravity.google> | run `agy` (Google account) |
| Gemini CLI | `npm install -g @google/gemini-cli` | run `gemini` (Google account) |
| OpenCode | `npm install -g opencode-ai` | not needed for its free models |

Any other agent that runs from a command line works too: Toolbox, AI tools, "Another command-line agent".

**No money needed.** OpenCode lists free hosted models, and local models once you have set up [Ollama](https://ollama.com) in OpenCode. The app puts the free ones first in its lists.

> **Free hosted models can keep what you send.** OpenCode's [page about its models](https://opencode.ai/docs/zen) says that data sent to some of them during the free period may be used to improve the model. The app does not warn about this. Use them for code you could show to strangers, or use a local model.

## 2. Start

```bash
cd crew
npm install
npm run dev
```

First press **Practice run**: the real app with pretend agents, no tokens. **Watch the demo** shows a team of four laptops, one of which drops out. The list at the top changes its size, up to 15 people with 15 workers each.

There is also a command for the terminal, with the same teams and the same settings:

```bash
npm run build:cli
npm run crew -- doctor
```

`doctor` lists the AI tools it found on this laptop.

## 3. Prepare the repository

1. Make a private repository, for example on GitHub. It may be empty.
2. Add every teammate as a collaborator who may push.
3. Everybody checks that git can push from their laptop. With GitHub, `gh auth login` takes care of it.

Forge Crew works on branches of its own and collects everything on `crew/integration`. It does not change `main`. Only a repository without any branch gets a `main` with a README.

## 4. Run a goal with a team

**The owner**

1. **Create a team.** Give it a name, choose "Several laptops", paste the repository address, press Check, and choose how the laptops reach each other ([section 5](#5-how-the-laptops-reach-each-other)).
2. **Invite.** Copy the link and send it to your team.

**Everybody else**

3. Open the link, or press **Join a team** and paste it. Then press Join team.

The link contains the passcode. Whoever has it can join and send tasks to your AI tools, so post it only where your team reads it.

**Together**

4. The owner chooses the **Captain** in the bar at the bottom: any laptop's tool, and its model. The Captain plans; it does not have to be on the owner's laptop.
5. Type the goal. Say who it is for and what must work. Press **Make a plan**.
6. **Review the plan.** Change contracts, instructions or who does what, or ask for another plan. Then press **Start**.
7. Each laptop asks its person before every task. "Always allow" switches on "Start tasks without asking me" for that laptop, in this team and in every other one.
8. Watch the table, or the Board. Click anything to see what it does. Write to a worker, a person or the Captain under Messages. On the Board you can add a task yourself and say who does it: anybody, a laptop, or one worker.
9. When it is finished, press **Open the result** to get a copy in `~/ForgeCrew`, or **Copy merge command** to take it into your branch:

```bash
git fetch origin && git merge origin/crew/integration
```

Look at the code and try it before you merge. Agents make mistakes.

**Alone:** choose "Only this laptop". It works without a repository address: the app then makes a local one.

### The same in the terminal

```bash
npm run crew -- host --remote git@github.com:you/project.git --name "Night Market"
```

```bash
npm run crew -- join "forgecrew://join?relay=...&team=...&pass=..."
```

Then type at the prompt:

| Type | What it does |
|---|---|
| `captain asha codex` | Asha's Codex plans. A model and an effort level can follow |
| `plan A menu page with a cart` | Ask for a plan |
| `yes`, `no`, `change <text>` | Answer to the plan |
| `board`, `team` | Tasks; laptops, workers and tokens |
| `say all <text>` | Write to everybody, or to one name |
| `pause`, `resume`, `stop` | The whole run |
| `task <title> \| <files> \| <instructions>` | Add a task |
| `retry <task>`, `cancel <task>`, `assign <task> <laptop> [worker]` | One task |
| `give <laptop>` | Pass the main role on |
| `online`, `invite` | Let other networks join; show the invite |
| `quit` | Save, pass the main role on, leave |

In the terminal, `host` and `solo` start tasks on your own laptop without asking. `join` asks, unless you add `--auto-approve`.

## 5. How the laptops reach each other

| Way | What it needs | Good for |
|---|---|---|
| **Same network** | nothing | one room, one Wi-Fi |
| **Online** | `cloudflared` on the main laptop, no account | teams in different places, for a day |
| **Your own meeting server** | a free Cloudflare account, or any server with Docker | teams that meet often |

Whichever you choose, only encrypted messages pass through. The code goes through git.

**One link for everybody.** The invite link holds every address of the main laptop. The app tries them all at once, takes the first that answers, and keeps trying for 20 seconds when nobody does. Joining takes well under a second when the main laptop can be reached, and it does not disturb the people who are already there. When the main laptop gets a new address, or somebody changes the Wi-Fi, the laptops find each other again by themselves.

**Same network.** Some guest networks do not let laptops talk to each other. If joining fails, use a phone's hotspot or go online. macOS and Windows can ask once whether the app may use the network or accept connections: allow it, above all on the main laptop. On Windows allow public networks too, because the Wi-Fi of a venue mostly counts as one.

**Online.** Install `cloudflared` on the laptop that runs the team:

```bash
brew install cloudflared
```

```bash
winget install Cloudflare.cloudflared
```

Then choose "Online", or press "Go online" under Invite or Phone later. The team starts at once, and the address follows: within a minute on good days, but at the end of December 2026 it took between 2 and 17 minutes, because Cloudflare publishes new addresses late. The app waits in the background, and the new link appears under Invite. Until then the link works on your own network only. The address is a new one each time. Cloudflare offers these [quick tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) for tests and development, without any promise that they stay up. Install it on a second laptop too, in case the main one drops out.

People on the main laptop's Wi-Fi stay connected directly while the team is online, so a slow tunnel does not slow them down. For an address that is there at once and does not change, use a meeting server of your own.

**Your own meeting server on Cloudflare:**

```bash
cd relay-worker
npm install
npm run deploy
```

It prints an address such as `https://forge-crew-relay.<you>.workers.dev`. Enter it with `wss://` instead of `https://` under "Your own meeting server".

**Or with Docker**, on any server:

```bash
docker build -t forge-crew-relay .
docker run -p 7420:7420 forge-crew-relay
```

Put it behind HTTPS and use its `wss://` address. The image was not built or tried yet.

With a meeting server of your own, the team is reachable from anywhere from the first moment, and its address stays the same when the main laptop changes. It also serves the phone page. The server sees the team code, the names of the laptops and their internet addresses, but never what they say to each other.

A team can have up to 64 laptops and phones connected. The app is made for teams of up to 15 people.

## 6. Your laptop, your rules

All of this is in the **Toolbox**. It belongs to this laptop and applies to every team.

### AI tools

- Switch a tool off, or choose its usual model and how hard it should think (effort). The levels are the ones the tool offers for that model.
- **Daily token cap:** when it is reached, the tool rests until midnight and others take over. It counts what the tools report for work done through Forge Crew, not your use elsewhere.
- **What may workers run on this laptop?** "Development commands" allows the usual build, test and search commands. "No commands" allows none. "Everything" allows anything your user account may do.
- **Start tasks without asking me:** off at the start.
- **Never use API keys:** on at the start. Claude Code, Codex and Antigravity then do not get to see API keys set on your laptop, so your plan is used and no API bill arises. OpenCode and Gemini CLI keep theirs, because a free key is a usual way to use them.
- **Load my own plugins and settings of each tool:** off at the start, so that every worker behaves the same and uses fewer tokens.

A teammate's plan runs on your laptop, with your tools. Join only teams of people you know, and leave commands on "Development commands". These also include `npm`, `node` and `python`, which can run any program, so this is a guard against accidents, not against bad intentions. How far each tool keeps to the limit differs: see [agents](docs/05-AGENT-DESIGN.md).

### Workers

Without any settings you get one worker for each AI tool. **New worker** makes your own:

| Setting | What it does |
|---|---|
| Kind | A starting point: Builder, Frontend, Backend, Tester, Reviewer, Designer, Writer, Researcher, or your own kind. It fills in the rest, and you can change everything |
| Name | People and other workers write to it by this name |
| Role | The Captain gives it tasks that fit this word |
| AI tool, model, effort | For example a tester on a cheap model with low effort. The Captain is asked to give the hardest tasks to the strongest model, so set these if you want it to choose well |
| Your instructions | Added to every task it gets. They stay on your laptop |
| Commands | Like the laptop, or less. Never more |
| Skills | All that are switched on, or only some |

Click a worker to change it, copy it, pause it or remove it. Below the list you choose how many may work at the same time, up to 15. Many at once need memory and use up a plan quickly, so watch how the laptop copes with 6 first.

The Captain can also hire extra workers for a goal, while there is room. You see them in the plan and can leave them out, or switch this off here.

In the terminal:

```bash
npm run crew -- worker add codex --type tester --called Ada --effort low
```

`worker types`, `list`, `pause 1`, `resume 1` and `remove 1` do the rest.

### Connectors

An MCP server added here is given to every AI tool on this laptop, in the form that tool expects. Ready-made: Context7, Playwright, GitHub, project files, memory. In the terminal:

```bash
npm run crew -- connector add context7
npm run crew -- connector add docs --url https://mcp.example.com/mcp --bearer-env DOCS_TOKEN
```

For a secret, enter the **name** of an environment variable, never the secret itself. It is read when a task starts and does not leave the laptop. A custom command-line agent does not get connectors.

### Skills

A skill is a text that explains how to do one kind of work. Write one in the app, or switch on one you already have in `~/.claude/skills`. Every AI tool can use it. **Share with the team** puts it into the repository, under `.crew/skills`, for all laptops.

### Phone

Choose a password here, at least 8 characters, and scan the code with your phone. The page opens in the browser. There is nothing to install, but the browser can put it on the home screen.

- **What you can do there:** everything you can do in the team at your laptop, plus answering the questions of your own laptop, and your workers, models and skills.
- **What only works at the laptop:** what may run there, "Start tasks without asking me", API keys, connectors, and the phone password.
- **Which way:** over the same Wi-Fi, or from anywhere after "Go online". The app has to be open on your laptop, and on the main laptop.
- **Stay signed in** keeps a key on the phone, not the password. Up to 5 phones per person; you see them here and can sign them out. A new password signs all of them out.
- After 5 wrong passwords that person's sign-in is locked for a minute.

The code holds the passcode of the team, so do not post pictures of it. When the team is online, the code leads to the [website of this project](SHARING.md#5-your-phone), whose address stays the same. If a phone does not find the team after its address changed, scan the new code.

## 7. When something goes wrong

| What happens | What the app does | What you can do |
|---|---|---|
| A tool reaches its limit | It rests until the time it named, or half an hour if it named none. Its task moves on with the work saved so far | Nothing, or add another tool |
| A laptop sleeps, crashes or loses its network | After about 20 seconds its tasks go to others, from the last saved state. Work is saved every 45 seconds | Open the app again and press "Return to …" |
| The main laptop disappears | Another one takes over, in about half a minute. When the team was online, laptops elsewhere come back as soon as the new internet address works. Work goes on meanwhile | The owner can take it back: click a laptop, "Make it the main laptop" |
| Two tasks change the same lines | The conflict goes back to a worker, at most twice | "Try again", or do it by hand |
| A task fails twice | The Captain rewrites it once. After that it stays under "Needs attention" | Change the instructions, or "Try again" |
| A worker is stuck | It is stopped after 8 minutes without a sign, or 45 minutes in all | Press Stop earlier |

| What you see | What to do |
|---|---|
| "This laptop can read the repository but not push to it…" | The owner adds you as a collaborator. Then press Check again |
| "Git could not sign in to that repository…" | Sign in once in a terminal, for example with `gh auth login` |
| "This link works only on the owner's own network…" | You are on another network. Join the same Wi-Fi, or the owner presses "Go online" under Invite and sends the new link |
| "The owner's laptop (…) does not answer, although it seems to be on the same network…" | Is the app open there? If it is, a firewall or the Wi-Fi keeps the laptops apart. Use a phone's hotspot, or go online |
| "The internet address in this link does not answer…" | Ask the owner for the newest link. It changes each time their app opens |
| "Getting an internet address from Cloudflare…" for a long time | Leave the app open and go on. Pressing again does not make it faster. If you cannot wait, use one Wi-Fi or a phone's hotspot |
| "The team did not answer…" | Is the owner's app open? Are you on the same network? Otherwise go online |
| "The team code or passcode is wrong, or the team is not open right now." | Ask for a new link. After a restart or going online the address can be a different one |
| The phone page does not open | Is the phone in the same Wi-Fi? Otherwise go online and scan the new code |
| "Your laptop has to be connected to the team the first time you sign in here." | Open the app on your own laptop and return to the team |
| "The main laptop is running, but this one cannot reach it…" | Join the same Wi-Fi, or the owner presses "Go online" |
| A tool is missing although it is installed | Does it run in a new terminal? Then press Check again |

Failover needs a laptop that is online and may push to the repository. If the team had only one, open the app again on it: the plan and the finished work are still there.

## 8. Accounts and terms

Forge Crew starts the official command-line tools on each person's laptop, with that person's own sign-in. It does not read, store or pass on sign-ins, and it does not change accounts to get around a limit.

What the providers write, as read on 25 December 2026. This is not legal advice, and terms change:

| Provider | What their pages say |
|---|---|
| **Antigravity** | [Allows](https://antigravity.google/terms) running its unmodified program headless or as a subagent of another harness. Forbids using its sign-in directly in other software, using it as a raw model proxy, and pooling entitlements across people |
| **Claude Code** | [Says](https://code.claude.com/docs/en/legal-and-compliance) that plans are for ordinary, individual use, that people may sign in to the unmodified program with their own subscription, and that other developers may not route requests through plan credentials on behalf of their users. **It does not say on which side an app falls that starts your own Claude Code for you.** If that matters to you, ask Anthropic, or switch Claude Code off in the Toolbox |
| **Codex** | [Describes](https://developers.openai.com/codex/noninteractive) `codex exec` for scripts, which reuses the saved sign-in. For automation it recommends API keys |
| **Gemini CLI** | Not checked |

Two rules that keep you on the safe side:

- Everybody uses their own account, on their own laptop. Do not share a login with the team.
- Do not collect several accounts of one person to get around limits.

## 9. Why git, and not a shared disk or a cloud index

- A disk in one laptop is gone when that laptop is. The git server is there when any laptop drops out.
- Several agents writing at once need merging and a history. That is what git does.
- A search index has to be rebuilt after each change, and agents read old answers until then.
- A cloud index puts the team's code in one more place, often with small free limits.

So contracts, plan, notes and shared skills are in the repository, and one short brief made from them goes to every worker. For large documents, add a search server as a connector on the laptop that needs it.

## 10. Build an installer

```bash
npm run package
```

The result is in `release/`, for the system you are on: `.dmg` and `.zip` on macOS, `.exe` on Windows, `.AppImage` and `.deb` on Linux. The workflow in `.github/workflows/crew.yml` builds all three on GitHub and prepares a download page: see [Sharing](SHARING.md#1-make-a-download-page).

The laptop still needs git and the AI tools, but no Node.js. Invite links open the app only when it is installed, not when it is started with `npm run dev`.

### Opening it the first time

The installers are not signed with a paid certificate, so the system asks before it opens them:

- **macOS:** try to open it once. Then go to System Settings, Privacy & Security, and press **Open Anyway**. The button is there for [about an hour](https://support.apple.com/guide/mac-help/mh40616/mac).
- **Windows:** in the blue SmartScreen window, press **More info**, then **Run anyway**.
- **Linux:** install the `.deb` on Ubuntu and Debian (`sudo apt install ./Forge-Crew-linux-amd64.deb`). Elsewhere allow the AppImage to run as a program (`chmod +x`). If it says that FUSE is missing, start it with `--appimage-extract-and-run`.

Do this only with a file you built yourself or got from somebody you trust.

## Not tried yet

These parts are written, and partly tested in pieces, but nobody has used them for real:

- Two physical laptops. Teams were tested as several copies on one Mac, up to 15 laptops with 60 workers, with practice agents.
- A physical phone. The page was used in a phone-sized browser window, on this computer and through a real internet address.
- Windows and Linux by hand. On GitHub's computers the installers were installed and the app then ran with practice agents: Windows, Ubuntu, AppImage, and Macs with Apple and Intel chips. The questions a system asks at the first start were not seen there.
- Gemini CLI. Codex and Antigravity ran real single tasks, not in a team.
- Signing in on the website. It is online and reaches a team over the internet, but nobody has typed a password there yet.
- The meeting server on Cloudflare, and the Docker image. The Cloudflare one passed its tests on a local copy of their system, with teams that joined, worked and lost their main laptop.

Try your setup the day before a hackathon: all laptops, one small goal, and close one lid. All results are in the [build and test plan](docs/08-BUILD-AND-TEST-PLAN.md).
