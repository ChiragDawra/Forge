// Operates the real desktop app like a person would: a practice run in one copy, then two copies
// as two laptops of one team, then the main one disappears. Uses pretend agents only.
//
//   npm run build && npm run smoke            the app from this folder
//   npm run smoke -- --app <path to program>  a packaged app
//   npm run smoke -- --shots <folder>         also keep pictures
//   npm run smoke -- --size 1000x700          in a small window, where some buttons move into "More"
//   npm run smoke -- --online                 also through a real Cloudflare tunnel (needs cloudflared)
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const packaged = arg('--app');
const shots = arg('--shots');
const online = process.argv.includes('--online');
const patience = 15 * 60_000;
const size = arg('--size')?.split('x').map(Number);
if (shots) mkdirSync(shots, { recursive: true });
const program = packaged ?? (await import('electron')).default;
const base = realpathSync(mkdtempSync(join(tmpdir(), 'crew-smoke-')));
const REAL = ['claude', 'codex', 'antigravity', 'gemini', 'opencode', 'custom'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const freePort = () =>
  new Promise((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

const apps = [];
const say = (text) => console.log(`${((performance.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${text}`);
const t0 = performance.now();

/** One copy of the app with its own home, and a line into its window. */
async function open(name, { link, profile = {} } = {}) {
  const home = join(base, name);
  mkdirSync(home, { recursive: true });
  const file = join(home, 'profile.json');
  if (!existsSync(file)) writeFileSync(file, JSON.stringify({ name, connectors: [], off: REAL, ...profile }));
  const port = await freePort();
  const started = performance.now();
  const args = [...(packaged ? [] : [root]), `--remote-debugging-port=${port}`, ...(process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []), ...(link ? [link] : [])];
  const child = spawn(program, args, { env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, FORGE_CREW_HOME: home, CREW_ALLOW_MOCK: '1', CREW_LISTEN: '127.0.0.1', CREW_MOCK_MS: '300', CREW_MOCK_CHAT: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (log = (log + d).slice(-8000)));
  const app = { name, child, home, get log() { return log; } };
  apps.push(app);

  let target;
  for (let i = 0; i < 150 && !target; i++) {
    if (child.exitCode !== null) throw new Error(`${name} ended at once:\n${log}`);
    target = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page' && t.url !== 'about:blank'), () => undefined);
    if (!target) await sleep(100);
  }
  if (!target) throw new Error(`${name} shows no window:\n${log}`);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => (ws.once('open', done), ws.once('error', fail)));
  const waiting = new Map();
  const errors = [];
  let n = 0;
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.id) (waiting.get(m.id)?.(m), waiting.delete(m.id));
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  const send = (method, params = {}, ms = 20_000) =>
    new Promise((done, fail) => {
      const id = ++n;
      const timer = setTimeout(() => fail(new Error(`${name}: no answer to ${method}`)), ms);
      waiting.set(id, (m) => (clearTimeout(timer), m.error ? fail(new Error(m.error.message)) : done(m.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send('Runtime.enable');
  await send('Page.enable');
  if (size) await send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 0, mobile: false });

  app.errors = errors;
  app.js = async (code) => {
    const r = await send('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${name}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  app.text = () => app.js(`return document.body?.innerText ?? ''`); // no body yet while the page is loading
  app.see = async (what, ms = 20_000) => {
    const until = Date.now() + ms;
    const ok = typeof what === 'string' ? (t) => t.includes(what) : (t) => what.test(t);
    let t = '';
    while (Date.now() < until) {
      if (ok((t = await app.text()))) return t;
      await sleep(80);
    }
    throw new Error(`${name} never showed ${what}. It shows:\n${t.slice(0, 1500)}`);
  };
  /** Press a button by the start of its text. */
  app.press = async (label, ms = 10_000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const done = await app.js(`const top = document.querySelector('dialog[open]') ?? document;
        const b = [...top.querySelectorAll('button, [role=tab]')].find((b) => b.innerText.trim().startsWith(${JSON.stringify(label)}) && !b.disabled);
        b?.click(); return !!b;`);
      if (done) return;
      await sleep(80);
    }
    throw new Error(`${name} has no button "${label}"`);
  };
  /** Leave the team. On a small screen the button is behind "More". */
  app.leave = async () => {
    if (!(await app.js(`return [...document.querySelectorAll('.top button')].some((b) => b.innerText.trim() === 'Leave')`))) await app.press('More');
    await app.press('Leave');
    await app.see(/Leave .+\?/);
    await app.press('Leave');
  };
  /** Type like a person: focus, then real input events. */
  app.type = async (selector, text) => {
    await app.js(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('no ' + ${JSON.stringify(selector)}); el.focus(); el.select?.();`);
    await send('Input.insertText', { text });
  };
  app.shot = async (file) => {
    if (!shots) return;
    try {
      await send('Page.bringToFront');
      const { data } = await send('Page.captureScreenshot', { format: 'png' }, 5_000);
      writeFileSync(join(shots, `${file}.png`), Buffer.from(data, 'base64'));
    } catch (e) {
      // Without a graphics chip a covered window may never be drawn. The picture is an extra, not a check.
      say(`no picture ${file}: ${e.message}`);
    }
  };
  /** Close like the person would. True when it went by itself. */
  app.quit = async (ms = 28_000) => {
    const gone = new Promise((done) => (child.exitCode !== null ? done(true) : child.once('exit', () => done(true))));
    void send('Page.close').catch(() => {});
    return Promise.race([gone, sleep(ms).then(() => false)]);
  };
  // An invite link opens the form to join instead of the first screen.
  await app.see(link ? 'Invite link' : 'Create a team');
  app.startMs = Math.round(performance.now() - started);
  return app;
}

const check = (ok, what) => {
  if (!ok) throw new Error(what);
};

async function practice() {
  const a = await open('Pia');
  say(`first screen after ${a.startMs} ms`);
  await a.shot('1-start');
  await a.press('Practice run');
  await a.see('Make a plan');
  await a.type('.goal textarea', 'A small shop with a cart');
  await a.press('Make a plan');
  await a.see('Review the plan');
  await a.shot('2-plan');
  await a.press('Start');
  await a.see(/[1-5] of 6 merged/);
  const fps = await a.js(`let n = 0; const end = performance.now() + 2000;
    return new Promise((done) => { setTimeout(() => done(0), 5000); const f = (t) => { n++; t < end ? requestAnimationFrame(f) : done(n / 2); }; requestAnimationFrame(f); });`);
  await a.shot('3-running');
  await a.see('Finished: 6 tasks merged', 60_000);
  await sleep(1200);
  await a.shot('4-finished');
  await a.press('Board');
  await a.see('Shopping cart');
  await a.press('Messages');
  await a.see('Prices are whole numbers in cents.');
  await a.shot('5-board');
  say(`practice run finished, ${fps ? `drawn at ${Math.round(fps)} frames per second` : 'its window was covered and not drawn'}`);
  await a.leave();
  await a.see('Create a team');
  check(await a.quit(), 'the app did not close');
}

async function twoLaptops() {
  const a = await open('Asha');
  const remote = join(base, 'shop.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', remote);
  await a.press('Create a team');
  await a.type('.setup input', 'Shop');
  await a.js(`const el = document.querySelector('.setup .join > input') ?? document.querySelectorAll('.setup input:not([type=radio])')[1]; el.focus();`);
  await a.js(`document.execCommand('insertText', false, ${JSON.stringify(remote)});`);
  await a.press('Check');
  await a.see('Found.');
  await a.press('Create team');
  await a.see('Make a plan', 30_000);
  await a.press('Invite');
  const link = (await a.see('forgecrew://')).match(/forgecrew:\/\/\S+/)?.[0];
  check(link, 'no invite link');
  await a.shot('6-invite');
  await a.press('Close');

  // Ben opens the link: it starts the app and fills in the form.
  const b = await open('Ben', { link });
  check((await b.js(`return document.querySelector('.setup textarea').value`)) === link, 'the invite link is not in the form');
  await b.press('Join team', 20_000);
  await a.see('2 of 2 online');
  await b.see('2 of 2 online');
  say('second copy joined through the link');

  await a.type('.goal textarea', 'A small shop');
  await a.press('Make a plan');
  await answer([a, b], () => a.text().then((t) => t.includes('Review the plan')));
  await a.press('Start');
  await answer([a, b], () => b.text().then((t) => t.includes('Finished: 2 tasks merged')));
  await sleep(1000);
  await b.shot('7-ben-finished');
  const files = git(remote, 'ls-tree', '-r', '--name-only', 'crew/integration').split('\n');
  check(files.includes('src/api.js') && files.includes('src/ui.js'), `the repository has ${files}`);
  check(!files.some((f) => f.startsWith('STRAY')), 'a file outside a task was merged');
  say('both saw the plan finish, the work is in the repository');
  await phonePage(a);
  await takeover(a, b);
  check(await b.quit(), 'the app did not close');
  say('closed cleanly');
}

/** The phone page comes out of the app itself, and the Toolbox shows the way to it. */
async function phonePage(a) {
  await a.press('Toolbox');
  await a.press('Phone');
  await a.see('Choose a password for your phone');
  await a.type('dialog[open] input[type=password]', 'only for this test');
  await a.press('Switch phone access on');
  await a.see('Switch phone access off');
  const about = await a.js(`const { view } = await window.crew.current(); return { relay: view.state.relay, qr: !!document.querySelector('.qr') };`);
  check(about.qr || about.relay.includes('127.0.0.1'), 'the Toolbox shows no code to scan');
  await sleep(300);
  await a.shot('9-phone');
  const at = `http://127.0.0.1:${new URL(about.relay).port}`;
  const html = await (await fetch(at)).text();
  const script = html.match(/src="(\/assets\/[^"]+)"/)?.[1];
  check(script && (await fetch(at + script)).ok, `the app does not serve the phone page:\n${html.slice(0, 300)}`);
  say('phone access is on, the app serves the page');
  if (online) {
    const from = performance.now();
    await a.press('Go online');
    await a.see('Getting an internet address', 50_000);
    await a.shot('10-going-online');
    // Cloudflare decides how long this takes. The team goes on meanwhile, and so does this check, up to a limit.
    await a.see('It works from anywhere', patience);
    say(`the internet address worked after ${Math.round((performance.now() - from) / 1000)} s`);
    const pub = await a.js(`return (await window.crew.current()).view.state.relay`);
    check(pub.startsWith('wss:'), `the team is at ${pub}`);
    check((await (await fetch(pub.replace('wss', 'https'))).text()) === html, 'the public address does not serve the phone page');
    // The link next to the code is the same as the one in the code.
    const link = new URL(await a.js(`return await new Promise((done, no) => {
      navigator.clipboard.writeText = async (t) => done(t);
      [...document.querySelectorAll('dialog[open] button')].find((x) => x.innerText.includes('Copy the link'))?.click();
      setTimeout(() => no(new Error('the link was not copied')), 5000);
    });`));
    const site = readFileSync(join(root, 'src/core/phone.ts'), 'utf8').match(/WEBSITE: string = '([^']*)'/)[1];
    check(link.origin === (site || new URL(pub.replace('wss', 'https')).origin), `the code leads to ${link.origin}`);
    if (site) check(new URLSearchParams(link.hash.slice(1)).get('relay') === pub, 'the link to the website does not say where the team is');
    check((await (await fetch(link.origin)).text()).includes('<title>Forge Crew</title>'), `there is no phone page at ${link.origin}`);
    await sleep(300);
    await a.shot('11-phone-online');
    say(`the page is on the internet: ${pub}, and the code leads to ${link.origin}`);
  }
  await a.press('Close');
}

/** The small program that gives AI tools access to the team, started the way they start it. */
async function teamTools() {
  const dir = !packaged ? root : process.platform === 'darwin' ? resolve(dirname(packaged), '../Resources/app.asar.unpacked') : join(dirname(packaged), 'resources/app.asar.unpacked');
  const child = spawn(program, [join(dir, 'out/preload/tools.cjs'), 'mcp', '--repo', base], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += d));
  child.stdin.on('error', () => {});
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
  for (let i = 0; i < 100 && !out.includes('crew_') && child.exitCode === null; i++) await sleep(100);
  child.kill();
  check(out.includes('crew_'), `the team tools did not start:\n${out.slice(0, 1500)}`);
  say('the team tools for AI tools start');
}

/** People press Allow whenever they are asked. */
async function answer(who, done) {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (await done()) return;
    for (const app of who) await app.js(`document.querySelector('.asks .btn.main')?.click()`);
    await sleep(150);
  }
  throw new Error(`waited too long. ${who.map((x) => x.name)}`);
}

async function takeover(a, b) {
  a.lost = true;
  a.child.kill('SIGKILL');
  const from = performance.now();
  // Also when the team was online: the new internet address comes later and nobody waits for it.
  await b.see('1 of 2 online', 70_000);
  // Now Ben leads: the main mark moved to this copy.
  await b.press('Table');
  const until = Date.now() + 40_000;
  while (!(await b.js(`return (document.querySelector('.side')?.innerText ?? '').match(/Ben[^\\n]*\\n+Main laptop/) !== null`))) {
    if (Date.now() > until) throw new Error(`Ben did not take over:\n${await b.text()}`);
    await sleep(150);
  }
  say(`the other copy leads after ${((performance.now() - from) / 1000).toFixed(1)} s`);
  await b.shot('8-ben-leads');
}

let failed = false;
try {
  // Independent of each other, so both at once.
  const parts = await Promise.allSettled([practice(), twoLaptops(), teamTools()]);
  const bad = parts.filter((p) => p.status === 'rejected').map((p) => p.reason.message);
  if (bad.length) throw new Error(bad.join('\n\n'));
  for (const x of apps) check(x.errors.length === 0, `${x.name}: ${x.errors.join('\n')}`);
  say('all good');
} catch (e) {
  failed = true;
  console.error(`\nFailed: ${e.message}`);
  for (const x of apps) {
    if (x.shot && x.child.exitCode === null && !x.lost) await x.shot(`failed-${x.name}`).catch(() => {});
    const log = x.log.split('\n').filter((l) => !/DevTools listening|^\s*$/.test(l)).slice(-12).join('\n');
    if (log) console.error(`\n${x.name} printed:\n${log}`);
    if (x.errors?.length) console.error(`\n${x.name} window errors:\n${x.errors.join('\n')}`);
  }
} finally {
  for (const x of apps) if (x.child.exitCode === null) x.child.kill('SIGKILL');
  await sleep(300);
  if (process.argv.includes('--keep')) console.log(`Kept ${base}`);
  else rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
