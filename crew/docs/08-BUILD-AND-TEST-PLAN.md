# Build and test plan

Each stage ended with its tests passing before the next began.

| Stage | Builds | Proves | State |
|---|---|---|---|
| 1 | Drivers with live events, models, limits, process control | Recorded output from real CLIs is read correctly; a stuck process and its children are stopped | done; Codex also with the real program; Gemini against sample output only |
| 2 | Plan rules, ledger, workers, mailbox and crew tools | O3, O5, S2 | done |
| 3 | Hub and foreman: leases, progress saving, split, cancel, messages | O4, O6, S1 to S5, F1, F2, F6, C1 | done |
| 4 | Reconnect, beacon, election, step down | T5, F3, F5 | done |
| 5 | Command line and desktop shell | T1, T2, P2 | done |
| 6 | Interface and simulation, demo | G1 to G5 | done |
| 7 | Free cloud relay, tunnel | T3 | tunnel used for real; relay tested on Cloudflare's local runtime, never deployed |
| 8 | Packages for three systems | P1 | all built on GitHub; only the one for Apple silicon was opened and used |
| 9 | Identity keys, worker studio, effort, teams of 15 | O8, O9, G6 | done |
| 10 | Phone page: signing in, steering, the code to scan | M1 to M4 | done; not on a real phone. The website is online |
| 11 | Licence, notices, release workflow, sharing guide | P3 | done; [0.1.0](https://github.com/ChiragDawra/Forge/releases/tag/crew-v0.1.0), [0.1.1](https://github.com/ChiragDawra/Forge/releases/tag/crew-v0.1.1) and [0.1.2](https://github.com/ChiragDawra/Forge/releases/tag/crew-v0.1.2) were made with it |

The ids are those of the [requirements](02-PRD.md).

## Run the checks

In `crew/`:

```bash
npm run typecheck
```

```bash
npm test
```

```bash
npm run build && npm run smoke
```

In `crew/relay-worker/`:

```bash
npm install && npm test
```

No check uses an AI tool or tokens. `npm test` takes about a minute, `npm run smoke` a little over a minute.

`npm run smoke -- --app <path to the program>` tries a packaged app instead, `--shots <folder>` keeps pictures, and `--online` also opens a real Cloudflare tunnel.

## Kinds of tests

| Kind | Where | What |
|---|---|---|
| Small parts | `core`, `glob-plan`, `mcp`, `drivers`, `workers` | Plan rules, paths, reset times, brief, tokens, event parsing, the command line given to each CLI, stopping processes, the team tools |
| Team | `e2e`, `conflict`, `messages`, `failover` | Real relay, real git, several laptops as objects in one process, practice agent |
| Who may do what | `identity`, `owner` | Signed introductions, a false owner, every order of the owner with and without the right |
| Phone | `phone` | Same keys in browser and laptop, passwords, lock, sign out, every call, limits, a new address, a new main laptop |
| Real sizes | `scale` | 15 laptops, and one laptop with 15 workers, with real git |
| Terminal | `cli` | The `crew` command as a program of its own |
| Losing the main laptop | `team`, and the beacon part of `core` | Kills the hub, or hub and relay, at chosen moments. The next laptop leads, work goes on, only one wins |
| Relay | `relay`, `relay-contract`, `relay-worker` | One set of tests for both relays, the built-in one and the Cloudflare one |
| Connections | `link`, `meeting` | Several addresses, some dead or silent; joining while work runs; going online; a sleeping laptop; a server that breaks. `meeting` runs against both relays |
| Everything at once | `chaos` | Four laptops, later eight, and twelve tasks. Laptops join, connections break, the meeting server disappears and the main laptop dies, in an order drawn from a number. At the end every task has to be merged. `CREW_CHAOS=20 CREW_CHAOS_FROM=500` tries twenty other orders |
| App without a window | `session` | Create, join, approve, practice run, return, settings |
| Simulation | `sim` | Places, bricks, robots, messages, reduced motion. Logic only, no pictures |
| Real app | `scripts/drive-app.mjs` | A practice run; two copies as two laptops, joined by link; phone access; a hard kill of the main one; a clean close |
| By eye | `npm run dev:window`, `npm run dev:web` | The demo in a browser; the phone page |

## Last results

25 December 2026, macOS on Apple silicon:

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test`, run in parts | 199 passed. 10 more are the Cloudflare relay tests, which run from `relay-worker/` |
| `npm test` in `relay-worker/` | 10 passed |
| `npm run smoke -- --online`, app from source | passed. The code in the picture of the window was read by a separate program and led to the page |
| 15 laptops, 60 workers, 61 tasks | all merged at the first try, in 34 seconds |
| Phone page by hand, 375 × 812 | sign in, wrong password, goal, plan, start, allow, add a task for one worker, make, copy, pause and remove a worker, sign out |
| Back through a real internet address | team visible after 0.9 s, an order carried out after 2.7 s |
| Codex 0.180.0 | single real tasks: files, commands, team tools, structured answers |
| `npm run smoke`, packaged Mac app | passed: first screen after 2.6 s, practice run at 61 frames per second, other copy led 31.2 s after the main one was killed |
| Two teams of real agents, two members each on one Mac | passed with OpenCode's free `big-pickle` (50,080 tokens in 2 runs) and with Claude Haiku (15,861 tokens in 1 run) |

On GitHub's computers, the same day ([run](https://github.com/ChiragDawra/Forge/actions/runs/51718135042)):

| | macOS | Windows | Linux |
|---|---|---|---|
| `npm test` | 200 passed | 190 passed | 200 passed |
| `npm run smoke`, app from source | passed | passed | passed |
| Other copy leads after the main one was killed | 31.9 s | 33.4 s | 30.4 s |
| Installers built | dmg and zip, Apple silicon and Intel | exe | AppImage, deb |
| Installed from them, then the [app run](https://github.com/ChiragDawra/Forge/actions/runs/51827896970) | passed, dmg on both chips | passed, exe | passed, deb on Ubuntu 24.04 and 26.04, and AppImage |

The 10 tests missing on Windows start stand-ins for the AI tools, which are written for macOS and Linux. On Windows and Linux the animation was covered by another window, so its speed was not measured. The 10 relay tests passed as well.

The first two runs failed and led to three fixes: numbers 10 to 12 in the [improvement plan](09-IMPROVEMENT-PLAN.md).

Version 0.1.1, 26 December 2026, on GitHub's computers:

| Check | Result |
|---|---|
| `npm test` | 203 passed on macOS and Linux, 193 on Windows |
| [Installed from the files of the release](https://github.com/ChiragDawra/Forge/actions/runs/51913205455), then the app run | passed: dmg on both chips, exe, deb on Ubuntu 24.04 and 26.04, AppImage |
| Installed over 0.1.0 | passed on Windows and Ubuntu 24.04; the folder with settings and teams stayed as it was |
| [`npm run smoke -- --online`](https://github.com/ChiragDawra/Forge/actions/runs/51911946989) on macOS and three Ubuntu versions | passed. The code leads to the website. Going online took 61 to 65 s, and the other copy led 95 to 98 s after the main one was killed |

Version 0.1.2, 30 December 2026:

| Check | Result |
|---|---|
| `npm test` on [GitHub's computers](https://github.com/ChiragDawra/Forge/actions/runs/52793633520) | 220 passed on macOS and Linux, 209 on Windows |
| [Installed from the files of the release](https://github.com/ChiragDawra/Forge/actions/runs/52795193368), then the app run | passed: dmg on both chips, exe, deb on Ubuntu 24.04 and 26.04, AppImage |
| Installed over 0.1.1 | passed on Windows and Ubuntu 24.04; the folder with settings and teams stayed as it was |
| Going online for real, from a Mac | worked twice out of two: after 137 s, and after 991 s with three addresses open. Both times a second copy joined over the internet, in about a second |
| Going online with 0.1.1 on the same evening | failed three times out of three, after 92 to 95 s |
| Going online on Ubuntu 24.04, installed app | passed: the address worked after 605 s, the page opened through it, and the other copy led 32 s after the main one was killed |
| An invite for another network | after 8 s the message names both networks and says what to do |

Version 0.1.3, 30 and 31 December 2026. Everything without a link ran on one Mac:

| Check | Result |
|---|---|
| `npm test` on [GitHub's computers](https://github.com/ChiragDawra/Forge/actions/runs/52815403561) | 253 passed on macOS and Linux, 242 on Windows |
| `npm run smoke` there, app from source | passed. The other copy led 30.4 to 33.6 s after the main one was killed |
| [Installed from the files of the release](https://github.com/ChiragDawra/Forge/actions/runs/52817221782), then the app run | passed: dmg on both chips, exe, deb on Ubuntu 24.04 and 26.04, AppImage |
| Installed over 0.1.2 | passed on Windows and Ubuntu 24.04; the folder with settings and teams stayed as it was |
| Going online there through a free Cloudflare tunnel | no address within 15 minutes, when the check gave up. On the same night Cloudflare's own program alone, without the app, had none after 9 minutes |
| `npm test` in `relay-worker/`, the Cloudflare relay on its local system | 16 passed |
| Joining over the Mac's own Wi-Fi address | 10 to 17 ms one after the other, 34 to 51 ms for eight at once |
| Going online through the Cloudflare relay on its local system | 0.25 s. Over the internet it was not measured, because the relay is not deployed yet |
| Six copies of the `crew` program, 14 tasks: four join at once, one more during the work, then the main one is killed | nobody lost the connection when others joined; the next one led after 31.5 to 31.7 s; all 14 files in git. Same result through the Cloudflare relay |
| The same over the internet, through a free Cloudflare tunnel, before fix 22 | the address worked after 463 s. Then four joined within 20.5 s and a fifth within 7.3 s, program start of 5 to 8 s included; nobody lost the connection; all 14 tasks merged; everybody was back 39 s after the main one was killed |
| `chaos` | led to numbers 17 to 21 of the [improvement plan](09-IMPROVEMENT-PLAN.md). After the last of them 15 orders in a row passed |

About 0.1.2: one of three runs of the same code failed at first: with 15 workers on one laptop, one of 20 tasks was done twice. Everything was merged. It passed when repeated, and 19 more times on a Mac, so the cause is not proven. See number 9 of the [next steps](09-IMPROVEMENT-PLAN.md).

## Not tested

- Two physical laptops on one Wi-Fi, and any firewall in between.
- Windows and Linux by hand, and real AI tools on them.
- A physical phone, and the page as an icon on its home screen.
- The Gemini CLI. Codex and Antigravity only outside a team.
- Signing in on the website, a deployed Cloudflare relay, and the Docker image. The build steps of the image were run by hand without Docker.
- The question that macOS and Windows ask at the first start of an unsigned app. GitHub's computers do not show it.
- How many real AI tools one laptop can run at the same time.
- A screen reader.

## Must always hold

1. At most one hub per epoch.
2. A merged task is merged once.
3. `main` never changes. The one exception is a repository without any branch, which gets a `main` with a README.
4. No file outside a task's ownership reaches `crew/integration` from that task.
5. Nothing readable passes through the relay.
