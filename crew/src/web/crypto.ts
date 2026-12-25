// The browser's half of the encryption in src/core/protocol.ts and src/core/identity.ts. The page also
// has to work on http:// addresses in the local network, where browsers offer no crypto.subtle, so it
// uses the noble libraries. test/phone.test.ts checks both halves against each other.
import { gcm } from '@noble/ciphers/aes.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { authSalt, encSalt, PHONE_SCRYPT, phoneSalt, TEAM_SCRYPT } from '../core/phone.js';

const utf8 = new TextEncoder();
const text = new TextDecoder();

export function toBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(s: string): Uint8Array {
  const raw = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export const toBase64Url = (b: Uint8Array) => toBase64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/* ------------------------------------------------------------------ the team's room */

export interface RoomKeys {
  auth: string;
  enc: Uint8Array;
}

export async function roomKeys(team: string, pass: string): Promise<RoomKeys> {
  const opts = { ...TEAM_SCRYPT, dkLen: 32 };
  const auth = await scryptAsync(pass, authSalt(team), opts);
  const enc = await scryptAsync(pass, encSalt(team), opts);
  return { auth: toBase64Url(auth), enc };
}

/** Laptops put the tag before the text, noble puts it behind. */
export function seal(key: Uint8Array, value: unknown): string {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = gcm(key, iv).encrypt(utf8.encode(JSON.stringify(value)));
  const body = sealed.length - 16;
  const out = new Uint8Array(12 + sealed.length);
  out.set(iv);
  out.set(sealed.subarray(body), 12);
  out.set(sealed.subarray(0, body), 28);
  return toBase64(out);
}

export function open<T>(key: Uint8Array, data: string): T {
  const raw = fromBase64(data);
  if (raw.length < 28) throw new Error('Message is too short');
  const sealed = new Uint8Array(raw.length - 12);
  sealed.set(raw.subarray(28));
  sealed.set(raw.subarray(12, 28), raw.length - 28);
  return JSON.parse(text.decode(gcm(key, raw.subarray(0, 12)).decrypt(sealed))) as T;
}

/* ------------------------------------------------------------------ signing in */

export interface SignKey {
  secret: Uint8Array;
  pub: string;
}

const keyOf = (secret: Uint8Array): SignKey => ({ secret, pub: toBase64Url(ed25519.getPublicKey(secret)) });

/** This phone's own key. */
export const newDevice = () => keyOf(crypto.getRandomValues(new Uint8Array(32)));
export const deviceFrom = (secret: string) => keyOf(fromBase64(secret));

export const passwordKey = async (member: string, password: string) => keyOf(await scryptAsync(password.normalize('NFKC'), phoneSalt(member), { ...PHONE_SCRYPT, dkLen: 32 }));

export const sign = (key: SignKey, what: string) => toBase64Url(ed25519.sign(utf8.encode(what), key.secret));
