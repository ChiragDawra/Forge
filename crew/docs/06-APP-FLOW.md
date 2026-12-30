# App flow

## Screens

```mermaid
flowchart LR
  S[Start] -->|Create a team| C[Create]
  S -->|Join a team, or open an invite link| J[Join]
  S -->|Return to a team| T[Table]
  S -->|Practice run| T
  S -->|Watch the demo| T
  C --> T
  J --> T
  T --> P[Plan review]
  P --> T
  T --- B[Board]
  T --- K[Toolbox]
  S --- K
```

### Start
**Left:** the last teams first ("Return to *name*", or Remove), then four ways in: Create a team, Join a team, Practice run, Watch the demo.
**Right:** this laptop. Its name, each AI tool found with its version, or how to install it, "Check again", and the Toolbox.

| Way in | What it is |
|---|---|
| Practice run | The real app, with pretend agents and a temporary repository on this laptop. Costs no tokens. |
| Watch the demo | A scripted film of four laptops, one of which drops out. Nothing runs behind it. |

### Create
Team name. Then who works on it:

- **Several laptops** needs the address of a git repository. "Check" tests that git can reach it. Whether this laptop may push is tested right after the team opens.
- **Only this laptop** works with an address, a folder, or nothing: then the app makes a new local repository.

For several laptops, how they reach each other: same network, online (needs `cloudflared`), or an own meeting server.

### Join
One field for the link. "Use a team code instead" asks for address, team code and passcode. An invite link opened from chat starts the app with the form filled in; the person still presses Join team. The form says whether tasks will ask first or start at once.

### Table (main screen)
The simulation fills the window. Around it:

- **Top bar:** team name, a Demo or Practice stamp, people online or what is wrong with the connection, Table and Board, Pause, Invite, Toolbox, colors, Leave.
- **Right panel:** the selected thing.
  - Nothing selected: tabs Team, Messages, Brief, Log.
  - A laptop: its tools, workers, tokens today, and for the owner "Make it the main laptop".
  - A worker: live activity, messages to it, its task. Stop for its own person, Cancel task for the owner.
  - A task: state, result, instructions, files, branch, and Move, Try again or Cancel task for the owner.
  - The Captain: who leads, calls used, its messages.
- **Goal bar** at the bottom: the goal and the choice of Captain, then planning, progress, and the result.
- **Cards** at the lower left: approvals, questions from workers, and a problem of this laptop.

### Plan review
Contracts on one side, tasks on the other, grouped by laptop, with files and order. The owner can edit contracts and instructions, move or remove a task, leave out extra workers, ask for a new plan with a comment, or drop the plan. "Fix this before the start" lists broken rules and blocks Start. Everybody else can read the plan.

### Board
Columns To do, In progress, Merged, Needs attention. Same data as the table, for people who prefer lists and for screen readers. The owner can add a task here, for anybody, for one laptop or for one worker.

### Toolbox
For this laptop, and the same in every team:

- **AI tools:** on or off, usual model, daily token cap, used today, another command-line agent, what workers may run, start tasks without asking, API keys, own plugins.
- **Workers:** one card each. New worker, change, copy, pause, remove; kind, name, role, tool, model, effort, instructions, commands, skills; how many at once; whether the Captain may add some.
- **Connectors:** ready-made ones, or your own.
- **Skills:** write one, switch it on, share it with the team.
- **Phone:** password, the code to scan, and the signed-in phones.

### On a phone
The same screens, one at a time: Table, Board and Team at the bottom, windows come up from below. Invite, Toolbox, colors and Sign out are under More. On a tablet, colors and Leave are under More.

The Toolbox shows AI tools, Workers and Skills. What may only be changed at the laptop says so.

## Who may do what

The owner gives the goal, starts, pauses, stops, and changes tasks and the Captain. So does the person at the main laptop, if that is somebody else at the moment. Everybody can write messages, share a skill, stop work on their own laptop, and leave.

## Flows

**First team, same room**

1. Asha: Create a team, paste the GitHub address, Create team.
2. Asha: Invite, Copy link, paste it in the team chat.
3. Ben and Chen: open the link, Join team. Their laptops appear on the table.
4. Asha: in the goal bar, choose Chen's Claude Code and its model as Captain.
5. Asha: type the goal, Make a plan. Chen allows the planning call. Asha reviews the plan and presses Start.
6. Each person allows the tasks for their laptop one by one, or presses "Always allow" once. That stays on for this laptop, also in other teams.
7. "Finished: 6 tasks merged." Then "Copy merge command", "Open the result" or "New goal".

**Ben's battery dies**

1. The lid of Ben's laptop goes half down and its screen says "Connection lost" while the grace period runs.
2. The lid closes. His two bricks fly on to Asha's and Chen's workers, who go on from the progress he had saved.
3. Ben charges and opens the app: "Return to Night Market". His laptop opens and takes new work.

**Asha, the owner, loses Wi-Fi**

1. The others see "Lost the main laptop. Trying again", then "Asking whether the main laptop is still there".
2. Ben is next in line: "This laptop is taking over the team". The flag moves to him. Work on every laptop went on meanwhile.
3. Asha returns as a member and is still the owner. To lead from her laptop again she clicks it and presses "Make it the main laptop".

**Asha steers from the bus**

1. At her laptop: Toolbox, Phone, choose a password, "Go online", scan the code.
2. On the phone: her password. She sees the same table.
3. She types a goal, reads the plan, presses Start, and allows the tasks for her laptop.
4. "1 question" appears under Table when somebody has to decide.

**A provider reaches its limit**

1. The worker sits down, with "Resting until 21:00" above it.
2. Its task goes to another worker, on the same laptop if possible.

**Closing the app during work**

1. Leave says what happens: "Work in progress on this laptop is saved and goes to the others. The next laptop becomes the main one."
2. The app saves, passes the main role on, and closes.

## Messages people see

| Moment | Text |
|---|---|
| No AI tool found | "No AI tool found on this laptop. Install one, sign in once, then press Check again." |
| Cannot push | "This laptop can read the repository but not push to it. Ask the owner to add you on GitHub, then press Check again." |
| Wrong passcode, or the team is closed | "The team code or passcode is wrong, or the team is not open right now." |
| Going online | "Getting an internet address from Cloudflare. The new link appears here." |
| Invite for another network | "This link works only on the owner's own network (192.168.1.x). This laptop is on another one (192.168.29.x). Join the same Wi-Fi, or ask the owner to press "Go online" under Invite and to send you the new link." |
| The relay does not answer | "The team did not answer. Ask the owner whether their app is open." |
| Nobody online but you | "You can start alone. Teammates can join while work is running." |
| All providers resting | "Every AI tool on the team is resting. The next one is back at 21:00." |
| Nobody can work | "No laptop can take work now. It goes on as soon as one can." |
| Main laptop alive, but out of reach | "The main laptop is running, but this one cannot reach it. Join the same Wi-Fi, or ask the owner to press Go online" |
| No connection to git | "No connection to the git server. Work on this laptop goes on and is sent later" |
