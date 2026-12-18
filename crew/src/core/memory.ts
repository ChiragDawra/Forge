// Team memory, served on each laptop. The shared store is the git repo itself:
// CREW_CONTRACTS.md, .crew/plan.json and every task's .crew/notes/<task>.md handoff note,
// all synced by git. Each laptop's mini orchestrator serves that store to its own
// providers as a small MCP server with progressive disclosure (an idea borrowed from
// claude-mem): `search` returns short hits, `get` returns one full note on request.
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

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

/** Minimal MCP server over stdio (JSON-RPC 2.0, newline-delimited). */
export function serveMemoryMcp(repo: string): void {
  const out = (m: unknown) => process.stdout.write(JSON.stringify(m) + '\n');
  const tools = [
    { name: 'crew_search', description: "Search the team's contracts, plan and other tasks' handoff notes. Returns short hits with ids; call crew_get for the full text.", inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
    { name: 'crew_get', description: 'Get one memory item in full by id (for example "contracts" or "note:api").', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  ];
  const rl = createInterface({ input: process.stdin });
  rl.on('line', async (line) => {
    let m: { id?: number | string; method?: string; params?: any };
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.id === undefined) return; // notification
    const reply = (result: unknown) => out({ jsonrpc: '2.0', id: m.id, result });
    if (m.method === 'initialize') return reply({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'forge-crew-memory', version: '0.1.0' } });
    if (m.method === 'tools/list') return reply({ tools });
    if (m.method === 'ping') return reply({});
    if (m.method === 'tools/call') {
      const docs = await loadMemory(repo);
      const args = m.params?.arguments ?? {};
      let text: string;
      if (m.params?.name === 'crew_search') {
        const hits = searchMemory(docs, String(args.query ?? ''));
        text = hits.length ? hits.map((h) => `[${h.id}] ${h.snippet}`).join('\n') : 'No matches.';
      } else if (m.params?.name === 'crew_get') {
        text = docs.find((d) => d.id === args.id)?.text.slice(0, 20000) ?? `No item ${args.id}. Items: ${docs.map((d) => d.id).join(', ')}`;
      } else return out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Unknown tool' } });
      return reply({ content: [{ type: 'text', text }] });
    }
    out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
  });
}
