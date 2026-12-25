# Forge

[![Forge Crew, 25 second video](crew/brag-output/brag.jpg)](crew/brag-output/brag.mp4)

This repository holds two apps.

| App | What it does | Start here |
|---|---|---|
| **Forge Crew**, in [`crew/`](crew) | One AI plans, and every teammate's laptop builds its part with the AI coding tools that person already has. No API keys | [crew/README.md](crew/README.md) |
| **Forge**, in [`src/`](src) | The earlier app: one prompt to a finished full-stack app, on one computer, with API keys | [FORGE_PROJECT.md](FORGE_PROJECT.md) |

## Download Forge Crew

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

## Licence

Both are under the [MIT License](LICENSE). The music in the video is by Sascha Ende ([ende.app](https://ende.app)), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
