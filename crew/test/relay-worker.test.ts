// The Cloudflare Worker, running on this computer. Started by relay-worker/test.mjs.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PAGE_HEADERS } from '../src/core/phone.js';
import { Team } from '../src/core/team.js';
import { checkout, makeRemote, MOCK, profile, task, tmp, waitFor } from './helpers.js';
import { relayContract } from './relay-contract.js';

const url = process.env.CREW_WORKER_URL ?? '';

describe.skipIf(!url)('the relay on Cloudflare', () => {
  relayContract({ url: () => url, strict: () => url, quick: () => url });

  it('serves the phone page with strict rules for the browser', async () => {
    const r = await fetch(url.replace('ws', 'http'));
    const html = await r.text();
    expect(html).toContain('<title>Forge Crew</title>');
    for (const [k, v] of Object.entries(PAGE_HEADERS)) expect(r.headers.get(k)).toBe(v);
    const script = await fetch(new URL(html.match(/src="(\/assets\/[^"]+)"/)![1], url.replace('ws', 'http')));
    expect(script.headers.get('content-type')).toContain('javascript');
    expect(script.headers.get('cache-control')).toContain('immutable');
    expect((await fetch(`${url.replace('ws', 'http')}/nothing-here`)).status).toBe(404);
  });

  it('carries a whole team, and the main role moves on the same relay', async () => {
    const { root, remote } = makeRemote();
    const options = (name: string) => ({ profile: profile(name), providers: MOCK, approve: async () => true, home: tmp(`home-${name}-`), timings: { checkMs: 250, pollMs: 100, graceMs: 300, stepMs: 700, challengeMs: 900 }, hub: { graceMs: 600, retryMs: 100 }, saveMs: 200, boxMs: 50 });
    const asha = await Team.host(options('Asha'), { name: 'Shop', remote, relay: url });
    const ben = await Team.join(options('Ben'), { invite: asha.invite() });
    try {
      await asha.hub!.run({ contracts: 'c', tasks: [task('a', ['a.js']), task('b', ['b.js'])] });
      await waitFor(() => asha.hub!.phase === 'finished', 20_000);
      // Equal laptops share the work.
      expect(new Set(asha.hub!.tasks.map((t) => t.assignee)).size).toBe(2);
      asha.cut();
      await waitFor(() => !!ben.hub && ben.agent.connected, 15_000, 'Ben to take over');
      // Asha may be gone before telling that all is done. Ben finds out by itself.
      await waitFor(() => ben.hub!.phase === 'finished', 15_000, 'Ben to see the end');
      await ben.hub!.run({ contracts: 'c', tasks: [task('c', ['c.js'])] });
      await waitFor(() => ben.hub!.phase === 'finished', 20_000);
      const dir = checkout(root, remote);
      expect(['a.js', 'b.js', 'c.js'].map((f) => existsSync(join(dir, f)))).toEqual([true, true, true]);
    } finally {
      await ben.close();
      await asha.close();
    }
  });
});
