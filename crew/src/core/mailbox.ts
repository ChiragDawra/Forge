// How a worker's tools talk to the app on the same laptop: one folder per run, one small
// file per message, written under another name first and then renamed, so nobody ever reads
// half a message. Works the same for every CLI and every system.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newId, type Message, type MessageDraft } from './protocol.js';
import type { SkillInfo } from './skills.js';

/** What a worker's tools send out. */
export type BoxOut =
  | { kind: 'msg'; id: string; to: string; type: 'note' | 'ask' | 'answer'; text: string; replyTo?: string }
  | { kind: 'decide'; text: string }
  | { kind: 'request-task'; title: string; prompt: string; owns: string[] };

export class Box {
  private n = 0;
  constructor(readonly dir: string) {}

  create(): this {
    for (const d of ['in', 'out']) mkdirSync(join(this.dir, d), { recursive: true });
    return this;
  }

  private put(sub: 'in' | 'out', value: unknown): void {
    const name = `${Date.now().toString().padStart(15, '0')}-${String(this.n++).padStart(5, '0')}-${newId(3)}`;
    const tmp = join(this.dir, `${name}.tmp`);
    writeFileSync(tmp, JSON.stringify(value));
    renameSync(tmp, join(this.dir, sub, `${name}.json`));
  }

  private names(sub: 'in' | 'out'): string[] {
    try {
      return readdirSync(join(this.dir, sub)).filter((f) => f.endsWith('.json')).sort();
    } catch {
      return [];
    }
  }

  private take<T>(sub: 'in' | 'out', want: (v: T) => boolean = () => true): T[] {
    const got: T[] = [];
    for (const f of this.names(sub)) {
      const path = join(this.dir, sub, f);
      try {
        const v = JSON.parse(readFileSync(path, 'utf8')) as T;
        if (!want(v)) continue;
        rmSync(path);
        got.push(v);
      } catch {
        /* taken by someone else, or not ours */
      }
    }
    return got;
  }

  send = (m: BoxOut) => this.put('out', m);
  collect = () => this.take<BoxOut>('out');
  deliver = (m: Message) => this.put('in', m);
  read = () => this.take<Message>('in');
  answerTo = (id: string) => this.take<Message>('in', (m) => m.replyTo === id)[0];
  unread = () => this.names('in').length;

  setBrief(text: string): void {
    const tmp = join(this.dir, `brief-${newId(3)}.tmp`);
    writeFileSync(tmp, text);
    renameSync(tmp, join(this.dir, 'brief.md'));
  }
  brief(): string {
    try {
      return readFileSync(join(this.dir, 'brief.md'), 'utf8');
    } catch {
      return '';
    }
  }

  setSkills(list: SkillInfo[]): void {
    writeFileSync(join(this.dir, 'skills.json'), JSON.stringify(list));
  }
  skills(): SkillInfo[] {
    try {
      return JSON.parse(readFileSync(join(this.dir, 'skills.json'), 'utf8'));
    } catch {
      return [];
    }
  }

  destroy(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export type { MessageDraft };
