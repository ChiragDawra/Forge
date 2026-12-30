// Runs the Worker on this computer and checks it with the same tests as the built-in relay.
import { execSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const freePort = () =>
  new Promise((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

// The Worker also serves the phone page.
if (!existsSync(join(here, '../out/web/index.html'))) execSync('npm run build:web', { cwd: join(here, '..'), stdio: 'inherit' });

const port = await freePort();
const state = await mkdtemp(join(tmpdir(), 'crew-worker-'));
const args = ['dev', '--local', '--ip', '127.0.0.1', '--port', port, '--inspector-port', await freePort(), '--persist-to', state, '--var', 'HEARTBEAT_MS:1000', '--var', 'MAX_FAILURES:3'];
const wrangler = spawn(process.execPath, [join(here, 'node_modules/wrangler/bin/wrangler.js'), ...args.map(String)], { cwd: here, env: { ...process.env, CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let said = '';
for (const s of [wrangler.stdout, wrangler.stderr]) s.on('data', (d) => (said += d));

let code = 1;
try {
  const end = Date.now() + 45_000;
  for (;;) {
    const ok = await fetch(`http://127.0.0.1:${port}`).then((r) => r.ok, () => false);
    if (ok) break;
    if (Date.now() > end || wrangler.exitCode !== null) throw new Error(`The Worker did not start.\n${said.slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  code = await new Promise((done) => {
    const t = spawn(process.execPath, [join(here, '../node_modules/vitest/vitest.mjs'), 'run', 'test/relay-worker.test.ts', 'test/meeting.test.ts'], { cwd: join(here, '..'), env: { ...process.env, CREW_WORKER_URL: `ws://127.0.0.1:${port}`, CREW_HEARTBEAT_MS: '1000' }, stdio: 'inherit' });
    t.on('close', (c) => done(c ?? 1));
  });
  if (code) console.error(said.slice(-3000));
} catch (e) {
  console.error(e.message);
} finally {
  const gone = new Promise((r) => (wrangler.exitCode === null ? wrangler.once('close', r) : r()));
  wrangler.kill();
  await gone;
  await rm(state, { recursive: true, force: true, maxRetries: 3 });
}
process.exit(code);
