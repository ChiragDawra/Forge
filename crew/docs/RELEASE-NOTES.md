One Captain plans, and every teammate's laptop builds its part with the AI coding tools that person already has.

**New in 0.1.2**

- "Go online" no longer gives up. Cloudflare sometimes needs ten minutes or more to make a new internet address work. The app now waits for it in the background, tries a second and a third address when the first takes long, the team goes on working, and the new invite link appears by itself.
- The invite window says clearly when a link works on your Wi-Fi only.
- When joining fails, the message says why, for example that the two laptops are on different networks, and what to do.
- When the main laptop of an online team disappears, the next one takes over in about half a minute instead of a minute and a half.
- Safer: a laptop runs no hooks or settings out of the team's repository, and asks its person before planning for somebody else, unless they chose "Always allow".
- Codex is found when only its VS Code extension is installed.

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
