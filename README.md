<div align="center">

# Forge

**AI that builds software: with your whole team, or from a single prompt.**

[Download](#download) · [How it works](#how-forge-crew-works) · [Guide](crew/GUIDE.md) · [Licence](#licence)

[![Forge Crew, 25 second video](crew/brag-output/brag.jpg)](crew/brag-output/brag.mp4)

*Click the picture to watch the 25 second video.*

</div>

---

## Two apps in one repository

| App | What it does | Runs on | Needs | Read more |
|---|---|---|---|---|
| **Forge Crew** ([`crew/`](crew)) | One AI plans, and every teammate's laptop builds its part | A team of laptops, or one | The AI coding tools you already use. No API keys | [crew/README.md](crew/README.md) |
| **Forge** ([`src/`](src)) | The earlier app: one prompt to a full-stack app | One computer | API keys | [FORGE_PROJECT.md](FORGE_PROJECT.md) |

---

## How Forge Crew works

```mermaid
flowchart LR
    G([Your goal]) --> C[Captain<br/>plans the tasks]
    C --> R{You review<br/>the plan}
    R --> H[Hub<br/>hands out tasks]
    H --> A[Laptop A<br/>workers]
    H --> B[Laptop B<br/>workers]
    A --> M[(One git<br/>repository)]
    B --> M
```

1. **Make a team.** Send your teammates the invite link, or the code and passcode.
2. **Give it a goal.** The **Captain**, any AI tool on any laptop, splits it into tasks.
3. **Review the plan.** Change it, then start.
4. **Watch it build.** Each worker takes a task on its own branch, and finished work is merged.

### What you get

| | |
|---|---|
| **Your own tools** | Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, or any command-line agent |
| **Sensible assignment** | The Captain is asked to give the hardest tasks to the strongest model and routine ones to lighter models |
| **One shared context** | Plan, contracts, decisions and results in one brief that every worker reads |
| **It keeps going** | A tool at its limit rests and its task moves on. If a laptop disappears, others take over |
| **You stay in charge** | Each laptop asks its person before it takes work, unless told not to |
| **Watch and steer** | A live table of laptops, workers and tasks, also from your phone |

---

## Download

| Your computer | Download |
|---|---|
| Mac with an Apple chip (M1 and newer) | [Forge-Crew-mac-arm64.dmg](https://github.com/ChiragDawra/Forge/releases/latest/download/Forge-Crew-mac-arm64.dmg) |
| Mac with an Intel chip | [Forge-Crew-mac-x64.dmg](https://github.com/ChiragDawra/Forge/releases/latest/download/Forge-Crew-mac-x64.dmg) |
| Windows | [Forge-Crew-win-x64.exe](https://github.com/ChiragDawra/Forge/releases/latest/download/Forge-Crew-win-x64.exe) |
| Ubuntu, Debian | [Forge-Crew-linux-amd64.deb](https://github.com/ChiragDawra/Forge/releases/latest/download/Forge-Crew-linux-amd64.deb) |
| Other Linux systems | [Forge-Crew-linux-x86_64.AppImage](https://github.com/ChiragDawra/Forge/releases/latest/download/Forge-Crew-linux-x86_64.AppImage) |

The app is free and not signed with a paid certificate, so your system warns you the first time:

- **macOS:** open it once, then go to System Settings, Privacy & Security, and press **Open Anyway**.
- **Windows:** press **More info**, then **Run anyway**.
- **Linux:** no warning. The AppImage must be allowed to run as a program (`chmod +x`); if it says that FUSE is missing, start it with `--appimage-extract-and-run`.

You also need git and one AI coding tool; the [guide](crew/GUIDE.md#1-what-each-laptop-needs) lists them. Then press **Practice run**: it shows everything with pretend agents and uses no tokens. Checksums and older versions are on the [release page](https://github.com/ChiragDawra/Forge/releases/latest).

### Run from source

You need Node 20 or newer, and git.

```bash
cd crew
npm install
npm run dev
```

---

## Forge, the earlier app

Type one prompt, and it works through these phases, pausing at checkpoints for your approval:

**Intake → Planning → Design → Scaffold → Code → Review → Security → Tests → Deploy**

```bash
npm install
npx electron-rebuild   # builds the database and keychain modules for Electron
npm run dev
```

Add your keys under **Settings** (Anthropic, Gemini, and for publishing, Vercel and GitHub). They are kept in your system's keychain.

---

## Repository map

| Path | What is in it |
|---|---|
| [`crew/src/`](crew/src) | Forge Crew: core, desktop app, command line and phone page |
| [`crew/docs/`](crew/docs) | Requirements, design and test plan |
| [`crew/relay-worker/`](crew/relay-worker) | Your own relay on Cloudflare |
| [`src/`](src) | Forge: main process, preload and interface |

**Documents:** [Guide](crew/GUIDE.md) · [Sharing](crew/SHARING.md) · [System design](crew/docs/04-SYSTEM-DESIGN.md) · [Agents](crew/docs/05-AGENT-DESIGN.md) · [Map of the code](crew/docs/ARCHITECTURE.md) · [What has been tested](crew/README.md#state-of-things)

---

## Licence

Both are under the [MIT License](LICENSE). The music in the video is by Sascha Ende ([ende.app](https://ende.app)), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
