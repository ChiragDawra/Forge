import type { Profile } from '../connectors.js';
import type { ProviderId, ProviderInfo } from '../protocol.js';
import { antigravity } from './antigravity.js';
import { claude } from './claude.js';
import { codex } from './codex.js';
import { custom, splitCommand } from './custom.js';
import { gemini } from './gemini.js';
import { mock } from './mock.js';
import { opencode } from './opencode.js';
import type { Driver } from './types.js';

export const drivers: Record<ProviderId, Driver> = { claude, codex, antigravity, gemini, opencode, custom, mock };

export function getDriver(id: ProviderId): Driver {
  const d = drivers[id];
  if (!d) throw new Error(`Unknown provider ${id}`);
  return d;
}

/** Tools found here, with the models and the own command a person chose. */
export function withChoices(found: ProviderInfo[], models: Partial<Record<ProviderId, string>> = {}, customCommand?: string): ProviderInfo[] {
  const out: ProviderInfo[] = found.filter((f) => f.id !== 'custom').map(({ model: _, ...f }) => ({ ...f, ...(models[f.id] ? { model: models[f.id] } : {}) }));
  if (customCommand?.trim()) out.push({ id: 'custom', version: splitCommand(customCommand)[0], ...(models.custom ? { model: models.custom } : {}) });
  return out;
}

/** Which CLIs are on this laptop. The practice agent is only included when asked. */
export async function detectProviders(includeMock = false, models: Partial<Record<ProviderId, string>> = {}, customCommand?: string, withModels = false): Promise<ProviderInfo[]> {
  const ids: ProviderId[] = ['claude', 'codex', 'antigravity', 'gemini', 'opencode'];
  if (includeMock) ids.push('mock');
  const found = await Promise.all(
    ids.map(async (id): Promise<ProviderInfo | null> => {
      const version = await drivers[id].detect().catch(() => null);
      if (!version) return null;
      const c = withModels ? await drivers[id].choices?.().catch(() => undefined) : undefined;
      return { id, version, ...(c?.models.length ? { models: c.models } : {}), ...(c?.efforts && Object.keys(c.efforts).length ? { efforts: c.efforts } : {}) };
    }),
  );
  return withChoices(found.filter((f): f is ProviderInfo => !!f), models, customCommand);
}

export const detectForProfile = async (p: Profile, includeMock = false) => (await detectProviders(includeMock, p.models, p.customCommand, true)).filter((x) => !p.off?.includes(x.id));

export type { Driver } from './types.js';
