#!/usr/bin/env node
// crew: the command line for Forge Crew. The same core as the desktop app, for servers,
// terminals and scripts. Run `crew help` for the commands.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join } from 'node:path';
import type { ApprovalRequest } from './core/agent.js';
import { cleanWorkers, CONNECTOR_CATALOG, loadProfile, profilePath, saveProfile, validateConnector, type Connector } from './core/connectors.js';
import { detectForProfile } from './core/drivers/index.js';
import { killAll } from './core/drivers/spawn.js';
import { serveCrewMcp } from './core/mcp.js';
import { MAX_WORKERS, PROVIDER_IDS, PROVIDER_NAMES, type Activity, type MemberInfo, type Message, type ProviderId, type TeamState } from './core/protocol.js';
import { startRelay } from './core/relay.js';
import { localSkills, removeSkill, saveSkill } from './core/skills.js';
import { meetingServer } from './core/online.js';
import { hasTunnel } from './core/tunnel.js';
import { savedTeams, Team, type TeamOptions } from './core/team.js';
import { UsageBook } from './core/usage.js';
import { WORKER_TYPES } from './core/worker-types.js';

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const has = (name: string) => argv.includes(`--${name}`);
const say = (s: string) => console.log(s);
/** The phone page, there after "npm run build:web". */
const PAGE = join(dirname(fileURLToPath(import.meta.url)), '../out/web');

const HELP = `Forge Crew: one team, every laptop's own AI coding tools.

Teams
  crew host --remote <git url> [--name "My team"] [--online] [--relay wss://...]
  crew solo [--name "My project"]            only this laptop, with a repository on it
  crew join <invite link>                    or: --relay <address> --team <code> --pass <passcode>
  crew teams                                 teams this laptop was in
  crew open [code]                           come back to one

This laptop
  crew doctor                                AI tools found here, and your settings
  crew profile [--me "Asha"] [--max-workers 3] [--commands none|dev|all] [--auto-approve yes|no]
               [--model claude=opus] [--effort claude=high] [--hiring yes|no] [--off gemini,opencode] [--custom "aider --yes-always --message {prompt}"] [--own-setup yes|no]
  crew worker add <provider> [--type tester] [--called Ada] [--model x] [--effort high] [--role tester]
                  [--instructions "..."] [--commands none|dev] | list | types | pause <n> | resume <n> | remove <n>
  crew connector add <name> --command npx --args "-y,<package>" [--env TOKEN_NAME]
  crew connector add <name> --url https://... [--bearer-env TOKEN_NAME] | list | catalog | remove <name>
  crew skill add <folder or SKILL.md> | list | remove <name>

Server
  crew relay [--port 7420]                   a meeting point for teams on different networks

Add --mock to use the practice agent, which needs no AI tool and uses no tokens.`;

const CONSOLE_HELP = `  plan <what to build>        ask the Captain for a plan
  yes | no | change <text>    answer to the plan
  board                       tasks
  team                        laptops, workers and tokens used today
  captain <laptop> <tool> [model] [effort]
  task <title> | <files> | <instructions>
  say <name|captain|human|all> <text>
  pause | resume | stop       stop cancels what is left
  cancel | retry <task>       assign <task> <laptop> [worker]
  give <laptop>               pass the main role on
  online                      let other networks join
  invite                      show the invite again
  quit`;

/** One reader for commands and questions, so they never fight over the keyboard. */
class Console {
  private rl = createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
  private asking: { q: string; done: (a: string) => void }[] = [];
  onLine: (l: string) => void = () => {};

  constructor() {
    this.rl.on('line', (l) => {
      const a = this.asking.shift();
      if (a) a.done(l.trim());
      else if (l.trim()) this.onLine(l.trim());
      this.next();
    });
    this.rl.on('close', () => process.emit('SIGINT'));
  }
  next(): void {
    if (this.asking.length) process.stdout.write(this.asking[0].q);
    else this.rl.prompt();
  }
  print(s: string): void {
    process.stdout.write(`\r\x1b[K${s}\n`);
    this.next();
  }
  ask(q: string, signal?: AbortSignal): Promise<string> {
    return new Promise((done) => {
      const item = { q, done };
      this.asking.push(item);
      signal?.addEventListener('abort', () => {
        this.asking = this.asking.filter((x) => x !== item);
        done('');
        this.next();
      });
      if (this.asking.length === 1) this.next();
    });
  }
}

