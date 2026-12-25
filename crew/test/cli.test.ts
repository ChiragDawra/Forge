// The command line program as people run it: a real process, an own settings folder, the practice agent.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeRemote, sh, tmp, waitFor } from './helpers.js';

const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url)); // built by "pretest"
const home = () => tmp('cli-home-');
const env = (dir: string) => ({ ...process.env, FORGE_CREW_HOME: dir, CREW_MOCK_MS: '5' });
const crew = (dir: string, ...args: string[]) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { env: env(dir), encoding: 'utf8', timeout: 30_000 });
  return { out: r.stdout.trim(), err: r.stderr.trim(), code: r.status };
};
const settings = (dir: string) => JSON.parse(readFileSync(join(dir, 'profile.json'), 'utf8'));

const running: ChildProcess[] = [];
afterEach(() => {
  for (const c of running.splice(0)) c.kill('SIGKILL');
});
/** A program that keeps running and takes typed commands. */
function start(dir: string, ...args: string[]) {
  const c = spawn(process.execPath, [CLI, ...args], { env: env(dir), stdio: ['pipe', 'pipe', 'pipe'] });
  running.push(c);
  let text = '';
  c.stdout.on('data', (d) => (text += d));
  c.stderr.on('data', (d) => (text += d));
  return { type: (l: string) => c.stdin.write(`${l}\n`), says: (r: RegExp, ms = 20_000) => waitFor(() => r.test(text), ms, `"${r}" in:\n${text.slice(-1500)}`), text: () => text, ended: new Promise<number | null>((r) => c.on('exit', r)) };
}

describe('settings', () => {
  it('help, profile, workers, connectors, skills and teams', () => {
    const dir = home();
    expect(crew(dir, 'help').out).toMatch(/crew host --remote/);
    const p = crew(dir, 'profile', '--me', 'Asha', '--max-workers', '4', '--commands', 'none', '--auto-approve', 'yes', '--off', 'gemini', '--model', 'claude=haiku');
    expect(p.code).toBe(0);
    expect(settings(dir)).toMatchObject({ name: 'Asha', maxWorkers: 4, commands: 'none', autoApprove: true, off: ['gemini'], models: { claude: 'haiku' } });
    expect(p.out).not.toContain(settings(dir).memberKey);
    expect(crew(dir, 'profile', '--commands', 'everything').err).toMatch(/none, dev or all/);
    expect(crew(dir, 'profile', '--model', 'gpt=5').err).toMatch(/Tools:/);

    expect(crew(dir, 'worker', 'list').out).toMatch(/One worker for each/);
    expect(crew(dir, 'worker', 'add', 'codex', '--role', 'tester', '--called', 'Tess').out).toMatch(/1\. .*tester/);
    expect(crew(dir, 'worker', 'add', 'robot').err).toMatch(/Use: crew worker add/);
    expect(crew(dir, 'worker', 'types').out).toMatch(/reviewer: Checks finished work/);
    expect(crew(dir, 'worker', 'add', 'claude', '--type', 'reviewer', '--called', 'Ada', '--effort', 'low').out).toMatch(/2\. Ada, Claude Code, low effort, reviewer/);
    expect(crew(dir, 'worker', 'add', 'claude', '--type', 'wizard').err).toMatch(/--type is one of builder/);
    expect(crew(dir, 'worker', 'pause', '2').out).toMatch(/Ada.*paused/);
    expect(crew(dir, 'worker', 'resume', '2').out).not.toMatch(/paused/);
    expect(crew(dir, 'worker', 'remove', '2').out).not.toMatch(/Ada/);
    expect(crew(dir, 'worker', 'remove', '7').err).toMatch(/There is no worker 7/);
    expect(crew(dir, 'worker', 'remove', '1').out).toMatch(/One worker for each/);

    expect(crew(dir, 'connector', 'catalog').out.split('\n').length).toBeGreaterThan(2);
    expect(crew(dir, 'connector', 'add', 'docs', '--url', 'https://example.com/mcp').out).toBe('docs: https://example.com/mcp');
    expect(crew(dir, 'connector', 'add', 'bad', '--url', 'http://example.com/mcp').code).toBe(1);
    expect(crew(dir, 'connector', 'remove', 'docs').out).toBe('No connectors yet.');

    const skill = join(tmp(), 'write-tests');
    mkdirSync(skill);
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: write-tests\ndescription: How we test.\n---\nUse vitest.\n');
    expect(crew(dir, 'skill', 'add', skill).out).toMatch(/\[on\] write-tests: How we test\./);
    expect(crew(dir, 'skill', 'skip', 'write-tests').out).not.toMatch(/\[on\]/);
    expect(crew(dir, 'skill', 'remove', 'write-tests').out).not.toContain('write-tests: How we test.');
    expect(crew(dir, 'skill', 'add').err).toMatch(/SKILL\.md/);

    expect(crew(dir, 'teams').out).toBe('No teams yet.');
    expect(crew(dir, 'open').err).toMatch(/No such team/);
    expect(crew(dir, 'host').err).toMatch(/--remote/);
    expect(crew(dir, 'join').err).toMatch(/invite link/);
  });

  it('doctor finds the practice agent', () => {
    const { out } = crew(home(), 'doctor', '--mock');
    expect(out).toMatch(/AI tools:/);
    expect(out).toMatch(/practice/i);
  });
});

