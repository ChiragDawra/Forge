import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeMcpArgs, codexMcpArgs, loadProfile, opencodeMcp, saveProfile, validateConnector, writeWorkspaceMcp } from '../src/core/connectors.js';
import { agyReader, antigravity } from '../src/core/drivers/antigravity.js';
import { claude, claudeAllowed, claudeReader } from '../src/core/drivers/claude.js';
import { codex, codexInVsCode, codexReader } from '../src/core/drivers/codex.js';
import { custom, splitCommand } from '../src/core/drivers/custom.js';
import { gemini, geminiReader } from '../src/core/drivers/gemini.js';
import { isFreeModel, opencode, opencodeConfig, opencodeReader } from '../src/core/drivers/opencode.js';
import { childEnv, lastJson, runCli } from '../src/core/drivers/spawn.js';
import { isLimitError, type Driver, type RunInput } from '../src/core/drivers/types.js';
import type { Activity } from '../src/core/protocol.js';
import { AGY, CLAUDE, CODEX, CWD, GEMINI, OPENCODE } from './fixtures/events.js';
import { tmp } from './helpers.js';

const isWin = process.platform === 'win32';

/** Put a fake CLI on PATH that records what it was given and prints recorded output. */
async function withFake(driver: Driver, output: string, input: Partial<RunInput> = {}, code = 0) {
  const dir = tmp('fakecli-');
  const rec = join(dir, 'record.json');
  writeFileSync(
    join(dir, driver.bin),
    `#!/usr/bin/env node
let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{
const fs=require('fs');
fs.writeFileSync(${JSON.stringify(rec)},JSON.stringify({args:process.argv.slice(2),input,env:process.env,agents:fs.existsSync('.agents/mcp_config.json')}));
const o=process.argv.indexOf('-o'); if(o>0&&process.argv[o+1].includes('/')) fs.writeFileSync(process.argv[o+1], 'final answer from the file');
process.stdout.write(${JSON.stringify(output)});process.exitCode=${code};});`,
  );
  chmodSync(join(dir, driver.bin), 0o755);
  const old = { ...process.env };
  process.env.PATH = `${dir}:${process.env.PATH}`;
  process.env.ANTHROPIC_API_KEY = 'sk-should-not-leak';
  process.env.CLAUDECODE = '1';
  const seen: Activity[] = [];
  try {
    const result = await driver.run({ cwd: dir, prompt: 'build the thing', scratch: join(dir, 's'), onActivity: (a) => seen.push(a), ...input });
    const r = JSON.parse(readFileSync(rec, 'utf8')) as { args: string[]; input: string; env: Record<string, string>; agents: boolean };
    return { result, ...r, seen, dir };
  } finally {
    process.env = old;
  }
}

const read = (make: (cwd: string, on: (a: Activity) => void) => { line(l: string): void }, text: string) => {
  const seen: Activity[] = [];
  const r = make(CWD, (a) => seen.push(a));
  for (const l of text.split('\n')) r.line(l);
  r.line('not json');
  return { r: r as any, seen: seen.map((a) => [a.kind, a.text]) };
};

it('finds the Codex inside the VS Code extension, newest first', async () => {
  const home = tmp('home-');
  expect(await codexInVsCode(home)).toEqual([]);
  const bin = (v: string) => join(home, '.vscode/extensions', v, 'bin/linux-x86_64');
  for (const v of ['openai.chatgpt-26.324.1-linux-x64', 'openai.chatgpt-26.1218.5-linux-x64', 'openai.codex-audio-26.1218.5']) mkdirSync(bin(v), { recursive: true });
  expect(await codexInVsCode(home)).toEqual([bin('openai.chatgpt-26.1218.5-linux-x64'), bin('openai.chatgpt-26.324.1-linux-x64')]);
});

