// The shared context. Models cannot share one context window, so the team shares the text
// that goes into it: one ledger, written only by the hub, rendered into one brief that opens
// every prompt on every laptop and provider.
import type { MemberInfo, Task } from './protocol.js';

export interface LedgerEntry {
  at: number;
  kind: 'decision' | 'done' | 'failed' | 'question' | 'answer';
  by: string;
  text: string;
  taskId?: string;
}

export interface Ledger {
  /** Raised whenever the rendered brief changes. */
  version: number;
  goal: string;
  contracts: string;
  entries: LedgerEntry[];
}

export const BRIEF_MAX = 6000;
const MAX_ENTRIES = 200;

export const newLedger = (goal = '', contracts = '', version = 0): Ledger => ({ version, goal, contracts, entries: [] });

export function addEntry(l: Ledger, e: Omit<LedgerEntry, 'at'>): void {
  l.entries.push({ at: Date.now(), ...e, text: e.text.trim().slice(0, 1200) });
  if (l.entries.length > MAX_ENTRIES) l.entries.splice(0, l.entries.length - MAX_ENTRIES);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1)).trimEnd()}…` : s);

/** Newest first until the room is used up, then shown oldest first. */
function fit(items: string[], room: number): { lines: string[]; dropped: number } {
  const lines: string[] = [];
  let used = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const next = items[i].length + 1;
    if (used + next > room) return { lines: lines.reverse(), dropped: i + 1 };
    used += next;
    lines.push(items[i]);
  }
  return { lines: lines.reverse(), dropped: 0 };
}

/** One text for the whole team. Same ledger and tasks in, same text out. */
export function renderBrief(l: Ledger, tasks: Task[], members: Pick<MemberInfo, 'id' | 'name'>[], max = BRIEF_MAX): string {
  if (!l.goal && !l.contracts && !l.entries.length) return '';
  const who = (id?: string) => members.find((m) => m.id === id)?.name ?? 'nobody yet';
  const out: string[] = ['# Team brief', '', `Goal: ${clip(l.goal || 'not set', 600)}`];

  const contractRoom = Math.floor(max * 0.45);
  if (l.contracts) {
    out.push('', '## Contracts (fixed; follow them exactly)', '', clip(l.contracts.trim(), contractRoom));
    if (l.contracts.trim().length > contractRoom) out.push('(Cut short. Full text: CREW_CONTRACTS.md)');
  }

  const section = (title: string, items: string[], share: number, more: string) => {
    if (!items.length) return;
    const { lines, dropped } = fit(items, Math.floor(max * share));
    out.push('', `## ${title}`, ...lines);
    if (dropped) out.push(`(${dropped} older ${more})`);
  };

  const ofKind = (...k: LedgerEntry['kind'][]) => l.entries.filter((e) => k.includes(e.kind));
  section('Decisions', ofKind('decision', 'answer').map((e) => `- ${clip(e.text.replace(/\s+/g, ' '), 400)} (${e.by})`), 0.14, 'left out');
  section('Finished work', ofKind('done').map((e) => `- ${e.taskId} by ${e.by}: ${clip(e.text.replace(/\s+/g, ' '), 420)}`), 0.24, 'in .crew/notes/');

  const active = tasks.filter((t) => !['merged', 'cancelled', 'split'].includes(t.state));
  const label = (t: Task) => (t.state === 'running' || t.state === 'offered' ? `${who(t.assignee)} is on it` : t.state === 'failed' ? 'failed' : t.state === 'done' ? 'merging' : 'not started');
  section('Other tasks', active.map((t) => `- ${t.id}: ${clip(t.title, 80)} [${clip(t.owns.join(', '), 90)}] ${label(t)}`), 0.12, 'more');
  return clip(out.join('\n'), max);
}
