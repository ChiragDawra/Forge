#!/usr/bin/env node
// crew: command line for Forge Crew.
//   crew doctor                         which coding CLIs this laptop has, and the profile
//   crew relay [--port 7420]            run a relay (for a server, or the owner's laptop)
//   crew host --remote <git url> [--relay ws://...] [--name X] [--no-agent]
//                                       create a team; prints an invite link, team code and passcode
//   crew join <invite link> | --relay ws://... --team ABCD-EFGH --pass xxxx
//                                       join a team as a member (your laptop's mini orchestrator)
//   crew connector add <name> --command npx --args "-y,@modelcontextprotocol/server-github" --env GITHUB_TOKEN
//   crew connector add <name> --url https://... [--bearer-env TOKEN_VAR]
//   crew connector list | remove <name>
import { createInterface } from 'node:readline/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Agent, type ApprovalRequest } from './core/agent.js';
import { loadProfile, profilePath, saveProfile, validateConnector, type Connector } from './core/connectors.js';
import { detectProviders } from './core/drivers/index.js';
import { Hub } from './core/hub.js';
import { makeInvite, newPasscode, newTeamCode, parseInvite, type ProviderId } from './core/protocol.js';
import { startRelay } from './core/relay.js';
import { serveMemoryMcp } from './core/memory.js';

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const has = (name: string) => argv.includes(`--${name}`);
const home = process.env.FORGE_CREW_HOME ?? join(homedir(), '.forge-crew');
const say = (s: string) => console.log(s);

async function ask(q: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question(q);
  rl.close();
  return a.trim();
}

function approver(auto: boolean) {
  return async (r: ApprovalRequest) => {
    if (auto) return true;
    const what = r.kind === 'plan' ? `plan the team's work with ${r.provider}` : `run "${r.task.title}" with ${r.provider} (files: ${r.task.owns.join(', ')})`;
    return /^y/i.test(await ask(`\nThe team wants this laptop to ${what}. Allow? [y/N] `));
  };
}

