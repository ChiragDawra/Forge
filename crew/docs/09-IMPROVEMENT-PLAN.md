# Improvement plan

What I would check and improve if this were my own project: what was found, what is done, and what comes next in which order. As of 25 December 2026.

## 1. How it was checked

Not only by reading code, but by being the people who use it, by hand and in automatic tests with a practice agent:

| As | What was tried |
|---|---|
| Owner | Create a team, choose a Captain, plan, change the plan, start, pause, move and retry tasks, add a task, take the main role back, leave |
| Teammate | Join by link, allow and refuse, stop work, lose the connection, come back |
| Somebody who should not get in | Wrong passcode, wrong phone password, another person's id, old results, orders without the right |
| Owner on the road | Sign in on a phone-sized page, run a whole goal, create a worker, come back over a real internet address |
| A big team | 15 laptops with 60 workers; one laptop with 15 workers |

## 2. Found and fixed

| | Fault | Effect | Now |
|---|---|---|---|
| 1 | **Security.** A member's id, visible to the whole team, was enough to act as the owner | Any teammate could give the owner's orders | Every laptop signs with a key of its own |
| 2 | "Go online" gave up after a fixed time, before Cloudflare had published the new address | It could fail although the tunnel worked | It asked until the address existed, up to a minute. That was not enough either, see 15 |
| 3 | A main laptop that left could come back at the wrong moment | The next handover broke | It stays away until it is opened again |
| 4 | Unknown orders were accepted without a word | You thought something had happened | They are refused with a reason |
| 5 | Codex refuses to run in a folder without git, and planning calls run in an empty one | Codex could not have been Captain | Fixed. Files, commands, team tools and structured answers were tried with the real Codex, not yet in a team |
| 6 | Notices appeared behind open windows | Errors could not be seen | They are always on top |
| 7 | The title "Add a task" was white on white | Not readable in light colors | Fixed |
| 8 | On tablets the top bar ran past the edge | "Leave" was cut off | Less important buttons moved into "More" |
| 9 | Removing a team right after leaving could fail, because git was still tidying up in its folder | "Remove" showed an error now and then | It tries again for a few seconds |
| 10 | On a computer where nobody has told git a name, a merge conflict could not be repaired | The task failed after two tries. Found by the first run on Linux and Windows | The app brings its own name for this step too, and a merge that fails for another reason is no longer taken for a conflict |
| 11 | A fast laptop could start a task before the newest brief had reached it | The worker did not know what had just been merged. Found by the first run on Linux | The brief always goes out before the task |
| 12 | On Windows the app could not be built from source, because the build picked up settings of the other app in this repository | No installer for Windows. Found by the first run there | Both builds use only their own settings |
| 13 | Installed from the `.deb`, the app did not start on Ubuntu 23.10 and newer, which forbids programs the namespaces Chromium's sandbox needs | Nobody with a new Ubuntu could have used the download. Found by installing the files of the first draft release | The package brings an AppArmor profile that allows them for this app, and removes it again |
| 14 | With a slow or stalled connection, the main laptop's looks into git and the saves of unfinished work piled up | Merges and finished work waited behind them. Found while looking into a takeover test that failed on Windows now and then | The next look or save starts only when the last one is done. Fixed in version 0.1.1 |
| 15 | "Go online" waited 95 seconds at most and then threw the new address away. Since the middle of December 2026 Cloudflare [often needs minutes](https://github.com/cloudflare/cloudflared/issues/1835) to publish one | It failed again and again, and every new try began to wait from the start. | The tunnel stays open until its address works. After three and eight minutes the app opens another one next to it and uses whichever works first. The team works on the local network meanwhile, everybody sees what is going on, and a takeover does not wait either. The app asks Cloudflare's own name servers, which know a new address first. On 30 December 2026 the old way failed three times out of three; the new one was online after 137 seconds, and a second copy joined over the internet. One address opened that day needed 14 minutes. Fixed in version 0.1.2 |
| 16 | An invite for the local network looked like any other. Opened on another network it said only "Opening handshake has timed out" | A teammate elsewhere could not join and did not learn why | The invite window warns before the link is sent, and the message names both networks and the way out. Fixed in version 0.1.2 |
| 17 | A laptop knew one address of its team at a time, and joining tried it once | A teammate who opened the link a moment too early, or with the wrong one of two networks, had to start again. Going online moved everybody to the slower way | Every laptop knows all addresses, dials them at once and keeps trying. People nearby stay on the Wi-Fi when the team goes online |
| 18 | The next in line could know less than the others when it took over, because it had been cut off | Work that had started was forgotten. Found by the test in which everything breaks at once | It asks whoever knows more, and reads the plan from git |
| 19 | The old main laptop could merge a task and die before anybody heard of it | The next one gave the same task out again. The worker found nothing to change, and the task counted as failed | Every merge names its task in git, and the new main laptop looks there first |
| 20 | A new main laptop handed out tasks before everybody had said what they were working on | A task could be done twice | It waits for everybody, for 3 seconds at most |
| 21 | When another laptop took over at the same address, the others said that the main laptop could not be reached | A wrong and worrying message for a moment | They notice the change by its number, not by its address |
| 22 | When the first attempt to connect got lost, the app waited 8 s and then gave an error | Joining was slow or failed on a crowded Wi-Fi, or right after a team went online | A second attempt starts after 2 s of silence. Measured with a lost first attempt: 2.0 s instead of an error after 8.1 s |

## 3. Built in this round

| You asked for | What there is now |
|---|---|
| Codex | Installed and run for real. The app offers the models and effort levels Codex reports itself |
| Workers like in Munder | Eight kinds of workers to start from, or your own kind. Name, role, tool, model, effort, own instructions, commands, skills. Change, copy, pause, remove. Up to 15 on a laptop |
| 4 to 15 people | Places, colors and labels for 15 laptops, and a table that adapts to window, tablet and phone. The plan grows with the number of workers |
| Web app and phone | A page with sign-in and password that can do what the owner can. It comes from the main laptop, a relay, or a website of your own |
| Licence | MIT, with the licences of everything inside |
| Sharing | [Guide](../SHARING.md), and a workflow that builds installers and prepares a release |

## 4. What comes next

Ordered by what could spoil a real hackathon.

### First: before anybody depends on it

| | What | Why | Done when |
|---|---|---|---|
| 1 | Two physical laptops, then four | All teams so far were copies on one Mac. Firewalls and sleep behave differently on real ones | The rehearsal in the [sharing guide](../SHARING.md#6-rehearse-once) passes |
| 2 | Real AI tools on Windows and Linux | Tests, the app with practice agents and the installers pass there on GitHub, but no real tool has run there | One small goal per system runs through |
| 3 | A real phone, on mobile data | The page was tried in a phone-sized browser window | Goal, plan, start and allow work from outside |
| 4 | A real goal with three different AI tools in one team | Each was tried, but never three together on something bigger | The result runs without repair by hand |

### Then: worth the most to users

| | What | Why |
|---|---|---|
| 5 | Try the result inside the app: start it and show the page | "Does it work?" is the first question after "Finished" |
| 6 | See the changes of a task before it is merged | People trust agents more when they can look |
| 7 | Tell the phone when somebody has to decide | Today the page has to be open to show a question |
| 8 | "Go online" through a relay of our own, with an address that never changes | Quick tunnels come without a promise, and their addresses can take many minutes. The app is ready for it since 0.1.3: `MEETING` in `src/core/online.ts` takes the address, and the tunnel stays as the second way. What is missing is a free Cloudflare account to run the relay in |
| 9 | Try a push again before a finished task is given back | When the one `git push` after the work fails, or a merge fails for a reason other than a conflict, a worker does the task again and uses tokens again. Seen by reading the code after a test in which one of 20 tasks was done twice |
| 10 | Look for new versions | Teams with mixed versions are the most likely source of odd errors |
| 11 | Templates for goals, such as "web app with login" | Good contracts are the hard part of a plan |

### Later: good, but not urgent

| | What | Why it can wait |
|---|---|---|
| 12 | Signed installers | Costs money every year. "Open Anyway" works |
| 13 | A terminal view per worker, like Munder has | Needs a native module for each system. The live list of actions covers most of it |
| 14 | Scenes made in Blender | The table is drawn by code, needs no image files and stays sharp. 3D models would be a second way to draw the same state, so nothing else has to change |
| 15 | Several rooms or teams at the same time | One team per app is enough for a hackathon |

## 5. What I would not build

- **Sharing one person's plan or key with the team.** It breaks the terms of the providers.
- **Merging into `main` by itself.** The last look belongs to a person.
- **A server of our own with accounts.** It would cost money, hold people's data, and be one more thing that can fail during a hackathon.

## 6. Known limits

- Anybody with the passcode can read the team's state. The passcode is the key to the room.
- The first sign-in with a password needs that person's own laptop to be connected.
- What a phone receives passes through the main laptop, which could read it.
- The website always shows the newest page, but installed apps stay as they are. A change to what phones and laptops say to each other needs a new version of the app.
- On the home Wi-Fi the page is plain `http`. Its messages are encrypted all the same, but the page itself is not protected against somebody who controls that network.
- "See the result" on a phone needs a project on a git server.
- A laptop started with the `crew` command answers orders to the team from a phone, but not changes of its own settings.
- Quick tunnels come without a promise that they stay up. For regular use, take your own relay.
