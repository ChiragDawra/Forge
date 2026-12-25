// Proof that a laptop is the laptop it says it is. Member ids are visible to the whole team, so an
// id alone must not be enough to act as its owner. Every laptop keeps an Ed25519 key in its profile
// and signs its introduction. The signature covers the number the relay gave this connection, so a
// recorded one is worthless on any other connection.
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, scryptSync, sign, verify, type KeyObject } from 'node:crypto';
import { PHONE_SCRYPT, phoneSalt, type PhoneAccess } from './phone.js';

/** A new secret key: "<private>.<public>", both base64url. */
export function newMemberKey(): string {
  const { d, x } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  return `${d}.${x}`;
}

/** What others may see. */
export const publicKeyOf = (key: string) => key.split('.')[1] ?? '';

export const helloText = (team: string, peer: string, who: string) => `forge-crew:hello:1:${team}:${peer}:${who}`;

function privateKey(key: string): KeyObject {
  const [d, x] = key.split('.');
  return createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d, x }, format: 'jwk' });
}

export const signText = (key: string, text: string) => sign(null, Buffer.from(text), privateKey(key)).toString('base64url');

export function checkText(pub: unknown, text: string, sig: unknown): boolean {
  if (typeof pub !== 'string' || typeof sig !== 'string') return false;
  try {
    return verify(null, Buffer.from(text), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: pub }, format: 'jwk' }), Buffer.from(sig, 'base64url'));
  } catch {
    return false; // not a key at all
  }
}

/* ------------------------------------------------------------------ signing in with a password */

/** Ed25519 private keys in PKCS#8 are this prefix and the 32 bytes of the seed. */
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');

/** The phone makes the same key from the same password (src/web/crypto.ts), so no server has to know it. */
export function phoneKey(member: string, password: string): string {
  const seed = scryptSync(password.normalize('NFKC'), phoneSalt(member), 32, { ...PHONE_SCRYPT, maxmem: 128 * 1024 * 1024 });
  const { d, x } = createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: 'der', type: 'pkcs8' }).export({ format: 'jwk' });
  return `${d}.${x}`;
}

/** What a laptop keeps about the password: enough to check it, not the password. */
export const phoneAccess = (member: string, password: string): PhoneAccess => ({ id: randomBytes(6).toString('hex'), pub: publicKeyOf(phoneKey(member, password)) });
