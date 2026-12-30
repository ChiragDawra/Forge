One Captain plans, and every teammate's laptop builds its part with the AI coding tools that person already has.

**New in 0.1.3: connections that hold**

- One invite link works nearby and far away. It holds every address of the team, and the app takes the first that answers.
- Joining keeps trying for 20 seconds, so it does not matter who opens the app first. Nobody else notices when somebody joins.
- Changed the Wi-Fi, or opened the lid? The laptop finds its team again by itself.
- When a team goes online, people on the same Wi-Fi stay connected directly.
- When the main laptop dies at a bad moment, the next one learns from the others and from git what it missed, so finished work is not lost and not given out again.
- With a meeting server of your own, a team is reachable from anywhere at once. Without one, "Go online" uses a free Cloudflare tunnel, whose address can take minutes. The app waits for it in the background.

**Which file?**

- Mac with an Apple chip: `mac-arm64.dmg`. Mac with an Intel chip: `mac-x64.dmg`
- Windows: `.exe`
- Ubuntu and Debian: `.deb`. Other Linux systems: `.AppImage`

**First start.** The app is not signed with a paid certificate, so your system asks once.

- macOS: open it, then System Settings, Privacy & Security, **Open Anyway**
- Windows: **More info**, then **Run anyway**
- Linux: the `.deb` needs nothing more. For the AppImage run `chmod +x`; if it says that FUSE is missing, start it with `--appimage-extract-and-run`

**You also need** git, signed in to the place where your project is, and one AI tool: Claude Code, Codex, Antigravity, Gemini CLI or OpenCode, which has free models.

**Coming from an older version?** Install the new version over the old one. Your settings and teams stay.

Press **Practice run** first. It shows everything with pretend agents and uses no tokens.

Everybody in one team should use the same version. How to use it: [guide](https://github.com/ChiragDawra/Forge/blob/main/crew/GUIDE.md). How to share it with a team: [sharing](https://github.com/ChiragDawra/Forge/blob/main/crew/SHARING.md). MIT License.
