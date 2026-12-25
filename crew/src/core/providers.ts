// Names of the AI tools. Kept apart from protocol.ts so the window can use them without Node.
export const PROVIDER_IDS = ['claude', 'codex', 'antigravity', 'gemini', 'opencode', 'custom', 'mock'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

/** Most workers one laptop may have, hired ones included. */
export const MAX_WORKERS = 15;

/** How hard a model may think, from least to most. Each tool and model knows only some of these. */
const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
export const sortEfforts = (list: string[]) => [...list].sort((a, b) => (EFFORT_ORDER.indexOf(a) + 99) % 99 - ((EFFORT_ORDER.indexOf(b) + 99) % 99));

/** What can be picked for one model. "*" stands for every model of that tool. */
export const effortsFor = (p: { efforts?: Record<string, string[]> } | undefined, model?: string): string[] => p?.efforts?.[model ?? ''] ?? p?.efforts?.['*'] ?? [];

export const PROVIDER_NAMES: Record<ProviderId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  custom: 'Custom command',
  mock: 'Practice agent',
};
