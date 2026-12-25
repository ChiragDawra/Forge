// The crew tools: a small MCP server that each worker's CLI starts for itself. MCP is the one
// tool format all these CLIs share, so this is how workers of different providers on different
// laptops read the same context and talk to each other.
//
// Shared store: the git repository (contracts, plan, notes of finished tasks), read with
// progressive disclosure: `search` returns short hits, `get` returns one full note.
// Live traffic: the mailbox folder of this run, which the app forwards to the team.
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Box } from './mailbox.js';
import { newId } from './protocol.js';

export interface MemoryDoc {
  id: string;
  text: string;
}

export async function loadMemory(repo: string): Promise<MemoryDoc[]> {
  const docs: MemoryDoc[] = [];
  const add = async (id: string, path: string) => {
    if (existsSync(path)) docs.push({ id, text: await readFile(path, 'utf8') });
  };
  await add('contracts', join(repo, 'CREW_CONTRACTS.md'));
  await add('plan', join(repo, '.crew', 'plan.json'));
  const notes = join(repo, '.crew', 'notes');
  if (existsSync(notes)) for (const f of (await readdir(notes)).filter((f) => f.endsWith('.md')).sort()) await add(`note:${f.slice(0, -3)}`, join(notes, f));
  return docs;
}

const words = (s: string) => s.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? [];

export function searchMemory(docs: MemoryDoc[], query: string, limit = 5): { id: string; score: number; snippet: string }[] {
  const q = [...new Set(words(query))];
  if (!q.length) return [];
  return docs
    .map((d) => {
      const lower = d.text.toLowerCase();
      const score = q.reduce((s, w) => s + (lower.split(w).length - 1), 0);
      const at = Math.max(0, lower.indexOf(q.find((w) => lower.includes(w)) ?? ''));
      return { id: d.id, score, snippet: d.text.slice(Math.max(0, at - 80), at + 160).replace(/\s+/g, ' ').trim() };
    })
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

const S = (description: string) => ({ type: 'string', description });
const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required = Object.keys(properties)) => ({ name, description, inputSchema: { type: 'object', properties, required } });

const TO = S('A worker, a laptop or a person by name, "captain", "human", or "all".');

const MEMORY_TOOLS = [
  tool('crew_search', "Search the team's contracts, plan and finished tasks' notes. Returns short hits with ids; call crew_get for the full text.", { query: S('Words to look for.') }),
  tool('crew_get', 'Get one item in full by id, for example "contracts" or "note:api".', { id: S('Item id.') }),
];

const TEAM_TOOLS = [
  tool('crew_context', "The team's newest brief: goal, contracts, decisions, finished work, who does what."),
  tool('crew_send', 'Tell someone on the team something they need to know. Does not wait.', { to: TO, text: S('The message, short and concrete.'), reply_to: S('Id of the message you answer, if any.') }, ['to', 'text']),
  tool('crew_ask', 'Ask someone and wait up to two minutes for the answer. Only when you cannot go on without it.', { to: TO, question: S('One concrete question.') }),
  tool('crew_inbox', 'Read messages that arrived for you.'),
  tool('crew_decide', 'Record a decision that other tasks must know about. It goes into the brief of the whole team.', { decision: S('One or two sentences.') }),
  tool('crew_add_task', 'Request work outside your files. The hub adds it for another worker.', { title: S('A few words.'), prompt: S('Self-contained instructions.'), owns: { type: 'array', items: { type: 'string' }, description: 'Paths it may change.' } }),
  tool('crew_skill', 'Open one of the skills listed in your task.', { name: S('Skill name.') }),
];

const ASK_WAIT = Number(process.env.CREW_ASK_WAIT_MS ?? 120_000);

