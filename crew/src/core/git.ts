// Thin git helpers. Every call passes arguments as an array, never through a shell.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const exec = promisify(execFile);

export class GitError extends Error {
  constructor(message: string, readonly stderr: string) {
    super(message);
  }
}

/**
 * Deletes a folder that git or an AI tool may still be writing to for a moment: git tidies up in the
 * background, and Windows keeps files of a program that just ended. It tries again for about five seconds.
 */
export const removeDir = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

const baseEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' });

export async function git(cwd: string, args: string[], allowFail = false, env: Record<string, string> = {}): Promise<string> {
  try {
    const { stdout } = await exec('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...baseEnv(), ...env }, windowsHide: true, timeout: 10 * 60_000 });
    return stdout;
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string; message: string };
    if (allowFail) return err.stdout ?? '';
    throw new GitError(`git ${args[0]} failed: ${(err.stderr || err.message).trim()}`, err.stderr ?? '');
  }
}

/** For calls that read from standard input. */
export function gitInput(cwd: string, args: string[], input: string, env: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const c = spawn('git', args, { cwd, env: { ...baseEnv(), ...env }, windowsHide: true });
    let out = '';
    let err = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (err += d));
    c.on('error', reject);
    c.on('close', (code) => (code === 0 ? resolve(out) : reject(new GitError(`git ${args[0]} failed: ${err.trim()}`, err))));
    c.stdin.on('error', () => {});
    c.stdin.end(input);
  });
}

/** The network or the server is at fault, so trying again later can help. */
export const isNetworkError = (e: unknown) => /could not resolve|unable to access|timed out|connection|network|early eof|hung up|could not read from remote|operation not permitted on socket|temporarily/i.test(String((e as Error)?.message ?? e));

/** Someone else pushed first. */
export const isRejected = (e: unknown) => /\[rejected\]|non-fast-forward|fetch first|stale info|failed to push some refs|cannot lock ref/i.test(String((e as GitError)?.stderr || (e as Error)?.message || e));

const IDENTITY = ['-c', 'user.name=Forge Crew', '-c', 'user.email=crew@forge.local'];

/** The repo's configured identity, or a neutral one if none is set. */
export async function identity(cwd: string): Promise<string[]> {
  return (await git(cwd, ['config', 'user.name'], true)).trim() && (await git(cwd, ['config', 'user.email'], true)).trim() ? [] : IDENTITY;
}

export async function commit(cwd: string, message: string, extra: string[] = []): Promise<void> {
  await git(cwd, [...(await identity(cwd)), 'commit', '-m', message, '--no-verify', ...extra]);
}

/**
 * Merge a ref and commit, adding `files` (path to content) to the same commit.
 * Returns false on a conflict and leaves the tree clean.
 */
export async function merge(cwd: string, ref: string, message: string, files: Record<string, string> = {}): Promise<boolean> {
  const id = await identity(cwd);
  try {
    await git(cwd, [...id, 'merge', '--no-ff', '--no-commit', ref]);
  } catch {
    await git(cwd, ['merge', '--abort'], true);
    await git(cwd, ['reset', '--hard', 'HEAD'], true);
    return false;
  }
  await addFiles(cwd, files);
  const merging = existsSync(join(cwd, '.git', 'MERGE_HEAD'));
  if (merging || (await git(cwd, ['diff', '--cached', '--name-only'])).trim()) await commit(cwd, message);
  return true;
}

export async function addFiles(cwd: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), content);
    // -f: a project may ignore dot folders, but the team's notes must travel.
    await git(cwd, ['add', '-f', '--', path]);
  }
}

/** Clone once into dir, or fetch if it is already there. */
export async function ensureClone(remote: string, dir: string): Promise<void> {
  if (existsSync(join(dir, '.git'))) {
    await git(dir, ['remote', 'set-url', 'origin', remote]);
    await git(dir, ['fetch', '--prune', 'origin']);
    return;
  }
  await mkdir(dirname(dir), { recursive: true });
  // Same bytes on every system, and long paths on Windows.
  await git(dirname(dir), ['clone', '-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', '--', remote, dir]);
}

export async function remoteBranchExists(cwd: string, branch: string): Promise<boolean> {
  return (await git(cwd, ['ls-remote', 'origin', `refs/heads/${branch}`])).trim().length > 0;
}

export async function defaultBranch(cwd: string): Promise<string> {
  const out = await git(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], true);
  if (out.trim()) return out.trim().replace(/^origin\//, '');
  const heads = ownBranches(await git(cwd, ['ls-remote', '--heads', 'origin'], true));
  return ['main', 'master'].find((b) => heads.includes(b)) ?? heads[0] ?? 'main';
}

/** Branches in `ls-remote` output that people made, without the ones of this app. */
const ownBranches = (out: string) => [...out.matchAll(/refs\/heads\/(\S+)/g)].map((m) => m[1]).filter((b) => !b.startsWith('crew/'));

