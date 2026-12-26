One Captain plans, and every teammate's laptop builds its part with the AI coding tools that person already has.

**New in 0.1.1**

- When a team is online, the code for the phone leads to [a website whose address stays the same](https://forge-ebon-eta.vercel.app). A phone can stay signed in when the team gets a new address.
- On a slow or stalled connection, finished work no longer waits behind a queue of saves and looks into git.

**Which file?**

- Mac with an Apple chip: `mac-arm64.dmg`. Mac with an Intel chip: `mac-x64.dmg`
- Windows: `.exe`
- Ubuntu and Debian: `.deb`. Other Linux systems: `.AppImage`

**First start.** The app is not signed with a paid certificate, so your system asks once.

- macOS: open it, then System Settings, Privacy & Security, **Open Anyway**
- Windows: **More info**, then **Run anyway**
- Linux: the `.deb` needs nothing more. For the AppImage run `chmod +x`; if it says that FUSE is missing, start it with `--appimage-extract-and-run`

**You also need** git, signed in to the place where your project is, and one AI tool: Claude Code, Codex, Antigravity, Gemini CLI or OpenCode, which has free models.

**Coming from 0.1.0?** Install the new version over the old one. Your settings and teams stay.

Press **Practice run** first. It shows everything with pretend agents and uses no tokens.

Everybody in one team should use the same version. How to use it: [guide](https://github.com/ChiragDawra/Forge/blob/main/crew/GUIDE.md). How to share it with a team: [sharing](https://github.com/ChiragDawra/Forge/blob/main/crew/SHARING.md). MIT License.
