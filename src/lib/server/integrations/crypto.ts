import 'server-only';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * OAuth tokens are encrypted before they reach the database (AES-256-GCM). The key comes from
 * INTEGRATIONS_ENCRYPTION_KEY (any long random string; `openssl rand -base64 32`). Rotating the key means
 * every connection has to be reconnected.
 */
function key(): Buffer {
  const k = process.env.INTEGRATIONS_ENCRYPTION_KEY;
  if (!k || k.length < 32) throw new Error('INTEGRATIONS_ENCRYPTION_KEY is missing or shorter than 32 characters');
  return createHash('sha256').update(k).digest();
}

export const encryptionReady = () => (process.env.INTEGRATIONS_ENCRYPTION_KEY ?? '').length >= 32;

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}

export function decrypt(box: string): string {
  const [v, iv, tag, ct] = box.split(':');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('Unknown token format');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

/** PKCE (RFC 7636) and the OAuth state value. */
export function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}
export const randomState = () => randomBytes(24).toString('base64url');
