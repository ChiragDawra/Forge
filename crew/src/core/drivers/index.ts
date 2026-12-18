import type { ProviderId, ProviderInfo } from '../protocol.js';
import { antigravity } from './antigravity.js';
import { claude } from './claude.js';
import { codex } from './codex.js';
import { mock } from './mock.js';
import { opencode } from './opencode.js';
import type { Driver } from './types.js';

export const drivers: Record<ProviderId, Driver> = { claude, antigravity, codex, opencode, mock };

export function getDriver(id: ProviderId): Driver {
  const d = drivers[id];
  if (!d) throw new Error(`Unknown provider ${id}`);
  return d;
}

/** Which real CLIs are installed on this laptop. The mock is only included when asked. */
export async function detectProviders(includeMock = false, models: Partial<Record<ProviderId, string>> = {}): Promise<ProviderInfo[]> {
  const ids: ProviderId[] = ['claude', 'antigravity', 'codex', 'opencode'];
  if (includeMock) ids.push('mock');
  const found = await Promise.all(ids.map(async (id) => ({ id, version: await drivers[id].detect() })));
  return found.filter((f) => f.version).map((f) => ({ id: f.id, version: f.version as string, ...(models[f.id] ? { model: models[f.id] } : {}) }));
}

export type { Driver } from './types.js';
