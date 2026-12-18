// Thin git helpers. Every call passes arguments as an array (no shell).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const exec = promisify(execFile);

export class GitError extends Error {
  constructor(message: string, readonly stderr: string) {
    super(message);
  }
}

export async function git(cwd: string, args: string[], allowFail = false): Promise<string> {
  try {
    const { stdout } = await exec('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    return stdout;
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string; message: string };
    if (allowFail) return err.stdout ?? '';
    throw new GitError(`git ${args.join(' ')} failed: ${(err.stderr || err.message).trim()}`, err.stderr ?? '');
  }
}

const IDENTITY = ['-c', 'user.name=Forge Crew', '-c', 'user.email=crew@forge.local'];

/** Commit with the repo's configured identity, falling back to a neutral one if none is set. */
export async function commit(cwd: string, message: string): Promise<void> {
  const name = (await git(cwd, ['config', 'user.name'], true)).trim();
  await git(cwd, [...(name ? [] : IDENTITY), 'commit', '-m', message, '--no-verify']);
}

export async function merge(cwd: string, ref: string, message: string): Promise<boolean> {
  const name = (await git(cwd, ['config', 'user.name'], true)).trim();
  try {
    await git(cwd, [...(name ? [] : IDENTITY), 'merge', '--no-ff', '-m', message, ref]);
    return true;
  } catch {
    await git(cwd, ['merge', '--abort'], true);
    return false;
  }
}

/** Clone once into dir, or fetch if it is already there. */
export async function ensureClone(remote: string, dir: string): Promise<void> {
  if (existsSync(join(dir, '.git'))) {
    await git(dir, ['fetch', '--prune', 'origin']);
    return;
  }
  await mkdir(dirname(dir), { recursive: true });
  await git(dirname(dir), ['clone', remote, dir]);
}

export async function remoteBranchExists(cwd: string, branch: string): Promise<boolean> {
  const out = await git(cwd, ['ls-remote', '--heads', 'origin', branch]);
  return out.trim().length > 0;
}

export async function defaultBranch(cwd: string): Promise<string> {
  const out = await git(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], true);
  if (out.trim()) return out.trim().replace(/^origin\//, '');
  for (const b of ['main', 'master']) if (await remoteBranchExists(cwd, b)) return b;
  return 'main';
}

/** Files changed in a work tree: tracked edits plus untracked files. */
export async function changedFiles(cwd: string): Promise<string[]> {
  const out = await git(cwd, ['status', '--porcelain', '-z', '--untracked-files=all']);
  const files: string[] = [];
  const parts = out.split('\0').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    const status = entry.slice(0, 2);
    files.push(entry.slice(3));
    if (status.startsWith('R') || status.startsWith('C')) i++; // skip the rename source
  }
  return files;
}

/** Undo changes to the given files: restore tracked ones, delete untracked ones. */
export async function revertFiles(cwd: string, files: string[]): Promise<void> {
  for (const f of files) {
    const tracked = (await git(cwd, ['ls-files', '--error-unmatch', '--', f], true)).trim();
    if (tracked) await git(cwd, ['checkout', 'HEAD', '--', f], true);
    else await rm(join(cwd, f), { force: true, recursive: true });
  }
}

/** A compact map of the repo for the orchestrator: paths only, capped. */
export async function repoMap(cwd: string, limit = 400): Promise<string> {
  const files = (await git(cwd, ['ls-files'])).split('\n').filter(Boolean);
  const shown = files.slice(0, limit);
  const more = files.length > limit ? `\n… and ${files.length - limit} more files` : '';
  return shown.join('\n') + more;
}
