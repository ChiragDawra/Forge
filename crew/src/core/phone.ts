// What the phone page and the laptops have to agree on. Nothing from Node in here: the browser
// loads this file too.
//
// How a phone signs in. The link gives it the address, the team code and the passcode, which open
// the team's encrypted room. That alone lets it do nothing. The person then types their own
// password; the phone turns it into a key and signs the number the relay gave this connection.
// Their laptop told the main laptop the matching public key, so the password itself never travels.
// After that the phone uses a random key of its own, which a new main laptop knows as well.

/* ------------------------------------------------------------------ codes, links, addresses */

export function normalizeTeamCode(code: string): string {
  const c = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : code.toUpperCase();
}

/**
 * Invite link: forgecrew://join?relay=<ws url>&team=<code>[&pass=<passcode>][&also=<ws url>...]
 * The passcode is optional in the link so an owner can share code and passcode separately.
 */
export function makeInvite(relay: string, team: string, passcode?: string, also: string[] = []): string {
  const q = new URLSearchParams({ relay, team: normalizeTeamCode(team) });
  if (passcode) q.set('pass', passcode);
  // Other ways to the same team. Versions before 0.1.3 only know `relay`.
  for (const url of new Set(also)) if (url !== relay) q.append('also', url);
  return `forgecrew://join?${q.toString()}`;
}

export interface PhoneLink {
  relay: string;
  team: string;
  pass: string;
  /** Member id or name of whoever signs in. */
  who: string;
}

const trim = (url: string) => url.trim().replace(/\/+$/, '');

/** The page that a relay serves: the same address, seen by a browser. */
export const pageOf = (relay: string) => trim(relay).replace(/^ws/, 'http');

/** "example.com", "https://example.com/" and "wss://example.com" all mean the same relay. */
export function relayOf(address: string, secure = true): string {
  const a = trim(address);
  if (/^wss?:\/\//.test(a)) return a;
  if (/^https?:\/\//.test(a)) return a.replace(/^http/, 'ws');
  const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a);
  return `${local && !secure ? 'ws' : 'wss'}://${a}`;
}

/**
 * The website with this page (see vercel.json and SHARING.md), or ''. Its address never changes. Teams that are online use
 * it, so a phone stays signed in when the team gets a new address. A plain ws:// address in the local
 * network cannot be reached from an https website; there the main laptop serves the page itself.
 * Only write an address here that is yours: the links to it hold the passcode of the team. If you build your own
 * version of the app, put your own address here, or ''.
 */
export const WEBSITE: string = 'https://forge-ebon-eta.vercel.app';

/** Everything after # stays in the browser: it is never sent to a server and never logged there. */
export function phoneUrl(l: PhoneLink, site = ''): string {
  const { relay, team, pass, who } = l;
  if (site && relay.startsWith('wss:')) return `${trim(site)}/#${new URLSearchParams({ relay, team, pass, who })}`;
  return `${pageOf(relay)}/#${new URLSearchParams({ team, pass, who })}`;
}

export function readPhoneUrl(hash: string): Partial<PhoneLink> {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const get = (k: string) => q.get(k) || undefined;
  return { relay: get('relay'), team: get('team'), pass: get('pass'), who: get('who') };
}

/* ------------------------------------------------------------------ keys */

export const TEAM_SCRYPT = { N: 1 << 14, r: 8, p: 1 };
export const authSalt = (team: string) => `forge-crew:auth:${normalizeTeamCode(team)}`;
export const encSalt = (team: string) => `forge-crew:enc:${normalizeTeamCode(team)}`;

export const PHONE_SCRYPT = { N: 1 << 15, r: 8, p: 1 };
export const phoneSalt = (member: string) => `forge-crew:phone:${member}`;
export const MIN_PASSWORD = 8;

/** What is signed. It holds the connection's number, so a recorded sign-in works nowhere else. */
export const phoneText = (team: string, peer: string, member: string, device: string) => `forge-crew:phone:1:${team}:${peer}:${member}:${device}`;

/**
 * Sent with the page by every server that has it; vercel.json repeats them for a website. `connect-src` is open for wss because the page
 * may be on another address than the relay; everything else has to come from the page's own address.
 */
export const PAGE_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; manifest-src 'self'; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

/* ------------------------------------------------------------------ what is stored */

/** Kept in the profile of the laptop. `id` changes with every new password. */
export interface PhoneAccess {
  id: string;
  pub: string;
}

/** A phone that signed in, as every laptop knows it. */
export interface PhoneInfo {
  /** Public half of the phone's own key. */
  pub: string;
  member: string;
  name: string;
  /** The password it signed in with. When that changes, the phone is out. */
  set: string;
  at: number;
}

/** Per person. The oldest one is signed out when a new one comes. */
export const MAX_PHONES = 5;

/* ------------------------------------------------------------------ messages */

/** Phone to main laptop. */
export type PhoneToHub =
  | { type: 'phone-find'; who: string }
  | { type: 'phone-login'; member: string; device: string; name: string; by: 'password' | 'device'; sig: string }
  | { type: 'phone-call'; id: string; method: string; args: unknown[] };

export type PhoneOut = 'unknown' | 'off' | 'password' | 'locked' | 'signed-out';

/** News from a person's own laptop for their phones. */
export type PhoneNews =
  | { type: 'boot'; boot: unknown }
  | { type: 'asks'; asks: unknown[] }
  | { type: 'laptop'; problem?: string; practice: boolean; solo: boolean };

/** What a phone may ask its person's laptop. Commands and messages are handled by the main laptop itself. */
export const PHONE_METHODS = ['boot', 'detect', 'saveProfile', 'answer', 'stopTask', 'goOnline', 'checkAgain', 'skills', 'saveSkill', 'removeSkill', 'shareSkill'] as const;
export type PhoneMethod = (typeof PHONE_METHODS)[number];

/**
 * Settings a phone may change. The rest decides what may run on the laptop at all, so somebody who
 * finds an unlocked phone must not be able to change it.
 */
export const PHONE_SETTINGS = ['name', 'workers', 'maxWorkers', 'hiring', 'off', 'models', 'efforts', 'skills', 'caps'] as const;