async function main() {
  const cmd = argv[0];
  const profile = await loadProfile();
  if (flag('name')) profile.name = flag('name')!;
  const withMock = has('mock');

  if (cmd === 'doctor') {
    const ps = await detectProviders(withMock, profile.models);
    say(`Profile: ${profilePath()} (name: ${profile.name})`);
    say(ps.length ? `Coding CLIs found:\n${ps.map((p) => `  ${p.id}: ${p.version}`).join('\n')}` : 'No coding CLIs found. Install Claude Code, Antigravity CLI, Codex or OpenCode, and sign in once.');
    say(`Connectors: ${profile.connectors.map((c) => c.name).join(', ') || 'none'}`);
    const keys = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY'].filter((k) => process.env[k]);
    if (keys.length) say(`Note: ${keys.join(', ')} is set. Forge Crew removes it for each run so the CLIs use your subscription sign-in.`);
    return;
  }

  if (cmd === 'memory-mcp') {
    // Started by a provider CLI as an MCP server; serves the team memory of one work tree.
    serveMemoryMcp(flag('repo') ?? process.cwd());
    return;
  }

  if (cmd === 'relay') {
    await startRelay({ port: Number(flag('port') ?? process.env.PORT ?? 7420), log: say });
    return;
  }

  if (cmd === 'connector') {
    const sub = argv[1];
    if (sub === 'list') return say(profile.connectors.map((c) => `${c.name}: ${c.url ?? `${c.command} ${(c.args ?? []).join(' ')}`}`).join('\n') || 'No connectors yet.');
    if (sub === 'remove') {
      profile.connectors = profile.connectors.filter((c) => c.name !== argv[2]);
      await saveProfile(profile);
      return say(`Removed ${argv[2]}.`);
    }
    if (sub === 'add') {
      const c: Connector = { name: argv[2] };
      if (flag('command')) c.command = flag('command');
      if (flag('args')) c.args = flag('args')!.split(',');
      if (flag('env')) c.envFrom = flag('env')!.split(',');
      if (flag('url')) c.url = flag('url');
      if (flag('bearer-env')) c.bearerEnv = flag('bearer-env');
      const err = validateConnector(c);
      if (err) throw new Error(err);
      profile.connectors = [...profile.connectors.filter((x) => x.name !== c.name), c];
      await saveProfile(profile);
      return say(`Saved ${c.name}. Every provider on this laptop gets it on the next task.`);
    }
    throw new Error('Use: crew connector add|list|remove');
  }

  if (cmd === 'host') {
    const remote = flag('remote');
    if (!remote) throw new Error('Pass --remote <git url> for the repo everyone pushes to.');
    let relay = flag('relay');
    if (!relay) {
      const port = Number(flag('port') ?? 7420);
      await startRelay({ port });
      relay = `ws://localhost:${port}`;
      say(`Started a relay on this laptop at port ${port}. To let people join from other networks, expose it (see GUIDE.md) and share that address instead.`);
    }
    const team = flag('team') ?? newTeamCode();
    const pass = flag('pass') ?? newPasscode();
    const hub = new Hub({ relay, team, passcode: pass, remote, workdir: join(home, 'teams', team), teamName: flag('team-name'), log: say });
    await hub.start();
    say(`\nTeam code: ${team}\nPasscode:  ${pass}\nInvite:    ${makeInvite(flag('public-relay') ?? relay, team, pass)}\n`);
    if (!has('no-agent')) {
      const providers = await detectProviders(withMock, profile.models);
      const agent = new Agent({ relay, team, passcode: pass, workdir: join(home, 'teams', team, 'me'), profile, providers, approve: approver(true), log: say, crewCli: process.argv[1] });
      await agent.start();
    }
    hub.on('finished', (tasks) => say(`\nAll done: ${tasks.filter((t: { state: string }) => t.state === 'merged').length} merged, ${tasks.filter((t: { state: string }) => t.state === 'failed').length} failed. Review crew/integration and merge it yourself.`));
    // Owner console.
    for (;;) {
      const line = await ask('\n[members | orchestrator <member#> <provider> | plan <goal> | board | quit] > ');
      const [c, ...rest] = line.split(' ');
      const roster = hub.roster();
      if (c === 'members') roster.forEach((m, i) => say(`${i + 1}. ${m.name}: ${m.providers.map((p) => p.id).join(', ')}${m.connectors.length ? ` | connectors: ${m.connectors.join(', ')}` : ''}`));
      else if (c === 'orchestrator') {
        const m = roster[Number(rest[0]) - 1];
        if (!m) say('No such member.');
        else hub.setOrchestrator(m.id, rest[1] as ProviderId), say(`${m.name}'s ${rest[1]} will orchestrate.`);
      } else if (c === 'plan') {
        say('Asking the orchestrator for one plan…');
        try {
          const { plan, problems } = await hub.plan(rest.join(' '));
          plan.tasks.forEach((t) => say(`- ${t.id}: ${t.title} [${t.owns.join(', ')}]${t.dependsOn.length ? ` after ${t.dependsOn.join(', ')}` : ''}`));
          if (problems.length) say(`The plan still has problems:\n- ${problems.join('\n- ')}`);
          else if (/^y/i.test(await ask('Start these tasks? [y/N] '))) await hub.run(plan);
        } catch (e) {
          say(String((e as Error).message));
        }
      } else if (c === 'board') hub.tasks.forEach((t) => say(`${t.state.padEnd(8)} ${t.id}  ${t.title}  (${roster.find((m) => m.id === t.assignee)?.name ?? '-'} / ${t.provider ?? '-'})`));
      else if (c === 'quit') process.exit(0);
    }
  }

  if (cmd === 'join') {
    let relay = flag('relay');
    let team = flag('team');
    let pass = flag('pass');
    if (argv[1] && argv[1].startsWith('forgecrew:')) ({ relay, team, pass } = { ...parseInvite(argv[1]), ...(pass ? { pass } : {}) });
    if (!relay || !team) throw new Error('Pass an invite link, or --relay, --team and --pass.');
    if (!pass) pass = await ask('Team passcode: ');
    const providers = await detectProviders(withMock, profile.models);
    if (!providers.length) say('No coding CLIs found on this laptop. You can still join and watch, but you cannot take tasks.');
    const agent = new Agent({ relay, team, passcode: pass, workdir: join(home, 'teams', team, 'me'), profile, providers, approve: approver(has('auto-approve')), log: say, crewCli: process.argv[1] });
    await agent.start();
    say(`Joined as ${profile.name} with ${providers.map((p) => p.id).join(', ') || 'no providers'}. Leave this running.`);
    return;
  }

  say('Commands: doctor, relay, host, join, connector. See GUIDE.md.');
}

main().catch((e) => {
  console.error(String((e as Error).message ?? e));
  process.exit(1);
});
