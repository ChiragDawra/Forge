// Who runs the team right now, and where. When the main laptop dies its relay usually dies
// with it, so the others need a meeting point that survives: one small encrypted note on a
// branch of the team's own git repository. Git's "push only if the branch is still at X"
// makes it a lock: of several laptops that try to take over, exactly one wins.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { git, gitInput, isRejected } from './git.js';
import { deriveKeys, normalizeTeamCode, open, seal } from './protocol.js';

export interface Beacon {
  /** Raised every time the main role moves. */
  epoch: number;
  /** Member id of the main laptop. */
  hub: string;
  /** Address the others use. */
  relay: string;
  /** More addresses of the same laptop. */
  also?: string[];
  /** An address that works from anywhere is on its way and will replace this one. */
  soon?: boolean;
  at: number;
  /** A member cannot reach the main laptop. If it is alive it removes this. */
  challenge?: { by: string; at: number };
}

export interface BeaconNow {
  beacon?: Beacon;
  /** Commit the branch is at; "" when there is none. */
  sha: string;
}

export const beaconBranch = (team: string) => `crew/beacon-${createHash('sha256').update(normalizeTeamCode(team)).digest('hex').slice(0, 10)}`;

export class BeaconStore {
  private dir: string;
  private ref: string;
  private key: Buffer;
  private last?: BeaconNow;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(workdir: string, private remote: string, team: string, passcode: string) {
    this.dir = join(workdir, 'beacon.git');
    this.ref = `refs/heads/${beaconBranch(team)}`;
    this.key = deriveKeys(team, passcode).enc;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  private async ready(): Promise<void> {
    if (existsSync(join(this.dir, 'HEAD'))) return;
    await mkdir(this.dir, { recursive: true });
    await git(this.dir, ['init', '--bare', '-q', '.']);
  }

  /** Throws when the git server cannot be reached: "no answer" is not "nobody is there". */
  read(): Promise<BeaconNow> {
    return this.serial(async () => {
      await this.ready();
      const sha = (await git(this.dir, ['ls-remote', '--', this.remote, this.ref])).trim().split(/\s/)[0] ?? '';
      if (!sha) return (this.last = { sha: '' });
      if (this.last?.sha === sha) return this.last;
      await git(this.dir, ['fetch', '-q', '--depth', '1', '--', this.remote, `+${this.ref}:refs/crew/seen`]);
      const head = (await git(this.dir, ['rev-parse', 'refs/crew/seen'])).trim();
      let beacon: Beacon | undefined;
      try {
        beacon = open<Beacon>(this.key, (await git(this.dir, ['show', `${head}:beacon`])).trim());
      } catch {
        /* unreadable: treated as missing */
      }
      return (this.last = { beacon, sha: head });
    });
  }

  /** Replace the beacon only if the branch is still at `old`. False when someone else was faster. */
  write(beacon: Beacon, old: string): Promise<boolean> {
    return this.serial(async () => {
      await this.ready();
      const blob = (await gitInput(this.dir, ['hash-object', '-w', '--stdin'], seal(this.key, beacon) + '\n')).trim();
      const tree = (await gitInput(this.dir, ['mktree'], `100644 blob ${blob}\tbeacon\n`)).trim();
      const sha = (await git(this.dir, ['-c', 'user.name=Forge Crew', '-c', 'user.email=crew@forge.local', 'commit-tree', tree, '-m', 'crew: where the team meets [skip ci]'])).trim();
      try {
        await git(this.dir, ['push', '-q', `--force-with-lease=${this.ref}:${old}`, '--', this.remote, `${sha}:${this.ref}`]);
      } catch (e) {
        if (isRejected(e)) return false;
        throw e;
      }
      this.last = { beacon, sha };
      return true;
    });
  }
}
