import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeMcpArgs, codexMcpArgs, validateConnector } from '../src/core/connectors.js';
import { claude } from '../src/core/drivers/claude.js';
import { codex } from '../src/core/drivers/codex.js';
import { loadMemory, searchMemory } from '../src/core/memory.js';

const isWin = process.platform === 'win32';

/** Put a fake CLI on PATH that records its args, stdin and env, then prints canned output. */
function fakeCli(name: string, output: string) {
  const dir = mkdtempSync(join(tmpdir(), 'fakecli-'));
  const rec = join(dir, 'record.json');
  const script = `#!/usr/bin/env node
let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{
require('fs').writeFileSync(${JSON.stringify(rec)},JSON.stringify({args:process.argv.slice(2),input,hasKey:!!process.env.ANTHROPIC_API_KEY||!!process.env.CODEX_API_KEY}));
const o=process.argv.indexOf('-o'); if(o>0) require('fs').writeFileSync(process.argv[o+1], 'final answer from fake codex');
process.stdout.write(${JSON.stringify(output)});});`;
  writeFileSync(join(dir, name), script);
  chmodSync(join(dir, name), 0o755);
  return { dir, record: () => JSON.parse(readFileSync(rec, 'utf8')) };
}

describe.skipIf(isWin)('drivers with fake CLIs', () => {
  it('claude: prompt on stdin, no --bare, API key removed, connectors passed, errors detected', async () => {
    const f = fakeCli('claude', JSON.stringify({ type: 'result', is_error: false, result: 'did it', structured_output: { a: 1 } }));
    const oldPath = process.env.PATH;
    process.env.PATH = `${f.dir}:${oldPath}`;
    process.env.ANTHROPIC_API_KEY = 'sk-should-not-leak';
    try {
      const r = await claude.run({ cwd: f.dir, prompt: 'build the thing', scratch: join(f.dir, 's'), schema: { type: 'object' }, connectors: [{ name: 'gh', command: 'npx', args: ['-y', 'x'] }] });
      expect(r).toMatchObject({ ok: true, text: 'did it', structured: { a: 1 } });
      const rec = f.record();
      expect(rec.input).toBe('build the thing');
      expect(rec.args).not.toContain('--bare');
      expect(rec.args).toContain('--mcp-config');
      expect(rec.hasKey).toBe(false);
    } finally {
      process.env.PATH = oldPath;
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  it('claude: reports is_error results as failures', async () => {
    const f = fakeCli('claude', JSON.stringify({ type: 'result', is_error: true, result: 'usage limit reached' }));
    const oldPath = process.env.PATH;
    process.env.PATH = `${f.dir}:${oldPath}`;
    try {
      const r = await claude.run({ cwd: f.dir, prompt: 'x', scratch: join(f.dir, 's') });
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(/usage limit/);
    } finally {
      process.env.PATH = oldPath;
    }
  });

  it('codex: exec with workspace-write sandbox, stdin prompt, last message file', async () => {
    const f = fakeCli('codex', '{"type":"turn.completed"}\n');
    const oldPath = process.env.PATH;
    process.env.PATH = `${f.dir}:${oldPath}`;
    try {
      const r = await codex.run({ cwd: f.dir, prompt: 'fix bug', scratch: join(f.dir, 's') });
      expect(r).toMatchObject({ ok: true, text: 'final answer from fake codex' });
      const rec = f.record();
      expect(rec.args.slice(0, 3)).toEqual(['exec', '--sandbox', 'workspace-write']);
      expect(rec.args.at(-1)).toBe('-');
      expect(rec.input).toBe('fix bug');
    } finally {
      process.env.PATH = oldPath;
    }
  });
});

describe('connectors', () => {
  it('validates names, transports and https', () => {
    expect(validateConnector({ name: 'ok', command: 'npx' })).toBeNull();
    expect(validateConnector({ name: 'bad name', command: 'npx' })).toMatch(/letters/);
    expect(validateConnector({ name: 'x', command: 'a', url: 'https://b' })).toMatch(/either/);
    expect(validateConnector({ name: 'x', url: 'http://evil.example.com' })).toMatch(/https/);
  });
  it('writes the same list in each CLI format, with secrets read from env at run time', async () => {
    process.env.GH_TOKEN_TEST = 'abc';
    const list = [
      { name: 'github', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], envFrom: ['GH_TOKEN_TEST'] },
      { name: 'docs', url: 'https://mcp.example.com/mcp', bearerEnv: 'GH_TOKEN_TEST' },
    ];
    const dir = mkdtempSync(join(tmpdir(), 'mcp-'));
    const args = await claudeMcpArgs(list, dir);
    const cfg = JSON.parse(readFileSync(args[1], 'utf8'));
    expect(cfg.mcpServers.github.env).toEqual({ GH_TOKEN_TEST: 'abc' });
    expect(cfg.mcpServers.docs).toMatchObject({ type: 'http', url: 'https://mcp.example.com/mcp' });
    const c = codexMcpArgs(list);
    expect(c).toContain('mcp_servers.github.command="npx"');
    expect(c).toContain('mcp_servers.docs.bearer_token_env_var="GH_TOKEN_TEST"');
    expect(c.join(' ')).not.toContain('abc'); // codex reads the token itself
    delete process.env.GH_TOKEN_TEST;
  });
});

describe('team memory', () => {
  it('searches contracts and notes, and serves them over MCP', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'mem-'));
    mkdirSync(join(repo, '.crew', 'notes'), { recursive: true });
    writeFileSync(join(repo, 'CREW_CONTRACTS.md'), '# Contracts\nThe API exports add(a, b).\n');
    writeFileSync(join(repo, '.crew', 'notes', 'api.md'), 'Built add() in src/api.js. Route POST /sum takes {a,b}.\n');
    const docs = await loadMemory(repo);
    expect(searchMemory(docs, 'sum route')[0].id).toBe('note:api');

    // Drive the built MCP server (npm test builds dist first).
    const child = spawn(process.execPath, ['--input-type=module', '-e', `import('${join(__dirname, '..', 'dist', 'core', 'memory.js').replace(/\\/g, '/')}').then(m=>m.serveMemoryMcp(${JSON.stringify(repo)}))`]);
    const lines: any[] = [];
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        lines.push(JSON.parse(buf.slice(0, i)));
        buf = buf.slice(i + 1);
      }
    });
    const send = (m: object) => child.stdin.write(JSON.stringify(m) + '\n');
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'crew_search', arguments: { query: 'add' } } });
    send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'crew_get', arguments: { id: 'note:api' } } });
    const t = Date.now();
    while (lines.length < 4 && Date.now() - t < 10000) await new Promise((r) => setTimeout(r, 50));
    child.kill();
    expect(lines.find((l) => l.id === 2).result.tools.map((x: any) => x.name)).toEqual(['crew_search', 'crew_get']);
    expect(lines.find((l) => l.id === 3).result.content[0].text).toMatch(/\[contracts\]|\[note:api\]/);
    expect(lines.find((l) => l.id === 4).result.content[0].text).toMatch(/POST \/sum/);
  });
});
