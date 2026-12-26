# Sharing Forge Crew

How to give the app to other people, and what happens on their laptops. How to use it is in the [guide](GUIDE.md).

## The short version

1. The download page is [here](https://github.com/ChiragDawra/Forge/releases/latest). How to make one for a new version is in [section 1](#1-make-a-download-page).
2. Each friend installs the app, git and one AI tool ([section 2](#2-what-each-friend-does)).
3. You create a team and send the invite link. They open it. Done.

Nobody needs an account for Forge Crew. There is no server of yours that has to run, and nothing to pay for.

## 1. Make a download page

The workflow in `.github/workflows/crew.yml` builds the installers for all three systems on GitHub's computers and puts them into a draft release. Versions 0.1.0 and 0.1.1 were made this way. Install the files of a draft once before you publish it: for 0.1.0 this found that the app did not start on new Ubuntu versions, although all tests had passed.

1. Commit and push the project.
2. Set a tag that starts with `crew-v`. The number should be the `version` in `crew/package.json`:

```bash
git tag crew-v0.1.1 && git push origin crew-v0.1.1
```

3. Open the repository on GitHub, then **Actions**. Wait until the run is green.
4. Open **Releases**. There is a draft with the files. Read it, then press **Publish release**.
5. Send people the address of that page.

| File | For |
|---|---|
| `Forge-Crew-mac-arm64.dmg` | Mac with an Apple chip (M1 and newer) |
| `Forge-Crew-mac-x64.dmg` | Mac with an Intel chip |
| `Forge-Crew-win-x64.exe` | Windows |
| `Forge-Crew-linux-amd64.deb` | Ubuntu, Debian |
| `Forge-Crew-linux-x86_64.AppImage` | Other Linux systems |
| `SHA256SUMS.txt` | Checksums, to see that a download is complete |

The file names have no version in them, so links such as `…/releases/latest/download/Forge-Crew-win-x64.exe` always give people the newest one.

**For the next version:** raise `version` in `crew/package.json`, commit, and set a new tag. The app does not update itself, so tell people to download it again. Everybody in one team should use the same version.

**Without GitHub:** run `npm run package`. It builds for the system you are on, and the file is in `release/`. You can send it by AirDrop, USB stick or a shared folder.

**From the source code:** anybody with Node.js 20 or newer can also clone the repository and run `npm install` and `npm run dev` in `crew/`. Invite links then have to be pasted, because the system only knows an installed app.

## 2. What each friend does

About ten minutes, best on the day before.

1. **Install the app.** It is not signed with a paid certificate, so the system asks the first time:
   - **macOS:** open it once, then go to System Settings, Privacy & Security, and press **Open Anyway**.
   - **Windows:** in the blue window press **More info**, then **Run anyway**.
   - **Linux:** install the `.deb` on Ubuntu and Debian. Elsewhere make the AppImage executable; if it says that FUSE is missing, start it with `--appimage-extract-and-run`.
2. **Install git** and sign in, so that they can push to your project. With GitHub: `gh auth login`.
3. **Install one AI tool** and sign in to it once: Claude Code, Codex, Antigravity, Gemini CLI or OpenCode. OpenCode has free models and needs no account. The table with the commands is in the [guide](GUIDE.md#1-what-each-laptop-needs).
4. **Press Practice run.** It shows everything with pretend agents and uses no tokens. If it works, the laptop is ready.

You add each friend as a collaborator of the repository **you build together**. They need no access to the Forge Crew repository.

## 3. The day itself

| You | They |
|---|---|
| Create a team, paste the project's address | |
| Same room: "Same network". Different places: "Online", which needs `cloudflared` on your laptop | |
| Invite, Copy link, send it | Open the link, or **Join a team** and paste it |
| Choose the Captain, type the goal, check the plan, Start | Allow the tasks for their laptop, or "Always allow" |
| Watch, answer, change things, also from your phone | Watch, write messages, help |

The link contains the passcode. Send it to your team only, never into a public channel.

If the link does nothing when they press it, the chat app does not know such links. Copy and paste always works.

## 4. What happens on their laptop

People will ask this, and they should.

| Question | Answer |
|---|---|
| Whose tokens are used? | Their own AI tool, with their own sign-in, for the tasks their laptop takes. Nobody's plan is shared |
| Can it start without asking? | No, unless they switch on "Start tasks without asking me" |
| What may it run? | Edits in a separate copy of the project, plus the usual build and test commands. They can choose "No commands" |
| What leaves the laptop? | Code goes to your git repository. Status, messages and short results go to the team, encrypted. Sign-ins and secrets stay |
| Can the owner read their files? | The app has no function for that. But a task is an instruction to an AI tool on their laptop, so they should join only people they trust |
| Where does it keep things? | In `~/.forge-crew`. Results they open are in `~/ForgeCrew` |
| How do they get rid of it? | Delete the app and `~/.forge-crew`. The branches named `crew/…` in the project repository stay until somebody deletes them |

If one laptop drops out, its tasks go to the others. If yours drops out, another one takes over, and you can take the role back later.

## 5. Your phone

1. On your laptop: **Toolbox, Phone**. Choose a password with at least 8 characters.
2. If the team is on this laptop only, press "Over this Wi-Fi" or "Go online".
3. Scan the code with the phone's camera and type the password.

You can then give goals, review and start plans, allow tasks, answer questions, write messages, add tasks, and create or change workers. What may run on your laptop at all, and connectors, can only be changed at the laptop.

Every member can do the same for their own laptop. Your laptop has to be on, with the app open.

**The website.** When the team is online, the code leads to [forge-ebon-eta.vercel.app](https://forge-ebon-eta.vercel.app). Its address stays the same, so a phone can stay signed in even when the team's own address changes. On the same Wi-Fi, the page comes from the main laptop instead.

| On the website | What it needs |
|---|---|
| **Watch the demo** | nothing |
| Sign in to your team | the main laptop is on, the app is open, you pressed "Go online", and you chose a phone password under **Toolbox, Phone** |

The website is just the page. It stores nothing, and the phone talks to your team directly. The link carries the team's passcode behind a `#`, and browsers do not send that part to the website. You still trust whoever runs a website with the page it shows you.

**A website of your own (optional).** Do this if you build your own version of the app. It is free on [Vercel](https://vercel.com):

1. Sign in at vercel.com with GitHub, then **Add New, Project**, and import the repository.
2. Set **Root Directory** to `crew`. Leave everything else as it is: [vercel.json](vercel.json) holds the rest.
3. Press **Deploy**. Use the address that Vercel shows under **Domains**. Only that one is public; the others ask for a Vercel sign-in.
4. Write that address into `WEBSITE` in `src/core/phone.ts` and build the app again. Use only an address that belongs to you.

Every push to `main` updates the website at once, but not the apps people have installed. If a change touches what phones and laptops say to each other, publish a new version of the app with it. The branches named `crew/…`, where teams put their work, are left out.

**A meeting point that stays (optional).** With `npm run deploy` in `relay-worker/` and a free Cloudflare account, the team's address stays the same, and the same address also serves the phone page. See the [guide](GUIDE.md#5-how-the-laptops-reach-each-other).

## 6. Rehearse once

Nobody has tried this with two physical laptops yet. Do it before it counts:

1. Two laptops, one small goal such as "a page with a counter".
2. Close the lid of the second laptop during the work. Its task should move to yours.
3. Open it again. It should come back by itself.
4. Go online, then open the phone page with Wi-Fi switched off on the phone.

If something fails: the tables in [section 7 of the guide](GUIDE.md#7-when-something-goes-wrong).

## 7. The licence

Forge Crew is under the [MIT License](LICENSE). Everybody may use, change, share and sell it, as long as your copyright line and the licence text stay with it. There is no warranty.

- What contributors send in is under the same licence, unless they say otherwise.
- The packages and fonts inside have licences of their own: [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt). After changing packages run `npm run notices`. The checks on GitHub fail when it is out of date.
- The licence covers this project only. What a team builds with it belongs to the team, and the AI tools keep their own terms ([guide, section 8](GUIDE.md#8-accounts-and-terms)).
- The ideas taken from Munder Difflin are listed in the [reference study](docs/01-REFERENCE-STUDY.md). None of its code or art is included.
