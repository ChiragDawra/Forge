// Skills: folders with a SKILL.md that tells an agent how to do one kind of work.
// Every provider can use them, because workers open them through the crew tools.
//   ~/.forge-crew/skills/<name>/SKILL.md   added in the app
//   ~/.claude/skills/<name>/SKILL.md       already on this laptop (read only)
//   .crew/skills/<name>/SKILL.md           shared with the team, in the repository
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { crewHome } from './connectors.js';

export interface SkillInfo {
  name: string;
  description: string;
  source: 'app' | 'claude' | 'team';
  path: string;
}

export const MAX_SKILL = 64 * 1024;
export const validSkillName = (n: string) => /^[a-z0-9][a-z0-9-]{0,48}$/.test(n);
export const TEAM_SKILLS = '.crew/skills';

/** The description from the front matter, or the first line of text. */
export function skillDescription(md: string): string {
  const front = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (front) {
    const lines = front[1].split(/\r?\n/);
    const i = lines.findIndex((l) => /^description\s*:/.test(l));
    if (i >= 0) {
      let v = lines[i].replace(/^description\s*:\s*/, '').trim();
      if (/^[>|][+-]?$/.test(v) || !v) {
        const rest: string[] = [];
        for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]); j++) rest.push(lines[j].trim());
        v = rest.join(' ');
      }
      return v.replace(/^["']|["']$/g, '').slice(0, 400);
    }
  }
  const body = md.replace(/^---[\s\S]*?\n---/, '');
  return (body.split('\n').find((l) => l.trim() && !l.startsWith('#')) ?? '').trim().slice(0, 200);
}

async function scan(dir: string, source: SkillInfo['source']): Promise<SkillInfo[]> {
  if (!existsSync(dir)) return [];
  const out: SkillInfo[] = [];
  for (const name of (await readdir(dir)).sort()) {
    const path = join(dir, name, 'SKILL.md');
    if (!validSkillName(name) || !existsSync(path)) continue;
    try {
      out.push({ name, description: skillDescription(await readFile(path, 'utf8')), source, path });
    } catch {
      /* unreadable: leave it out */
    }
  }
  return out;
}

export const appSkillsDir = () => join(crewHome(), 'skills');

/** Skills on this laptop. One added in the app wins over one with the same name elsewhere. */
export async function localSkills(): Promise<SkillInfo[]> {
  const app = await scan(appSkillsDir(), 'app');
  const claude = await scan(join(homedir(), '.claude', 'skills'), 'claude');
  return [...app, ...claude.filter((c) => !app.some((a) => a.name === c.name))];
}

export const teamSkills = (repo: string) => scan(join(repo, TEAM_SKILLS), 'team');

export async function saveSkill(name: string, content: string): Promise<void> {
  if (!validSkillName(name)) throw new Error('Skill names use lowercase letters, digits and dashes.');
  if (Buffer.byteLength(content) > MAX_SKILL) throw new Error('A skill can be at most 64 KB.');
  await mkdir(join(appSkillsDir(), name), { recursive: true });
  await writeFile(join(appSkillsDir(), name, 'SKILL.md'), content);
}

export async function removeSkill(name: string): Promise<void> {
  if (!validSkillName(name)) throw new Error('Not a skill name.');
  await rm(join(appSkillsDir(), name), { recursive: true, force: true });
}