describe('reading the live output of each CLI', () => {
  it('Claude Code', () => {
    const { r, seen } = read(claudeReader, CLAUDE);
    expect(seen).toEqual([['run', "printf 'hi' > hi.txt && cat hi.txt"], ['say', 'Created `hi.txt`.']]);
    expect(r.result()).toMatchObject({ ok: true, usage: { input: 9188, output: 170 } });
  });
  it('Claude Code at its limit, with the time it ends', () => {
    const { r } = read(claudeReader, [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1798147200 } }, { type: 'result', subtype: 'success', is_error: true, result: "You've hit your limit" }].map((x) => JSON.stringify(x)).join('\n'));
    expect(r.result()).toMatchObject({ ok: false, limited: true, limitUntil: 1798147200000 });
    expect(isLimitError(r.result())).toBe(true);
  });
  it('Antigravity', () => {
    const { r, seen } = read(agyReader, AGY);
    expect(seen).toEqual([['edit', 'hi.txt'], ['say', 'Created hi.txt.']]);
    expect(r.result()).toMatchObject({ ok: true, usage: { input: 23074, output: 232 } });
  });
  it('OpenCode', () => {
    const { r, seen } = read(opencodeReader, OPENCODE);
    expect(seen).toEqual([['edit', 'hello.txt'], ['run', 'cat hello.txt'], ['say', 'done']]);
    expect(r.state()).toMatchObject({ last: 'done', usage: { input: 20258, output: 97 } });
  });
  it('Codex', () => {
    const { r, seen } = read(codexReader, CODEX);
    expect(seen).toEqual([['run', 'bash -lc ls'], ['edit', 'a.js'], ['say', 'Added a.js.']]);
    expect(r.state()).toMatchObject({ last: 'Added a.js.', usage: { input: 315, output: 122 } });
  });
  it('Gemini CLI', () => {
    const { r, seen } = read(geminiReader, GEMINI);
    expect(seen).toEqual([['edit', 'a.js'], ['say', 'Added a.js.']]);
    expect(r.state()).toMatchObject({ text: 'Added a.js.' });
  });
});

