// Recognise "you have hit your usage limit" in any CLI's output, and when it ends.

/** Words CLIs use when a plan's usage limit or a rate limit is hit. */
export const LIMIT_PATTERN = /usage limit|rate limit|rate-limit|ratelimit|quota|limit reached|limit exceeded|hit your (?:\w+ )?limit|too many requests|\b429\b|out of credits|insufficient credits|resource.?exhausted|try again later/i;

export const DEFAULT_REST_MS = 30 * 60_000;
const MIN_REST_MS = 60_000;
const MAX_REST_MS = 7 * 24 * 3600_000;

const clampRest = (until: number, now: number) => Math.min(now + MAX_REST_MS, Math.max(now + MIN_REST_MS, until));

/**
 * When the limit ends, as epoch ms. Understands "resets at 9pm", "resets 21:30",
 * "try again in 2h 15m", "in 35 minutes" and unix times. Falls back to 30 minutes.
 */
export function parseReset(text: string, now = Date.now()): number {
  const unix = text.match(/\b(1[6-9]\d{8}|[2-3]\d{9})(\d{3})?\b/);
  if (unix) {
    const t = Number(unix[1]) * 1000;
    if (t > now && t < now + MAX_REST_MS) return clampRest(t, now);
  }
  const rel = text.match(/\bin\s+((?:\d+(?:\.\d+)?\s*(?:d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)\b[\s,]*(?:and\s+)?)+)/i);
  if (rel) {
    let ms = 0;
    for (const m of rel[1].matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi)) ms += Number(m[1]) * { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 }[m[2].toLowerCase() as 'd' | 'h' | 'm' | 's'];
    if (ms > 0) return clampRest(now + ms, now);
  }
  const clock = text.match(/resets?(?:\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b/i) ?? text.match(/resets?(?:\s+at)?\s+(\d{1,2}):(\d{2})\b/i);
  if (clock) {
    let h = Number(clock[1]);
    const half = clock[3]?.toLowerCase();
    if (half === 'p' && h < 12) h += 12;
    if (half === 'a' && h === 12) h = 0;
    if (h < 24) {
      const d = new Date(now);
      d.setHours(h, Number(clock[2] ?? 0), 0, 0);
      if (d.getTime() <= now) d.setDate(d.getDate() + 1);
      return clampRest(d.getTime(), now);
    }
  }
  return now + DEFAULT_REST_MS;
}
