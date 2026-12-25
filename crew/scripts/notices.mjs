// Writes THIRD-PARTY-NOTICES.txt: the licences of everything that ships with the app, the phone page
// and the relay. Run it after changing dependencies.
//
//   npm run notices              write the file
//   npm run notices -- --check   fail if the file is out of date, or a package is missing in the list
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = join(root, 'THIRD-PARTY-NOTICES.txt');
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));

/** Built into the window and the phone page, so npm does not list them as dependencies of the app. */
const BUILT_IN = ['react', 'react-dom', 'uqr', '@noble/ciphers', '@noble/curves', '@noble/hashes', '@fontsource-variable/bricolage-grotesque', '@fontsource-variable/instrument-sans', '@fontsource-variable/martian-mono', 'electron'];
const own = Object.keys(json(join(root, 'package.json')).dependencies);

/** Every package the source imports has to be in one of the two lists. */
function* sources(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) yield* sources(join(dir, e.name));
    else if (/\.tsx?$/.test(e.name)) yield join(dir, e.name);
  }
}
const known = new Set([...BUILT_IN, ...own]);
for (const f of sources(join(root, 'src')))
  for (const m of readFileSync(f, 'utf8').matchAll(/^(?:import|export)\s(?:[^'";]*?from\s)?'([^'.][^']*)'/gm)) {
    if (m[1].startsWith('node:')) continue;
    const name = m[1].split('/').slice(0, m[1].startsWith('@') ? 2 : 1).join('/');
    if (!known.has(name)) throw new Error(`${name}, used in ${f}, is not in the list in scripts/notices.mjs.`);
  }

const found = new Map();
/** Electron's own dependencies only download it, so they do not ship. */
function add(name, from) {
  let dir = from;
  while (!existsSync(join(dir, 'node_modules', name, 'package.json'))) {
    if (dir === dirname(dir)) throw new Error(`${name} is not installed. Run npm ci.`);
    dir = dirname(dir);
  }
  const at = join(dir, 'node_modules', name);
  if (found.has(at)) return;
  const p = json(join(at, 'package.json'));
  const file = readdirSync(at).find((f) => /^licen[cs]e(\.|$)/i.test(f));
  if (!file) throw new Error(`${name} has no licence file.`);
  found.set(at, { name, version: p.version, license: p.license, url: String(p.homepage ?? p.repository?.url ?? p.repository ?? '').replace(/^git\+/, ''), text: readFileSync(join(at, file), 'utf8').replace(/\r/g, '').trim() });
  if (name !== 'electron') for (const d of Object.keys(p.dependencies ?? {})) add(d, at);
}
for (const n of [...own, ...BUILT_IN]) add(n, root);

const line = '-'.repeat(80);
const text = `Forge Crew contains the software and fonts listed here. Thank you to everybody who made them.
Forge Crew itself is under the MIT License, see LICENSE.

Electron contains Chromium, Node.js and FFmpeg. Their licences are in the file
LICENSES.chromium.html, which is installed with the desktop app.

AI tools such as Claude Code, Codex, Antigravity, Gemini and OpenCode are not part of Forge Crew.
It starts the ones you installed yourself, under the terms you accepted there.
${[...found.values()]
  .sort((a, b) => a.name.localeCompare(b.name, 'en'))
  .map((p) => `\n${line}\n${p.name} ${p.version} (${p.license})\n${p.url}\n\n${p.text}\n`)
  .join('')}`;

if (process.argv.includes('--check')) {
  if (!existsSync(FILE) || readFileSync(FILE, 'utf8').replace(/\r/g, '') !== text) {
    console.error('THIRD-PARTY-NOTICES.txt is out of date. Run: npm run notices');
    process.exit(1);
  }
} else writeFileSync(FILE, text);
console.log(`${found.size} packages: ${[...new Set([...found.values()].map((p) => p.license))].join(', ')}`);