/** Files changed in a work tree: tracked edits plus untracked files. */
export async function changedFiles(cwd: string): Promise<string[]> {
  const out = await git(cwd, ['status', '--porcelain', '-z', '--untracked-files=all']);
  const files: string[] = [];
  const parts = out.split('\0').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    const status = entry.slice(0, 2);
    files.push(entry.slice(3));
    // A rename is a new file and a missing old one: both need the ownership check.
    if (status.includes('R') || status.includes('C')) files.push(parts[++i]);
  }
  return [...new Set(files)];
}

/** Undo changes to the given files: restore tracked ones, delete untracked ones. */
export async function revertFiles(cwd: string, files: string[]): Promise<void> {
  for (const f of files) {
    const known = (await git(cwd, ['ls-tree', '--name-only', 'HEAD', '--', f], true)).trim();
    if (known) await git(cwd, ['checkout', 'HEAD', '--', f], true);
    else {
      await git(cwd, ['rm', '--cached', '-q', '--ignore-unmatch', '--', f], true);
      await rm(join(cwd, f), { force: true, recursive: true });
    }
  }
}

/**
 * Save unfinished work to a remote branch without touching the work tree's own index
 * or branch, so it can run while an agent is editing. Returns the tree it saved, or null
 * when nothing changed since `lastTree`.
 */
export async function saveProgress(wt: string, branch: string, files: string[], indexFile: string, message: string, lastTree?: string): Promise<string | null> {
  if (!files.length) return null;
  await mkdir(dirname(indexFile), { recursive: true });
  const env = { GIT_INDEX_FILE: indexFile };
  try {
    await git(wt, ['read-tree', 'HEAD'], false, env);
    await gitInput(wt, ['add', '-A', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], files.map((f) => `:(literal)${f}`).join('\0'), env);
    const tree = (await git(wt, ['write-tree'], false, env)).trim();
    if (tree === lastTree) return null;
    const sha = (await git(wt, [...(await identity(wt)), 'commit-tree', tree, '-p', 'HEAD', '-m', message])).trim();
    // The branch belongs to one hand-out of one task, so replacing it is safe.
    await git(wt, ['push', '--force', 'origin', `${sha}:refs/heads/${branch}`]);
    return tree;
  } finally {
    await rm(indexFile, { force: true });
  }
}

/** A compact map of the repo for the Captain: paths only, capped. */
export async function repoMap(cwd: string, limit = 400): Promise<string> {
  const files = (await git(cwd, ['ls-files'])).split('\n').filter((f) => f && !f.startsWith('.crew/'));
  const shown = files.slice(0, limit);
  const more = files.length > limit ? `\n… and ${files.length - limit} more files` : '';
  return shown.join('\n') + more;
}

/** Can this laptop read the repository, and push to it? */
export async function checkRemote(remote: string): Promise<{ ok: boolean; empty: boolean; error?: string }> {
  const cwd = process.cwd();
  try {
    const out = await git(cwd, ['ls-remote', '--heads', '--', remote]);
    return { ok: true, empty: !out.trim() };
  } catch (e) {
    const s = String((e as GitError).stderr || e);
    if (/not found|does not exist|repository .* not/i.test(s)) return { ok: false, empty: false, error: 'Git cannot find that repository, or this laptop has no access to it.' };
    if (/permission denied|authentication|could not read username|403/i.test(s)) return { ok: false, empty: false, error: 'Git could not sign in to that repository. Sign in once in a terminal, for example with "gh auth login", then try again.' };
    return { ok: false, empty: false, error: `Git could not reach that repository: ${s.trim().split('\n').pop()?.slice(0, 200)}` };
  }
}

/** A commit with only a README, without parents. Returns its id. */
async function startCommit(dir: string, title: string): Promise<string> {
  const blob = (await gitInput(dir, ['hash-object', '-w', '--stdin'], `# ${title}\n`)).trim();
  const tree = (await gitInput(dir, ['mktree'], `100644 blob ${blob}\tREADME.md\n`)).trim();
  return (await git(dir, [...IDENTITY, 'commit-tree', tree, '-m', 'Start'])).trim();
}

/** A repository on this laptop only, for solo and practice teams. */
export async function createLocalRemote(dir: string): Promise<string> {
  if (existsSync(join(dir, 'HEAD'))) return dir;
  await mkdir(dir, { recursive: true });
  await git(dir, ['init', '--bare', '-b', 'main', '.']);
  await git(dir, ['update-ref', 'refs/heads/main', await startCommit(dir, 'New project')]);
  return dir;
}

/**
 * Give a brand-new repository a main branch before anything else goes in. A clone without one has
 * nothing checked out, and GitHub makes the first branch it gets the default one.
 */
export async function startRemote(remote: string, title: string): Promise<void> {
  if (ownBranches(await git(process.cwd(), ['ls-remote', '--heads', '--', remote])).length) return;
  const dir = await mkdtemp(join(tmpdir(), 'crew-start-'));
  try {
    await git(dir, ['init', '--bare', '-q', '.']);
    await git(dir, ['push', remote, `${await startCommit(dir, title)}:refs/heads/main`]);
  } catch (e) {
    // Somebody else may have been faster.
    if (!ownBranches(await git(process.cwd(), ['ls-remote', '--heads', '--', remote])).length) throw e;
  } finally {
    await removeDir(dir);
  }
}