async function teamConsole(open: (o: TeamOptions) => Promise<Team>, profile: Awaited<ReturnType<typeof loadProfile>>, auto: boolean): Promise<void> {
  const providers = await detectForProfile(profile, has('mock'));
  if (!providers.length) say('No AI coding tool found on this laptop. You can watch and give orders, but this laptop cannot take tasks. Run "crew doctor" for help.');
  const io = new Console();
  const approve = async (r: ApprovalRequest, signal: AbortSignal) => {
    const what =
      r.kind === 'task'
        ? `run "${r.task.title}" with ${PROVIDER_NAMES[r.worker.provider]} (files: ${r.task.owns.join(', ')})`
        : `${r.job.kind === 'plan' ? "plan the team's work" : 'answer a question'} with ${PROVIDER_NAMES[r.job.provider]}`;
    return /^y/i.test(await io.ask(`The team wants this laptop to ${what}. Allow? [y/N] `, signal));
  };
  const team = await open({
    profile: { ...profile, autoApprove: auto || profile.autoApprove },
    providers,
    approve,
    log: (l) => io.print(l),
    usage: new UsageBook(),
    mcp: { command: process.execPath, args: [fileURLToPath(import.meta.url), 'mcp'] },
    port: flag('port') ? Number(flag('port')) : undefined,
    page: PAGE,
  });

  const state = () => team.agent.state as TeamState;
  const member = (name: string) => {
    const m = state().members.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!m) throw new Error(`No laptop called "${name}". Laptops: ${state().members.map((x) => x.name).join(', ')}`);
    return m;
  };
  const worker = (m: MemberInfo, name: string) => {
    const w = m.workers.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!w) throw new Error(`${m.name} has no worker called "${name}". Workers: ${m.workers.map((x) => x.name).join(', ') || 'none'}`);
    return w;
  };
  const invite = () => io.print(`Invite link: ${team.invite()}\nOr team code ${team.code} and passcode ${team.passcode}`);
  if (team.status.host && !team.solo) invite();
  else io.print(`* ${team.status.text}`);

  let planKey = '';
  let via = team.agent.state?.via;
  team.on('status', (s) => io.print(`* ${s.text}${s.problem ? `. ${s.problem}` : ''}`));
  team.on('state', (s: TeamState) => {
    if (s.via === 'tunnel' && via === 'lan' && team.status.host) setImmediate(invite);
    via = s.via;
    const key = s.plan ? JSON.stringify(s.plan) : '';
    if (key && key !== planKey) {
      const p = s.plan!;
      io.print(['The plan:', ...p.tasks.map((t) => `  ${t.id}: ${t.title} [${t.owns.join(', ')}]${t.dependsOn.length ? ` after ${t.dependsOn.join(', ')}` : ''}`), ...(s.planProblems?.length ? ['Problems:', ...s.planProblems.map((x) => `  - ${x}`)] : ['Type yes to start, no to drop it, or change <text>.'])].join('\n'));
    }
    planKey = key;
  });
  team.on('message', (m: Message) => io.print(`${m.from.name} to ${m.to}: ${m.text}`));
  if (has('verbose')) team.on('activity', (_m: string, w: string, task: string | undefined, a: Activity) => io.print(`  ${state().members.flatMap((x) => x.workers).find((x) => x.id === w)?.name ?? w} ${task ?? ''} ${a.kind}: ${a.text}`));

  const quit = async () => {
    process.off('SIGINT', quit);
    say('\nSaving work and leaving…');
    await team.leave();
    killAll();
    process.exit(0);
  };
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);

  io.onLine = (line) => {
    const [c, ...rest] = line.split(/\s+/);
    const text = line.slice(c.length).trim();
    const run = async (): Promise<string | void> => {
      switch (c.toLowerCase()) {
        case 'plan':
          io.print('Asking the Captain for a plan…');
          return team.command({ do: 'plan', goal: text });
        case 'change':
          return team.command({ do: 'plan', goal: state().goal, comment: text });
        case 'yes':
          if (!state().plan) return 'There is no plan to start.';
          return team.command({ do: 'run', plan: state().plan! });
        case 'no':
          return team.command({ do: 'drop-plan' });
        case 'board':
          return state().tasks.map((t) => `  ${t.state.padEnd(9)} ${t.id}: ${t.title} (${state().members.find((m) => m.id === t.assignee)?.name ?? '-'}, ${t.provider ? PROVIDER_NAMES[t.provider] : '-'})${t.error ? `\n            ${t.error}` : ''}`).join('\n') || 'No tasks yet.';
        case 'team':
          return state()
            .members.map((m) => `  ${m.name}${m.id === state().hub ? ' (main)' : ''}${m.online ? '' : ' (offline)'}: ${m.workers.map((w) => `${w.name} = ${PROVIDER_NAMES[w.provider]}${w.model ? ` ${w.model}` : ''}`).join(', ') || 'no workers'}${Object.entries(m.usage).map(([p, u]) => `\n      ${PROVIDER_NAMES[p as ProviderId]}: ${u!.input + u!.output} tokens in ${u!.runs} runs today`).join('')}`)
            .concat(state().captain ? [`  Captain: ${state().members.find((m) => m.id === state().captain!.member)?.name}'s ${PROVIDER_NAMES[state().captain!.provider]}${state().captain!.model ? ` (${state().captain!.model})` : ''}`] : [])
            .join('\n');
        case 'captain': {
          const provider = rest[1] as ProviderId;
          if (!PROVIDER_IDS.includes(provider)) return `Use: captain <laptop> <${PROVIDER_IDS.join('|')}> [model or -] [effort]`;
          return team.command({ do: 'captain', captain: { member: member(rest[0]).id, provider, model: rest[2] === '-' ? undefined : rest[2], effort: rest[3] } });
        }
        case 'say':
          return team.agent.say(rest[0] ?? 'all', rest.slice(1).join(' '));
        case 'pause':
        case 'resume':
        case 'stop':
          return team.command({ do: c.toLowerCase() as 'pause' });
        case 'cancel':
        case 'retry':
          return team.command({ do: c.toLowerCase() as 'cancel', taskId: rest[0] });
        case 'assign':
          return team.command({ do: 'assign', taskId: rest[0], member: member(rest[1] ?? '').id, worker: rest[2] ? worker(member(rest[1]), rest[2]).id : undefined });
        case 'task': {
          const [title, files, ...how] = text.split('|').map((x) => x.trim());
          if (!title || !files || !how.length) return 'Use: task <title> | <files, separated by commas> | <instructions>';
          return team.command({ do: 'add-task', task: { title, owns: files.split(',').map((f) => f.trim()), prompt: how.join('|') } });
        }
        case 'give':
          return team.command({ do: 'handover', to: member(text).id });
        case 'online':
          await team.goOnline();
          return 'The internet address is on its way, mostly within a minute. When Cloudflare is busy it can take ten or more. The new invite link is printed here then.';
        case 'invite':
          return invite();
        case 'quit':
        case 'exit':
          return quit();
        default:
          return CONSOLE_HELP;
      }
    };
    run().then((out) => out && io.print(out), (e) => io.print((e as Error).message));
  };
  io.print('Type help for the commands.');
}

