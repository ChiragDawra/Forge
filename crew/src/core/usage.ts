// Tokens used today per provider on this laptop, as the CLIs report them, and the
// person's own daily caps. Counts stay on the laptop; only the totals are shown to the team.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { crewHome, writeJson } from './connectors.js';
import type { RunUsage } from './drivers/types.js';
import type { ProviderId, TokenCount } from './protocol.js';

export type Counts = Partial<Record<ProviderId, TokenCount>>;

const day = (at = Date.now()) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const nextMidnight = (at = Date.now()) => {
  const d = new Date(at);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
};

export class UsageBook {
  private date = day();
  private counts: Counts = {};
  private saving: Promise<void> = Promise.resolve();

  constructor(private path = join(crewHome(), 'usage.json')) {
    if (existsSync(path))
      try {
        const j = JSON.parse(readFileSync(path, 'utf8'));
        if (j.date === this.date) this.counts = j.providers ?? {};
      } catch {
        /* start again */
      }
  }

  private roll(): void {
    if (this.date !== day()) {
      this.date = day();
      this.counts = {};
    }
  }

  add(p: ProviderId, u?: RunUsage): number {
    this.roll();
    const c = (this.counts[p] ??= { input: 0, output: 0, runs: 0 });
    c.input += u?.input ?? 0;
    c.output += u?.output ?? 0;
    c.runs++;
    const snapshot = { date: this.date, providers: structuredClone(this.counts) };
    this.saving = this.saving.then(() => writeJson(this.path, snapshot)).catch(() => {});
    return (u?.input ?? 0) + (u?.output ?? 0);
  }

  today(): Counts {
    this.roll();
    return structuredClone(this.counts);
  }

  overCap(p: ProviderId, caps: Partial<Record<ProviderId, number>> = {}): boolean {
    this.roll();
    const cap = caps[p];
    const c = this.counts[p];
    return !!cap && !!c && c.input + c.output >= cap;
  }

  flush = () => this.saving;
}