describe('a team in two terminals', () => {
  it('hosts, joins, plans, builds, moves the main role and leaves', async () => {
    const { remote } = makeRemote();
    const [d1, d2] = [home(), home()];
    crew(d1, 'profile', '--me', 'Asha', '--off', 'claude,codex,antigravity,gemini,opencode');
    crew(d2, 'profile', '--me', 'Ben', '--off', 'claude,codex,antigravity,gemini,opencode');
    const a = start(d1, 'host', '--remote', remote, '--name', 'Shop', '--mock', '--port', '0');
    await a.says(/Invite link: forgecrew:\S+/);
    const link = a.text().match(/forgecrew:\S+/)![0];
    const b = start(d2, 'join', link, '--mock', '--auto-approve');
    await b.says(/Connected/);

    a.type('help');
    await a.says(/plan <what to build>/);
    a.type('yes');
    await a.says(/There is no plan to start/);
    a.type('plan A small shop');
    await a.says(/The plan:[\s\S]*Add the API/);
    a.type('yes');
    await a.says(/finished/i, 30_000);
    a.type('board');
    await a.says(/merged\s+\S*api/);
    a.type('team');
    await a.says(/Asha \(main\):[\s\S]*Ben:/);
    a.type('say Ben hello there');
    await b.says(/Asha to Ben: hello there/);
    b.type('pause');
    await b.says(/Only the team owner/);
    a.type('assign nothing Ben');
    await a.says(/does not exist/);
    a.type('give Nobody');
    await a.says(/No laptop called "Nobody"/);
    a.type('give Ben');
    await b.says(/This laptop runs the team/, 25_000);
    a.type('quit');
    expect(await a.ended).toBe(0);
    b.type('quit');
    expect(await b.ended).toBe(0);
    expect(crew(d1, 'teams').out).toMatch(/Shop/);
    expect(sh(remote, 'ls-tree', '-r', '--name-only', 'crew/integration')).toContain('src/api.js');
  });
});

describe('programs other programs start', () => {
  it('relay answers over http', async () => {
    const r = start(home(), 'relay', '--port', '0');
    await r.says(/:\d{4,5}/);
    const port = r.text().match(/:(\d{4,5})/)![1];
    const text = async (path: string) => (await fetch(`http://127.0.0.1:${port}${path}`)).text();
    expect(await text('/relay')).toBe('forge-crew relay ok\n');
    // The phone page, or the same words when it was not built.
    expect(await text('/')).toMatch(/<title>Forge Crew<\/title>|forge-crew relay ok/);
  });

  it('the tools server speaks the protocol, and says no to what it does not know', async () => {
    const repo = tmp('cli-repo-');
    writeFileSync(join(repo, 'CREW_CONTRACTS.md'), '# Contracts\nThe API exports add(a, b).\n');
    const box = tmp('cli-box-');
    for (const args of [['--repo', repo], ['--repo', repo, '--box', box]]) {
      const s = start(home(), 'mcp', ...args);
      const ask = async (id: number, method: string, params?: object) => {
        s.type(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
        await s.says(new RegExp(`"id":${id}[,}]`));
        return JSON.parse(s.text().split('\n').find((l) => l.includes(`"id":${id}`))!);
      };
      expect((await ask(1, 'initialize', { protocolVersion: '2025-06-18' })).result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'forge-crew' } });
      s.type(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
      s.type('not json');
      const names = (await ask(2, 'tools/list')).result.tools.map((t: { name: string }) => t.name);
      expect(names).toContain('crew_search');
      expect(names.includes('crew_ask')).toBe(args.length > 2);
      expect((await ask(3, 'ping')).result).toEqual({});
      expect((await ask(4, 'tools/call', { name: 'crew_search', arguments: { query: 'add' } })).result.content[0].text).toMatch(/contracts/);
      expect((await ask(5, 'tools/call', { name: 'rm', arguments: {} })).error.code).toBe(-32601);
      expect((await ask(6, 'something/else')).error.code).toBe(-32601);
    }
  });
});