async function main() {
  const cmd = argv[0];
  if (cmd === 'mcp') return serveCrewMcp(flag('repo') ?? process.cwd(), flag('box')); // started by an AI tool, not by a person
  if (cmd === 'relay') return void (await startRelay({ port: Number(flag('port') ?? process.env.PORT ?? 7420), page: PAGE, log: say }));

  const profile = await loadProfile();
  if (flag('me')) profile.name = flag('me')!;

  switch (cmd) {
    case 'doctor': {
      const ps = await detectForProfile(profile, has('mock'));
      say(`Settings: ${profilePath()} (name: ${profile.name})`);
      say(ps.length ? `AI tools:\n${ps.map((p) => `  ${PROVIDER_NAMES[p.id]} ${p.version}${p.models?.length ? ` (${p.models.length} models)` : ''}`).join('\n')}` : 'No AI coding tools found. Install one of Claude Code, Codex, Antigravity, Gemini CLI or OpenCode, and sign in once. OpenCode has free models.');
      say(`Connectors: ${profile.connectors.map((c) => c.name).join(', ') || 'none'}`);
      const tunnel = await hasTunnel();
      say(`Going online: ${meetingServer() ? `through the meeting server${tunnel ? ', or a tunnel when it is down' : ''}` : tunnel ? 'through a Cloudflare tunnel' : 'install cloudflared to use --online'}`);
      const keys = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY'].filter((k) => process.env[k]);
      if (keys.length) say(`Note: ${keys.join(', ')} is set. Forge Crew removes it for each run, so the tools use your subscription.`);
      return;
    }
    case 'profile': {
      const yes = (v?: string) => (v === undefined ? undefined : /^(y|true|on|1)/i.test(v));
      if (flag('max-workers')) profile.maxWorkers = Math.max(1, Math.min(MAX_WORKERS, Number(flag('max-workers')) || 3));
      if (flag('commands')) {
        if (!['none', 'dev', 'all'].includes(flag('commands')!)) throw new Error('--commands is none, dev or all.');
        profile.commands = flag('commands') as 'dev';
      }
      profile.autoApprove = yes(flag('auto-approve')) ?? profile.autoApprove;
      profile.ownSetup = yes(flag('own-setup')) ?? profile.ownSetup;
      if (flag('custom')) profile.customCommand = flag('custom');
      if (flag('off') !== undefined) profile.off = flag('off')!.split(',').filter((p): p is ProviderId => PROVIDER_IDS.includes(p as ProviderId));
      if (flag('model')) {
        const [p, ...m] = flag('model')!.split('=');
        if (!PROVIDER_IDS.includes(p as ProviderId)) throw new Error(`--model is <tool>=<model>. Tools: ${PROVIDER_IDS.join(', ')}`);
        profile.models = { ...profile.models, [p]: m.join('=') || undefined };
      }
      if (flag('effort')) {
        const [p, level] = flag('effort')!.split('=');
        if (!PROVIDER_IDS.includes(p as ProviderId)) throw new Error(`--effort is <tool>=<level>. Tools: ${PROVIDER_IDS.join(', ')}`);
        profile.efforts = { ...profile.efforts, [p]: level || undefined };
      }
      profile.hiring = yes(flag('hiring')) ?? profile.hiring;
      await saveProfile(profile);
      return say(JSON.stringify({ ...profile, memberKey: undefined }, null, 2)); // the key is a secret
    }
    case 'worker': {
      if (argv[1] === 'add') {
        const provider = argv[2] as ProviderId;
        if (!PROVIDER_IDS.includes(provider)) throw new Error(`Use: crew worker add <${PROVIDER_IDS.join('|')}>`);
        const type = WORKER_TYPES.find((t) => t.id === flag('type'));
        if (flag('type') && !type) throw new Error(`--type is one of ${WORKER_TYPES.map((t) => t.id).join(', ')}.`);
        const access = flag('commands') ?? type?.commands;
        if (access && !['none', 'dev'].includes(access)) throw new Error('--commands is none or dev for one worker.');
        if ((profile.workers?.length ?? 0) >= MAX_WORKERS) throw new Error(`A laptop can have ${MAX_WORKERS} workers.`);
        profile.workers = cleanWorkers([
          ...(profile.workers ?? []),
          { name: flag('called') ?? '', provider, model: flag('model'), effort: flag('effort'), role: flag('role') ?? type?.role, instructions: flag('instructions') ?? type?.instructions, commands: access as 'dev' | undefined },
        ]);
        profile.maxWorkers = Math.max(profile.maxWorkers ?? 3, profile.workers.length);
      } else if (argv[1] === 'types') return say(WORKER_TYPES.map((t) => `${t.id}: ${t.about}`).join('\n'));
      else if (['remove', 'pause', 'resume'].includes(argv[1])) {
        const n = Number(argv[2]) - 1;
        if (!profile.workers?.[n]) throw new Error(`There is no worker ${argv[2] ?? ''}. "crew worker list" shows the numbers.`);
        if (argv[1] === 'remove') profile.workers = profile.workers.filter((_, i) => i !== n);
        else profile.workers[n].off = argv[1] === 'pause';
      }
      await saveProfile(profile);
      return say(
        profile.workers?.map((w, i) => `${i + 1}. ${[w.name, `${PROVIDER_NAMES[w.provider]}${w.model ? ` ${w.model}` : ''}`, w.effort && `${w.effort} effort`, w.role, w.commands === 'none' && 'no commands', w.off && 'paused'].filter(Boolean).join(', ')}`).join('\n') || 'One worker for each AI tool found.',
      );
    }
    case 'connector': {
      const sub = argv[1];
      if (sub === 'catalog') return say(CONNECTOR_CATALOG.map((c) => `${c.name}: ${c.about}`).join('\n'));
      if (sub === 'remove') profile.connectors = profile.connectors.filter((c) => c.name !== argv[2]);
      else if (sub === 'add') {
        const known = CONNECTOR_CATALOG.find((c) => c.name === argv[2]);
        const c: Connector = { name: argv[2] };
        if (known && !flag('command') && !flag('url')) Object.assign(c, { command: known.command, args: known.args, url: known.url, bearerEnv: known.bearerEnv });
        if (flag('command')) c.command = flag('command');
        if (flag('args')) c.args = flag('args')!.split(',');
        if (flag('env')) c.envFrom = flag('env')!.split(',');
        if (flag('url')) c.url = flag('url');
        if (flag('bearer-env')) c.bearerEnv = flag('bearer-env');
        const err = validateConnector(c);
        if (err) throw new Error(err);
        profile.connectors = [...profile.connectors.filter((x) => x.name !== c.name), c];
      }
      if (sub !== 'list') await saveProfile(profile);
      return say(profile.connectors.map((c) => `${c.name}: ${c.url ?? [c.command, ...(c.args ?? [])].join(' ')}`).join('\n') || 'No connectors yet.');
    }
    case 'skill': {
      if (argv[1] === 'add') {
        const path = argv[2]?.endsWith('.md') ? argv[2] : `${argv[2]}/SKILL.md`;
        if (!argv[2] || !existsSync(path)) throw new Error('Give a folder with a SKILL.md, or the file itself.');
        const name = flag('called') ?? basename(dirname(path)).toLowerCase();
        await saveSkill(name, await readFile(path, 'utf8'));
        profile.skills = [...new Set([...(profile.skills ?? []), name])];
        await saveProfile(profile);
      } else if (argv[1] === 'use' || argv[1] === 'skip') {
        profile.skills = argv[1] === 'use' ? [...new Set([...(profile.skills ?? []), argv[2]])] : (profile.skills ?? []).filter((s) => s !== argv[2]);
        await saveProfile(profile);
      } else if (argv[1] === 'remove') await removeSkill(argv[2]);
      return say((await localSkills()).map((s) => `${profile.skills?.includes(s.name) ? '[on] ' : '     '}${s.name}: ${s.description.slice(0, 90)}`).join('\n') || 'No skills yet.');
    }
    case 'teams':
      return say((await savedTeams()).map((t) => `${t.team}  ${t.name}${t.host ? '  (this laptop ran it)' : ''}`).join('\n') || 'No teams yet.');
    case 'host':
      if (!flag('remote')) throw new Error('Pass --remote <git url>, the repository everyone can push to. For this laptop only, use crew solo.');
      return teamConsole((o) => Team.host(o, { name: flag('name') ?? 'My team', remote: flag('remote'), relay: flag('relay'), online: has('online') }), profile, true);
    case 'solo':
      return teamConsole((o) => Team.host(o, { name: flag('name') ?? 'My project' }), profile, true);
    case 'join': {
      const link = argv[1]?.startsWith('forgecrew:') ? argv[1] : undefined;
      if (!link && !(flag('relay') && flag('team') && flag('pass'))) throw new Error('Pass an invite link, or --relay, --team and --pass.');
      return teamConsole((o) => Team.join(o, link ? { invite: link } : { relay: flag('relay')!, team: flag('team')!, passcode: flag('pass')! }), profile, has('auto-approve'));
    }
    case 'open': {
      const all = await savedTeams();
      const t = argv[1] && !argv[1].startsWith('--') ? all.find((x) => x.team.replace('-', '') === argv[1].toUpperCase().replace('-', '')) : all[0];
      if (!t) throw new Error('No such team on this laptop. "crew teams" lists them.');
      return teamConsole((o) => Team.open(o, t), profile, t.host || has('auto-approve'));
    }
    default:
      return say(HELP);
  }
}

main().catch((e) => {
  console.error(String((e as Error).message ?? e));
  process.exit(1);
});
