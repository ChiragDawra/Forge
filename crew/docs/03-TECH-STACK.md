# Tech stack

Rule for every choice: free to run, no native modules, same code on macOS, Windows and Linux.

| Layer | Choice | Why this one | Passed over |
|---|---|---|---|
| Language | TypeScript, ES modules, Node 20+ | Existing code; one language end to end | |
| Desktop shell | Electron 33 | Runs CLIs and git as child processes on all three systems; already in the project | Tauri: a second language, and a Node sidecar would still be needed |
| Build | electron-vite 3, Vite 6 | Already in the project | |
| Interface | React 18 | Already in the project | |
| Simulation | Canvas 2D, own small isometric renderer | No dependency, no image assets to license, crisp at any zoom | Pixi.js: a large library for a small scene |
| Styling | Plain CSS with variables | Small surface, easy light and dark themes | |
| Fonts | Bricolage Grotesque, Instrument Sans, Martian Mono, bundled through Fontsource | Work offline | Web font links: fail without internet |
| Agent runtime | The person's own CLIs in headless mode | No API keys, no cost beyond plans they have | Provider SDKs: need paid keys |
| Agent tools | One MCP server, `crew`, over stdio | The one tool format all these CLIs share | |
| Transport | WebSocket (`ws`) through a relay | Works on a LAN, behind NAT, and on free hosts | WebRTC: needs signalling and TURN |
| Encryption | Node `crypto`: scrypt, AES-256-GCM, Ed25519 | Built in, no dependency | |
| Encryption in the browser | `@noble/hashes`, `ciphers`, `curves` | The browser's own functions are not there on a plain `http` page in the Wi-Fi | WebCrypto alone |
| Phone page | The same React window, built with Vite | One interface to maintain, nothing to install on the phone | A native app: two stores, a second code base |
| QR code | `uqr` | Small, no dependency of its own | |
| Shared store | Git | Every team has it, it already holds the code, and `push` is an atomic lock | A database: a server to pay for |
| Free online relay | Cloudflare Workers + Durable Objects | A free plan with WebSockets that sleep when quiet | An always-on server |
| Tests | Vitest, real git, real sockets, a practice agent | Tests the actual moving parts at no token cost | |
| App test | `scripts/drive-app.mjs` over the DevTools protocol | Operates the real or packaged app, no test library | Playwright: one more dependency |
| Packaging | electron-builder 25 | dmg, zip, nsis, AppImage and deb from one config | |
| Licence | MIT | Everybody may use and change it | |
| CI | GitHub Actions, `.github/workflows/crew.yml` | Builds on the three systems | |

## Runtime dependencies

Two: `ws` and `cross-spawn` (for Windows `.cmd` programs). React, the fonts, the browser encryption and the QR code are bundled when the app is built. All of them are listed in [THIRD-PARTY-NOTICES.txt](../THIRD-PARTY-NOTICES.txt).

## Providers

| Provider | Command | Cost | Structured plan | Live events | Connectors |
|---|---|---|---|---|---|
| Claude Code | `claude -p` | Claude plan | `--json-schema` | `stream-json` | `--mcp-config` |
| Codex | `codex exec` | ChatGPT plan | `--output-schema` | `--json` | `-c mcp_servers…` |
| Antigravity | `agy -p` | Google account quota | `--json-schema` | `stream-json` | workspace file |
| Gemini CLI | `gemini -p` | Google account or key | asked for in the prompt | `stream-json` | workspace file |
| OpenCode | `opencode run` | **free** hosted models, or local Ollama | asked for in the prompt | `--format json` | inline config |
| Custom | anything you type | yours | asked for in the prompt | plain text | none |

The workspace file is put back as it was after each run and is never committed.

**Effort**, how hard a model may think, is passed on where the tool has it: Claude Code (`--effort`), Codex, Antigravity (`--effort`) and OpenCode (`--variant`). The levels come from the tool where it reports them. A level the model does not know is left out.

**How far each one was tried**

| Provider | State |
|---|---|
| Claude Code | Worked in a team of two on one Mac, with Haiku |
| OpenCode | Worked in a team of two on one Mac, with the free model `opencode/big-pickle` |
| Antigravity | The CLI was run once with one small task, and its output is a test fixture. Not yet used in a team |
| Codex | Version 0.180.0 was run for real with single tasks: files, commands, team tools and structured answers. Not yet used in a team |
| Gemini CLI | Never run. Written from its documentation and tested against sample output |
| Custom | Tested with small scripts |

**API keys.** Claude Code, Codex and Antigravity are started without the API-key variables of the computer, so they use the plan the person signed in with. "Never use API keys" in the Toolbox controls this and is on by default. Gemini CLI, OpenCode and custom commands keep the variables, because for some people a free key is the only way in. If you have a paid key set, it can be used there.

**Free does not mean private.** Hosted free models may keep prompts. The app does not warn about this next to the model, so the [guide](../GUIDE.md) does. For private work use a plan or a local model.

## Connecting laptops for free

| Situation | Relay | Cost | Tried |
|---|---|---|---|
| Same Wi-Fi | On the main laptop, automatic | none | on one computer |
| Different networks, quick | Owner presses "Go online": a Cloudflare quick tunnel to that same relay | none, no account; needs `cloudflared` installed | yes, through real tunnels, on one computer |
| Different networks, dependable | `relay-worker/` on Cloudflare's free plan | none; needs a free account | on Cloudflare's local runtime, never deployed |
| Own server | `Dockerfile` | the server | no |

All of them also serve the phone page. The [website](https://forge-ebon-eta.vercel.app) has it too: Vercel builds it from the folder `crew` with the settings in `vercel.json`, for free.

The relay forwards ciphertext only, so where it runs does not affect the privacy of the content. It does see the team code, member names, a proof of the passcode (not the passcode), addresses and connection times.

## Installers

Nothing is signed with a paid certificate. The Mac app gets a local signature while it is packed, because without one other Macs call it damaged. What people see on first start is in the [guide](../GUIDE.md).