describe.skipIf(isWin)('starting each CLI', () => {
  it('Claude Code: prompt on stdin, subscription sign-in, no session variables, connectors', async () => {
    const f = await withFake(claude, CLAUDE, { connectors: [{ name: 'gh', command: 'npx', args: ['-y', 'x'] }], model: 'haiku' });
    expect(f.result.ok).toBe(true);
    expect(f.input).toBe('build the thing');
    expect(f.args).not.toContain('--bare');
    expect(f.args).toContain('--mcp-config');
    expect(f.args[f.args.indexOf('--model') + 1]).toBe('haiku');
    expect(f.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(f.env.CLAUDECODE).toBeUndefined();
    expect(f.args.at(-1)).toMatch(/mcp__gh.*Bash\(npm:\*\)/);
  });
  it('Claude Code: a planning call can read but not write', async () => {
    const f = await withFake(claude, CLAUDE, { schema: { type: 'object' } });
    expect(f.args[f.args.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');
    expect(f.args[f.args.indexOf('--json-schema') + 1]).toBe('{"type":"object"}');
    expect(claudeAllowed({ schema: {} }).join()).not.toMatch(/Edit|Write|Bash/);
    expect(claudeAllowed({ commands: 'none' }).join()).not.toMatch(/Bash/);
    expect(claudeAllowed({ commands: 'all' })).toContain('Bash');
  });
  it('leaves out settings in the repository, which could run commands', async () => {
    const c = await withFake(claude, CLAUDE);
    expect(c.args[c.args.indexOf('--setting-sources') + 1]).toBe('');
    expect((await withFake(opencode, OPENCODE)).env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe('1');
    expect((await withFake(claude, CLAUDE, { ownSetup: true })).args).not.toContain('--setting-sources');
    expect((await withFake(opencode, OPENCODE, { ownSetup: true })).env.OPENCODE_DISABLE_PROJECT_CONFIG).toBeUndefined();
  });
  it('Codex: its own sandbox, prompt on stdin, last message from the file', async () => {
    const f = await withFake(codex, CODEX);
    expect(f.result).toMatchObject({ ok: true, text: 'final answer from the file' });
    expect(f.args.slice(0, 3)).toEqual(['exec', '--sandbox', 'workspace-write']);
    expect(f.args.at(-1)).toBe('-');
    expect(f.input).toBe('build the thing');
  });
  it('Antigravity: connector file only while it runs', async () => {
    const f = await withFake(antigravity, AGY, { connectors: [{ name: 'gh', command: 'npx' }] });
    expect(f.result.ok).toBe(true);
    expect(f.agents).toBe(true);
    expect(existsSync(join(f.dir, '.agents/mcp_config.json'))).toBe(false);
    expect(f.args).toContain('accept-edits');
  });
  it('OpenCode: prompt on stdin, limits in inline settings, JSON found in the answer', async () => {
    const answer = JSON.stringify({ type: 'text', part: { text: 'Here:\n```json\n{"tasks":[]}\n```' } }) + '\n';
    const f = await withFake(opencode, answer, { schema: { type: 'object' } });
    expect(f.result.structured).toEqual({ tasks: [] });
    expect(f.input).toMatch(/^build the thing[\s\S]*JSON schema/);
    expect(JSON.parse(f.env.OPENCODE_CONFIG_CONTENT).permission).toMatchObject({ edit: 'deny', bash: 'deny', external_directory: 'deny' });
    expect((opencodeConfig({}) as any).permission.bash).toMatchObject({ '*': 'deny', 'npm *': 'allow' });
  });
  it('Gemini CLI: prompt on stdin', async () => {
    const f = await withFake(gemini, GEMINI);
    expect(f.result).toMatchObject({ ok: true, text: 'Added a.js.' });
    expect(f.input).toBe('build the thing');
  });
  it('a failing CLI gives a reason a person can read', async () => {
    const f = await withFake(opencode, 'Error: model not found\n', {}, 3);
    expect(f.result).toMatchObject({ ok: false, error: 'Error: model not found' });
  });
  it('a custom command gets the prompt in place or on stdin, without a shell', async () => {
    expect(splitCommand(`aider --msg "a b" 'c d' e`)).toEqual(['aider', '--msg', 'a b', 'c d', 'e']);
    const run = (customCommand: string) => custom.run({ cwd: tmp(), prompt: 'a "quoted"; $(prompt)', scratch: tmp(), customCommand });
    expect(await run(`node -e "console.log(process.argv[1])" {prompt}`)).toMatchObject({ ok: true, text: 'a "quoted"; $(prompt)' });
    expect(await run(`node -e "process.stdin.pipe(process.stdout)"`)).toMatchObject({ ok: true, text: 'a "quoted"; $(prompt)' });
    expect((await run('')).error).toMatch(/No custom command/);
  });
});

describe('stopping a CLI', () => {
  const node = (code: string, o: object = {}) => runCli(process.execPath, ['-e', code], { cwd: tmp(), env: childEnv(), ...o });

  it('stops when told to, when it takes too long, and when it goes silent', async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 200);
    const [a, b, c] = await Promise.all([
      node('setInterval(()=>console.log(1),50)', { signal: abort.signal }),
      node('setInterval(()=>console.log(1),50)', { timeoutMs: 300 }),
      node('console.log("start");setInterval(()=>{},50)', { idleMs: 400 }),
    ]);
    expect([a.aborted, b.timedOut, c.silent]).toEqual([true, true, true]);
    expect((await node('', { signal: abort.signal })).aborted).toBe(true);
  });

  it.skipIf(isWin)('takes everything it started down with it', async () => {
    const dir = tmp();
    const abort = new AbortController();
    const run = runCli(process.execPath, ['-e', `const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('fs').writeFileSync('pid',String(c.pid));setInterval(()=>{},1000)`], { cwd: dir, env: childEnv(), signal: abort.signal });
    while (!existsSync(join(dir, 'pid'))) await new Promise((r) => setTimeout(r, 30));
    await new Promise((r) => setTimeout(r, 100));
    const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'));
    abort.abort();
    await run;
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it.skipIf(isWin)('does not wait for a server the agent left running', async () => {
    const t = Date.now();
    const r = await runCli('sh', ['-c', 'sleep 30 & echo done'], { cwd: tmp(), env: childEnv() });
    expect(r.stdout).toBe('done\n');
    expect(Date.now() - t).toBeLessThan(5000);
  });
});

describe('small helpers', () => {
  it('finds the JSON in talkative answers', () => {
    expect(lastJson('Sure!\n```json\n{"a":1}\n```\nHope it helps')).toEqual({ a: 1 });
    expect(lastJson('The plan is {"a":{"b":2}} as asked.')).toEqual({ a: { b: 2 } });
    expect(lastJson('no json here')).toBeUndefined();
  });
  it('knows which models are free', () => {
    expect(['opencode/big-pickle', 'openrouter/x:free', 'opencode/kimi-free', 'ollama/qwen3'].every(isFreeModel)).toBe(true);
    expect(isFreeModel('anthropic/claude')).toBe(false);
  });
});

describe('connectors', () => {
  it('validates names, transports, https, and refuses a secret typed as a name', () => {
    expect(validateConnector({ name: 'ok', command: 'npx' })).toBeNull();
    expect(validateConnector({ name: 'bad name', command: 'npx' })).toMatch(/letters/);
    expect(validateConnector({ name: 'crew', command: 'npx' })).toMatch(/team tools/);
    expect(validateConnector({ name: 'x', command: 'a', url: 'https://b' })).toMatch(/either/);
    expect(validateConnector({ name: 'x', url: 'http://evil.example.com' })).toMatch(/https/);
    expect(validateConnector({ name: 'x', command: 'a', envFrom: ['ghp_abc123'] })).toMatch(/not the secret itself/);
  });

  it('writes one list in the format of every CLI, with secrets read at run time', async () => {
    process.env.GH_TOKEN_TEST = 'abc';
    const list = [
      { name: 'github', command: 'npx', args: ['-y', 'server'], envFrom: ['GH_TOKEN_TEST'] },
      { name: 'docs', url: 'https://mcp.example.com/mcp', bearerEnv: 'GH_TOKEN_TEST', skip: ['opencode' as const] },
    ];
    const dir = tmp('mcp-');
    const cfg = JSON.parse(readFileSync((await claudeMcpArgs(list, dir))[1], 'utf8'));
    expect(cfg.mcpServers.github.env).toEqual({ GH_TOKEN_TEST: 'abc' });
    expect(cfg.mcpServers.docs).toMatchObject({ type: 'http', headers: { Authorization: 'Bearer abc' } });
    const c = codexMcpArgs(list);
    expect(c).toContain('mcp_servers.github.command="npx"');
    expect(c).toContain('mcp_servers.docs.bearer_token_env_var="GH_TOKEN_TEST"');
    expect(c.join(' ')).not.toContain('abc'); // codex reads the token itself
    expect(opencodeMcp(list)).toEqual({ github: { type: 'local', command: ['npx', '-y', 'server'], environment: { GH_TOKEN_TEST: 'abc' }, enabled: true } });

    // A project's own file is merged for the run and comes back unchanged.
    mkdirSync(join(dir, '.gemini'));
    const own = '{"theme":"dark","mcpServers":{"mine":{"command":"x"}}}';
    writeFileSync(join(dir, '.gemini/settings.json'), own);
    const restore = await writeWorkspaceMcp('gemini', list, dir);
    const merged = JSON.parse(readFileSync(join(dir, '.gemini/settings.json'), 'utf8'));
    expect(Object.keys(merged.mcpServers)).toEqual(['mine', 'github', 'docs']);
    expect(merged.theme).toBe('dark');
    await restore();
    expect(readFileSync(join(dir, '.gemini/settings.json'), 'utf8')).toBe(own);
    delete process.env.GH_TOKEN_TEST;
  });

  it('gives a laptop one lasting id', async () => {
    const path = join(tmp(), 'deep', 'profile.json');
    const a = await loadProfile(path);
    expect(a.memberId).toMatch(/^[0-9a-f]{12}$/);
    await saveProfile({ ...a, name: 'Asha' }, path);
    expect(await loadProfile(path)).toMatchObject({ memberId: a.memberId, name: 'Asha' });
  });
});
