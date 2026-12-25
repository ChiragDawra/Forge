// The sizes people really use: a full team of 15 laptops, and one laptop with 15 workers.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Agent } from '../src/core/agent.js';
import { checkout, finished, setup, task, waitFor } from './helpers.js';

const NAMES = ['Asha', 'Ben', 'Chen', 'Dia', 'Emi', 'Finn', 'Gita', 'Hugo', 'Ines', 'Jon', 'Kira', 'Leo', 'Mina', 'Noor', 'Omar'];

async function run(laptops: number, workers: number, tasks: number) {
  const s = await setup();
  const team: Agent[] = [];
  for (const name of NAMES.slice(0, laptops))
    team.push(await s.laptop(name, { maxWorkers: workers, workers: Array.from({ length: workers }, (_, i) => ({ id: `w${i}`, name: '', provider: 'mock' as const })) }));
  const all = s.hub.state().members.flatMap((m) => m.workers.map((w) => `${m.name}/${w.name}`));
  const busy = new Set<string>();
  const look = setInterval(() => s.hub.tasks.forEach((t) => t.state === 'running' && t.worker && busy.add(t.worker)), 20);

  const parts = Array.from({ length: tasks }, (_, i) => task(`t${i}`, [`src/part${i}/**`]));
  const end = finished(s.hub);
  await s.hub.run({ contracts: 'Each part has its own folder.', tasks: [...parts, task('last', ['**'], { dependsOn: parts.map((t) => t.id) })] });
  await end;
  clearInterval(look);

  expect(s.hub.tasks.filter((t) => t.state !== 'merged')).toEqual([]);
  expect(readdirSync(join(checkout(s.root, s.remote), 'src'))).toHaveLength(tasks);
  await waitFor(() => new Set(team.map((a) => a.brief.text)).size === 1);
  // What every laptop gets after each change has to stay small.
  expect(JSON.stringify(s.hub.state()).length).toBeLessThan(200_000);
  await s.close();
  return { all, busy: busy.size };
}

describe('real sizes', () => {
  it('15 laptops with 2 workers each finish 30 tasks together', async () => {
    const { all, busy } = await run(15, 2, 30);
    expect(new Set(all).size).toBe(30);
    expect(busy).toBeGreaterThanOrEqual(15);
  }, 90_000);

  it('one laptop with 15 workers uses them all', async () => {
    const { all, busy } = await run(1, 15, 20);
    expect(new Set(all).size).toBe(15);
    expect(busy).toBeGreaterThanOrEqual(12);
  }, 90_000);
});
