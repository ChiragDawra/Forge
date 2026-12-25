// The crew tools: shared memory, mailbox, skills, and the server a CLI starts.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Box } from '../src/core/mailbox.js';
import { callCrewTool, loadMemory, searchMemory } from '../src/core/mcp.js';
import type { Message } from '../src/core/protocol.js';
import { localSkills, removeSkill, saveSkill, skillDescription } from '../src/core/skills.js';
import { tmp } from './helpers.js';

function repo(): string {
  const dir = tmp('mem-');
  mkdirSync(join(dir, '.crew', 'notes'), { recursive: true });
  writeFileSync(join(dir, 'CREW_CONTRACTS.md'), '# Contracts\nThe API exports add(a, b).\n');
  writeFileSync(join(dir, '.crew', 'notes', 'api.md'), 'Built add() in src/api.js. Route POST /sum takes {a,b}.\n');
  return dir;
}
const message = (m: Partial<Message>): Message => ({ id: 'm1', at: 1, from: { role: 'worker', name: 'Lin' }, to: 'Ada', kind: 'note', text: 'hello', thread: 'm1', hops: 0, ...m });

describe('team memory', () => {
  it('finds a note by its words and returns it in full', async () => {
    const dir = repo();
    expect(searchMemory(await loadMemory(dir), 'sum route')[0].id).toBe('note:api');
    expect(await callCrewTool('crew_get', { id: 'note:api' }, dir)).toMatch(/POST \/sum/);
    expect(await callCrewTool('crew_get', { id: 'nope' }, dir)).toMatch(/Items: contracts, note:api/);
    expect(await callCrewTool('crew_send', { to: 'x', text: 'y' }, dir)).toBeNull(); // no mailbox, no team tools
  });
});

describe('mailbox tools', () => {
  it('sends, asks and waits for the answer, reads the inbox, and mentions unread messages', async () => {
    const box = new Box(tmp('box-')).create();
    const call = (name: string, a: object = {}) => callCrewTool(name, a as any, '/nowhere', box);
    box.setBrief('# Team brief');
    expect(await call('crew_context')).toBe('# Team brief');
    expect(await call('crew_send', { to: 'Lin', text: 'port is 4000' })).toBe('Sent to Lin.');
    expect(box.collect()).toMatchObject([{ kind: 'msg', to: 'Lin', type: 'note', text: 'port is 4000' }]);

    const asking = call('crew_ask', { to: 'captain', question: 'Which port?' });
    await new Promise((r) => setTimeout(r, 50));
    const [q] = box.collect() as any[];
    expect(q).toMatchObject({ type: 'ask', to: 'captain' });
    box.deliver(message({ text: 'unrelated' }));
    box.deliver(message({ id: 'm2', kind: 'answer', replyTo: q.id, text: '4000', from: { role: 'captain', name: 'Captain' } }));
    expect(await asking).toBe('Captain answers: 4000\n\n(1 unread message: call crew_inbox)');
    expect(await call('crew_inbox')).toBe('From Lin (id m1): unrelated');
    expect(await call('crew_inbox')).toBe('No new messages.');

    await call('crew_decide', { decision: 'Use SQLite' });
    await call('crew_add_task', { title: 'Logo', prompt: 'Draw it', owns: ['logo.svg'] });
    expect(box.collect()).toEqual([{ kind: 'decide', text: 'Use SQLite' }, { kind: 'request-task', title: 'Logo', prompt: 'Draw it', owns: ['logo.svg'] }]);
    expect(await call('crew_add_task', { title: 'Logo' })).toMatch(/^Give/);
  });
});

describe('skills', () => {
  afterEach(() => void delete process.env.FORGE_CREW_HOME);

  it('reads descriptions in every usual shape', () => {
    expect(skillDescription('---\nname: a\ndescription: "Draw pixels"\n---\nx')).toBe('Draw pixels');
    expect(skillDescription('---\ndescription: >\n  Two\n  lines\nname: a\n---\nx')).toBe('Two lines');
    expect(skillDescription('# Title\n\nFirst line.')).toBe('First line.');
  });

  it('adds one in the app, opens it from a worker, and refuses odd names', async () => {
    process.env.FORGE_CREW_HOME = tmp('home-');
    await saveSkill('pixel-art', '---\ndescription: Pixel art\n---\nUse 16 colours.');
    const s = (await localSkills()).find((x) => x.name === 'pixel-art')!;
    expect(s).toMatchObject({ source: 'app', description: 'Pixel art' });
    const box = new Box(tmp('box-')).create();
    box.setSkills([s]);
    expect(await callCrewTool('crew_skill', { name: 'pixel-art' }, '/x', box)).toContain('16 colours');
    expect(await callCrewTool('crew_skill', { name: '../../etc/passwd' }, '/x', box)).toMatch(/No skill/);
    await expect(saveSkill('../evil', 'x')).rejects.toThrow(/lowercase/);
    await removeSkill('pixel-art');
    expect((await localSkills()).some((x) => x.name === 'pixel-art')).toBe(false);
  });
});

describe('the server a CLI starts', () => {
  it('speaks MCP over standard input and output', async () => {
    const dir = repo();
    const box = new Box(tmp('box-')).create();
    // `npm test` builds dist first.
    const child = spawn(process.execPath, [join(__dirname, '..', 'dist', 'cli.js'), 'mcp', '--repo', dir, '--box', box.dir]);
    const lines: any[] = [];
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) lines.push(JSON.parse(buf.slice(0, i)));
    });
    const send = (m: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list' });
    send({ id: 3, method: 'tools/call', params: { name: 'crew_search', arguments: { query: 'add' } } });
    send({ id: 4, method: 'tools/call', params: { name: 'crew_send', arguments: { to: 'all', text: 'hi' } } });
    send({ id: 5, method: 'tools/call', params: { name: 'rm_rf', arguments: {} } });
    const t = Date.now();
    while (lines.length < 5 && Date.now() - t < 10_000) await new Promise((r) => setTimeout(r, 50));
    const by = (id: number) => lines.find((l) => l.id === id);
    expect(by(1).result.serverInfo.name).toBe('forge-crew');
    expect(by(2).result.tools.map((x: any) => x.name)).toEqual(['crew_context', 'crew_send', 'crew_ask', 'crew_inbox', 'crew_decide', 'crew_add_task', 'crew_skill', 'crew_search', 'crew_get']);
    expect(by(3).result.content[0].text).toMatch(/\[note:api\]/);
    expect(by(5).error.message).toBe('Unknown tool');
    expect(box.collect()).toMatchObject([{ to: 'all', text: 'hi' }]);
    const gone = new Promise((r) => child.on('exit', r));
    child.stdin.end();
    expect(await gone).toBe(0); // leaves when the CLI does
  });
});
