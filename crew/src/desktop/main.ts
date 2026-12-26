// Electron main process: a window around session.ts, invite links, notifications, sleep.
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, powerMonitor, powerSaveBlocker, shell } from 'electron';
import { delimiter, dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { codexInVsCode } from '../core/drivers/codex.js';
import { PROVIDER_NAMES } from '../core/providers.js';
import { METHODS, type AppEvent, type CrewApi } from './api.js';
import { Session } from './session.js';

const here = dirname(fileURLToPath(import.meta.url));
let win: BrowserWindow | null = null;
let link: string | undefined;
let leaving = false;

const findLink = (args: string[]) => args.find((a) => a.startsWith('forgecrew://'));

/** Apps started from the Dock or a menu get a bare PATH, so ask the login shell for the real one. */
async function readPath(): Promise<void> {
  if (process.platform === 'win32') return;
  const home = app.getPath('home');
  // shortcut: read once at the start, so after an update of the VS Code extension the app needs a restart.
  const usual = ['/opt/homebrew/bin', '/usr/local/bin', ...['.local/bin', '.opencode/bin', '.bun/bin', '.gemini/bin'].map((d) => join(home, d)), ...(await codexInVsCode(home))];
  const fromShell = await new Promise<string>((resolve) => {
    execFile(process.env.SHELL || '/bin/sh', ['-ilc', 'printf "__PATH__%s__PATH__" "$PATH"'], { timeout: 5000, env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' } }, (_e, out) => resolve(String(out ?? '').match(/__PATH__(.*?)__PATH__/s)?.[1] ?? ''));
  });
  process.env.PATH = [...new Set([...fromShell.split(delimiter), ...(process.env.PATH ?? '').split(delimiter), ...usual])].filter(Boolean).join(delimiter);
}

function send(e: AppEvent): void {
  if (win && !win.isDestroyed()) win.webContents.send('crew:event', e);
}

function openInvite(url?: string): void {
  if (!url) return;
  link = url;
  send({ type: 'invite', link: url });
  win?.show();
  win?.focus();
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'Forge Crew',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#12342E' : '#1F6B5A',
    show: false,
    webPreferences: { preload: join(here, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once('ready-to-show', () => win?.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win?.webContents.getURL()) e.preventDefault();
  });
  win.webContents.session.setPermissionRequestHandler((_w, permission, done) => done(permission === 'clipboard-sanitized-write'));
  win.on('closed', () => (win = null));
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(here, '../renderer/index.html'));
}

if (process.env.FORGE_CREW_HOME) app.setPath('userData', join(process.env.FORGE_CREW_HOME, 'window')); // a second copy for tests
const first = app.requestSingleInstanceLock();
if (!first) app.quit();

app.on('second-instance', (_e, args) => {
  win?.show();
  if (win?.isMinimized()) win.restore();
  win?.focus();
  openInvite(findLink(args));
});
app.on('open-url', (e, url) => {
  e.preventDefault();
  if (url.startsWith('forgecrew://')) openInvite(url);
});

if (first)
  app.setAboutPanelOptions({ applicationName: 'Forge Crew', copyright: 'Copyright © 2026 Chirag Dawra', credits: 'Free software under the MIT License. The licences of everything in it are in the folder "licences" of the app.' });
  void app.whenReady().then(async () => {
    if (app.isPackaged) app.setAsDefaultProtocolClient('forgecrew');
    link ??= findLink(process.argv);

    // The team tools run as a small Node program next to the app, started by each AI tool.
    const tools = join(here, '../preload/tools.cjs').replace('app.asar', 'app.asar.unpacked');
    const session = new Session({
      version: app.getVersion(),
      page: join(here, '../web').replace('app.asar', 'app.asar.unpacked'),
      ready: readPath(),
      mock: process.env.CREW_ALLOW_MOCK === '1',
      mcp: { command: process.execPath, args: [tools], env: { ELECTRON_RUN_AS_NODE: '1' } },
      // Tests keep to this computer, where no firewall asks.
      team: process.env.CREW_LISTEN ? { listen: process.env.CREW_LISTEN, address: () => process.env.CREW_LISTEN! } : undefined,
      openPath: (p) => void shell.openPath(p),
      openLink: (u) => void shell.openExternal(u),
      pickFolder: async () => {
        const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'], message: 'Choose a folder that has a git repository' });
        return r.canceled ? null : r.filePaths[0];
      },
    });

    let awake: number | undefined;
    session.on('event', (e: AppEvent) => {
      send(e);
      if (e.type !== 'team') return;
      if (session.busy && awake === undefined) awake = powerSaveBlocker.start('prevent-app-suspension');
      else if (!session.busy && awake !== undefined) {
        powerSaveBlocker.stop(awake);
        awake = undefined;
      }
    });
    session.on('ask', (r) => {
      if (win?.isFocused() || !Notification.isSupported()) return;
      const body = r.kind === 'task' ? `Allow "${r.task.title}" with ${PROVIDER_NAMES[r.worker.provider as keyof typeof PROVIDER_NAMES]}?` : `Allow a Captain call with ${PROVIDER_NAMES[r.job.provider as keyof typeof PROVIDER_NAMES]}?`;
      const n = new Notification({ title: 'Your team asks', body });
      n.on('click', () => (win?.show(), win?.focus()));
      n.show();
    });
    powerMonitor.on('resume', () => void session.wake());

    ipcMain.handle('crew:call', async (e, method: keyof CrewApi, args: unknown[]) => {
      if (e.sender !== win?.webContents || !METHODS.includes(method)) return { ok: false, error: 'Not allowed.' };
      try {
        const value = await (session[method] as (...a: unknown[]) => Promise<unknown>)(...args);
        // The window asks for this first, so an invite that started the app is not lost.
        if (method === 'current' && link) setTimeout(() => link && (send({ type: 'invite', link }), (link = undefined)), 50);
        return { ok: true, value };
      } catch (err) {
        return { ok: false, error: String((err as Error).message ?? err).slice(0, 600) };
      }
    });

    createWindow();
    app.on('activate', () => !win && createWindow());

    // Save work and pass the main role on before the app goes away.
    app.on('before-quit', (e) => {
      if (leaving) return;
      e.preventDefault();
      leaving = true;
      win?.hide();
      void Promise.race([session.quit(), new Promise((r) => setTimeout(r, 25_000))]).then(() => app.exit(0));
    });
  });

app.on('window-all-closed', () => app.quit());
