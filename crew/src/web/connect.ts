// Runs before the window's code and puts the phone's connection where the desktop app puts its own
// (window.crew), so every screen works the same in both.
import { readPhoneUrl, relayOf, type PhoneLink } from '../core/phone.js';
import { Remote, type Saved } from './remote.js';

const SAVED = 'crew-phone';
const LINK = 'crew-link';

function read<T>(from: Storage, key: string): T | null {
  try {
    return JSON.parse(from.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

/** "iPhone, Safari": how the list on the laptop names this phone. */
export function deviceName(ua: string): string {
  const on = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Browser';
  const by = /Edg/.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
  return by ? `${on}, ${by}` : on;
}

/** A page that came over https may only talk to wss:// addresses. */
export const secure = location.protocol === 'https:';

let stay = true;
/** Keep the sign-in after the browser is closed, or only as long as this tab. */
export const staySignedIn = (v: boolean) => void (stay = v);

export const remote = new Remote({
  device: deviceName(navigator.userAgent),
  keep: (s) => {
    localStorage.removeItem(SAVED);
    sessionStorage.removeItem(SAVED);
    if (!s) return;
    (stay ? localStorage : sessionStorage).setItem(SAVED, JSON.stringify(s));
    sessionStorage.removeItem(LINK);
  },
  openLink: (url) => void window.open(url, '_blank', 'noopener'),
});
(window as unknown as { crew: Remote }).crew = remote;

/* ------------------------------------------------------------------ the link or QR code */

const fresh = readPhoneUrl(location.hash);
if (fresh.team) {
  // The passcode should not stay in the address bar and in the history.
  sessionStorage.setItem(LINK, JSON.stringify(fresh));
  history.replaceState(null, '', location.pathname);
}
export const link: Partial<PhoneLink> = fresh.team ? fresh : (read<Partial<PhoneLink>>(sessionStorage, LINK) ?? {});

/** The relay this page came from, if one served it. */
export const home: Promise<string | undefined> = fetch('/relay', { cache: 'no-store' })
  .then((r) => (r.ok ? r.text() : ''))
  .then((t) => (t.startsWith('forge-crew relay ok') ? relayOf(location.origin) : undefined))
  .catch(() => undefined);

/* ------------------------------------------------------------------ coming back */

const inTab = read<Saved>(sessionStorage, SAVED);
const saved = inTab ?? read<Saved>(localStorage, SAVED);
if (inTab) stay = false;

const same = !link.team || (link.team === saved?.team && (!link.who || link.who.toLowerCase() === saved.who.toLowerCase()));
/** This phone is known already. A new link to the same team only brings the new address. */
export const returning = !!saved && same;
if (saved && same) void home.then((at) => remote.resume({ ...saved, relay: link.relay ?? (link.team ? at : undefined) ?? saved.relay, pass: link.pass ?? saved.pass }));

addEventListener('hashchange', () => readPhoneUrl(location.hash).team && location.reload());
addEventListener('online', () => remote.wake());
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && remote.wake());
