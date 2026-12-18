import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

/** A bare "GitHub" remote with one commit on main. */
export function makeRemote(): { root: string; remote: string } {
  const root = mkdtempSync(join(tmpdir(), 'crew-'));
  const remote = join(root, 'remote.git');
  sh(root, 'init', '--bare', '-b', 'main', remote);
  const seed = join(root, 'seed');
  sh(root, 'clone', remote, seed);
  writeFileSync(join(seed, 'README.md'), '# demo\n');
  sh(seed, 'add', '.');
  sh(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'init');
  sh(seed, 'push', 'origin', 'HEAD:main');
  return { root, remote };
}

export const waitFor = async (cond: () => boolean, ms = 20000) => {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
};
