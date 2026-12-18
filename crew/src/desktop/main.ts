// Electron main process: the same core as the CLI, with a window.
// The person approves every task and planning job in the window ("Ask me" queue).
import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Agent, type ApprovalRequest } from '../core/agent.js';
import { loadProfile, saveProfile, validateConnector, type Connector, type Profile } from '../core/connectors.js';
import { detectProviders } from '../core/drivers/index.js';
import { Hub } from '../core/hub.js';
import type { Plan } from '../core/plan.js';
import { makeInvite, newPasscode, newTeamCode, parseInvite, type ProviderId } from '../core/protocol.js';
import { startRelay, type RelayHandle } from '../core/relay.js';

const here = dirname(fileURLToPath(import.meta.url));
const home = process.env.FORGE_CREW_HOME ?? join(homedir(), '.forge-crew');
let win: BrowserWindow | null = null;
let hub: Hub | null = null;
let agent: Agent | null = null;
let relay: RelayHandle | null = null;
let profile: Profile;
const pending = new Map<string, (ok: boolean) => void>();
let nextId = 1;

const send = (channel: string, data: unknown) => win?.webContents.send(channel, data);
const log = (line: string) => send('log', `${new Date().toLocaleTimeString()}  ${line}`);

function approve(req: ApprovalRequest): Promise<boolean> {
  const id = String(nextId++);
  send('approval', { id, req });
  return new Promise((resolve) => pending.set(id, resolve));
}

function pushState() {
  send('state', {
    hosting: !!hub,
    joined: !!agent,
    roster: hub?.roster() ?? [],
    orchestrator: hub?.orchestrator,
    tasks: hub?.tasks ?? agent?.board ?? [],
  });
}

async function joinAs(relayUrl: string, team: string, pass: string) {
  const providers = await detectProviders(process.env.CREW_ALLOW_MOCK === '1', profile.models);
  agent = new Agent({ relay: relayUrl, team, passcode: pass, workdir: join(home, 'teams', team, 'me'), profile, providers, approve, log });
  agent.on('board', pushState);
  await agent.start();
  pushState();
  return providers;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    title: 'Forge Crew',
    webPreferences: { preload: join(here, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(here, '../renderer/index.html'));
}

app.whenReady().then(async () => {
  profile = await loadProfile();

  ipcMain.handle('detect', async () => ({ providers: await detectProviders(process.env.CREW_ALLOW_MOCK === '1', profile.models), profile }));
  ipcMain.handle('profile:save', async (_e, p: Profile) => {
    for (const c of p.connectors) {
      const err = validateConnector(c);
      if (err) throw new Error(`${c.name}: ${err}`);
    }
    profile = p;
    await saveProfile(p);
    return p;
  });
  ipcMain.handle('connector:add', async (_e, c: Connector) => {
    const err = validateConnector(c);
    if (err) throw new Error(err);
    profile.connectors = [...profile.connectors.filter((x) => x.name !== c.name), c];
    await saveProfile(profile);
    return profile;
  });

  ipcMain.handle('host', async (_e, o: { remote: string; relay?: string; publicRelay?: string; teamName?: string }) => {
    let relayUrl = o.relay?.trim();
    if (!relayUrl) {
      relay ??= await startRelay({ port: 7420, log });
      relayUrl = `ws://localhost:${relay.port}`;
    }
    const team = newTeamCode();
    const pass = newPasscode();
    hub = new Hub({ relay: relayUrl, team, passcode: pass, remote: o.remote, workdir: join(home, 'teams', team), teamName: o.teamName, log });
    hub.on('update', pushState);
    hub.on('finished', () => log('All tasks are merged or failed. Review crew/integration and merge it yourself.'));
    await hub.start();
    await joinAs(relayUrl, team, pass); // the owner's laptop is a member too
    return { team, pass, invite: makeInvite(o.publicRelay?.trim() || relayUrl, team, pass) };
  });

  ipcMain.handle('join', async (_e, o: { invite?: string; relay?: string; team?: string; pass?: string }) => {
    const p = o.invite ? parseInvite(o.invite) : { relay: o.relay!, team: o.team!, pass: o.pass };
    const pass = o.pass || p.pass;
    if (!pass) throw new Error('Enter the team passcode.');
    return joinAs(p.relay, p.team, pass);
  });

  ipcMain.handle('orchestrator', (_e, o: { member: string; provider: ProviderId }) => {
    hub?.setOrchestrator(o.member, o.provider);
    pushState();
  });
  ipcMain.handle('plan', async (_e, goal: string) => hub!.plan(goal));
  ipcMain.handle('run', async (_e, plan: Plan) => {
    await hub!.run(plan);
    pushState();
  });
  ipcMain.handle('approval:answer', (_e, o: { id: string; ok: boolean }) => {
    pending.get(o.id)?.(o.ok);
    pending.delete(o.id);
  });

  createWindow();
});

app.on('window-all-closed', () => {
  hub?.close();
  agent?.close();
  void relay?.close();
  app.quit();
});
