/** Encrypts broker tokens before they are stored (AES-256-GCM). */
import crypto from 'node:crypto';

function key(): Buffer | null {
  const hex = process.env.PIE_VAULT_KEY?.trim() ?? '';
  return /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, 'hex') : null;
}

export const isVaultReady = () => key() !== null;

/** `owner` is sealed in too: a token copied to another user's record will not open. */
export function seal(plain: string, owner: string): string {
  const secret = key();
  if (!secret) throw new Error('PIE_VAULT_KEY is not set');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secret, iv).setAAD(Buffer.from(owner));
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((part) => part.toString('base64url')).join('.');
}

/** Returns null if the key changed, or the record was altered or moved. */
export function open(sealed: string, owner: string): string | null {
  const secret = key();
  const [iv, tag, body] = sealed.split('.').map((part) => Buffer.from(part, 'base64url'));
  if (!secret || !iv || !body || tag?.length !== 16) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', secret, iv).setAAD(Buffer.from(owner)).setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