/** Runs one tool. Separate from the transport so it can be tested directly. */
export async function callCrewTool(name: string, a: Record<string, any>, repo: string, box?: Box): Promise<string | null> {
  const unread = () => {
    const n = box?.unread() ?? 0;
    return n ? `\n\n(${n} unread message${n > 1 ? 's' : ''}: call crew_inbox)` : '';
  };
  if (name === 'crew_search') {
    const hits = searchMemory(await loadMemory(repo), String(a.query ?? ''));
    return (hits.length ? hits.map((h) => `[${h.id}] ${h.snippet}`).join('\n') : 'No matches.') + unread();
  }
  if (name === 'crew_get') {
    const docs = await loadMemory(repo);
    return (docs.find((d) => d.id === a.id)?.text.slice(0, 20_000) ?? `No item ${a.id}. Items: ${docs.map((d) => d.id).join(', ')}`) + unread();
  }
  if (!box) return null;
  const text = (v: unknown) => String(v ?? '').trim().slice(0, 4000);
  switch (name) {
    case 'crew_context':
      return (box.brief() || 'The brief is empty.') + unread();
    case 'crew_send': {
      if (!text(a.text) || !text(a.to)) return 'Give "to" and "text".';
      box.send({ kind: 'msg', id: newId(), to: text(a.to), type: a.reply_to ? 'answer' : 'note', text: text(a.text), replyTo: a.reply_to ? String(a.reply_to) : undefined });
      return `Sent to ${text(a.to)}.${unread()}`;
    }
    case 'crew_ask': {
      if (!text(a.question) || !text(a.to)) return 'Give "to" and "question".';
      const id = newId();
      box.send({ kind: 'msg', id, to: text(a.to), type: 'ask', text: text(a.question) });
      const end = Date.now() + ASK_WAIT;
      while (Date.now() < end) {
        const m = box.answerTo(id);
        if (m) return `${m.from.name} answers: ${m.text}${unread()}`;
        await new Promise((r) => setTimeout(r, 250));
      }
      return 'No answer yet. Go on with the most sensible choice, write it in your handoff note, and check crew_inbox before you finish.';
    }
    case 'crew_inbox': {
      const ms = box.read();
      return ms.length ? ms.map((m) => `From ${m.from.name} (id ${m.id}${m.kind === 'ask' ? ', waits for your answer: use crew_send with reply_to' : ''}): ${m.text}`).join('\n\n') : 'No new messages.';
    }
    case 'crew_decide':
      if (!text(a.decision)) return 'Give "decision".';
      box.send({ kind: 'decide', text: text(a.decision).slice(0, 600) });
      return `Recorded for the whole team.${unread()}`;
    case 'crew_add_task': {
      const owns = Array.isArray(a.owns) ? a.owns.map(String).slice(0, 20) : [];
      if (!text(a.title) || !text(a.prompt) || !owns.length) return 'Give "title", "prompt" and "owns".';
      box.send({ kind: 'request-task', title: text(a.title).slice(0, 100), prompt: text(a.prompt), owns });
      return `Requested.${unread()}`;
    }
    case 'crew_skill': {
      const s = box.skills().find((x) => x.name === a.name);
      if (!s) return `No skill "${a.name}". Skills: ${box.skills().map((x) => x.name).join(', ') || 'none'}`;
      return (await readFile(s.path, 'utf8')).slice(0, 40_000);
    }
  }
  return null;
}

/** Minimal MCP server over stdio (JSON-RPC 2.0, one message per line). */
export function serveCrewMcp(repo: string, boxDir?: string): void {
  const box = boxDir ? new Box(boxDir) : undefined;
  const tools = box ? [...TEAM_TOOLS, ...MEMORY_TOOLS] : MEMORY_TOOLS;
  const out = (m: unknown) => process.stdout.write(JSON.stringify(m) + '\n');
  const rl = createInterface({ input: process.stdin });
  rl.on('close', () => process.exit(0));
  rl.on('line', async (line) => {
    let m: { id?: number | string; method?: string; params?: any };
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.id === undefined) return; // notification
    const reply = (result: unknown) => out({ jsonrpc: '2.0', id: m.id, result });
    if (m.method === 'initialize') return reply({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'forge-crew', version: '0.2.0' } });
    if (m.method === 'tools/list') return reply({ tools });
    if (m.method === 'ping') return reply({});
    if (m.method === 'tools/call') {
      try {
        const text = tools.some((t) => t.name === m.params?.name) ? await callCrewTool(m.params.name, m.params.arguments ?? {}, repo, box) : null;
        if (text === null) return out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Unknown tool' } });
        return reply({ content: [{ type: 'text', text }] });
      } catch (e) {
        return reply({ content: [{ type: 'text', text: `That did not work: ${(e as Error).message}` }], isError: true });
      }
    }
    out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
  });
}
