/**
 * Passwords, PINs, API keys and codes are encrypted in the browser, on top of
 * https. The server makes a new key pair for every form and uses it once, so a
 * copied request cannot be sent again, and nothing between the two can read it.
 * The browser side is src/services/sealForm.ts.
 */
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const VALID_MS = 2 * 60 * 1000;
const MAX_WAITING = 2_000;
const INFO = Buffer.from('pie-trader-form-v1');

/** Kept in memory only. A restart just means the browser asks for a new one. */
const waiting = new Map<string, { private: crypto.ECDH; expiresAt: number }>();

export function newFormKey(): { id: string; key: string } {
  const now = Date.now();
  for (const [id, entry] of waiting) {
    if (entry.expiresAt > now && waiting.size < MAX_WAITING) break; // Oldest first.
    waiting.delete(id);
  }
  const pair = crypto.createECDH('prime256v1');
  const key = pair.generateKeys('base64url');
  const id = crypto.randomUUID();
  waiting.set(id, { private: pair, expiresAt: now + VALID_MS });
  return { id, key };
}

/** The form's fields, or null if the key was used, is too old, or the text was changed. */
export function openForm(sealed: unknown): Record<string, unknown> | null {
  const { id, key, iv, data } = (sealed ?? {}) as Record<string, unknown>;
  if (![id, key, iv, data].every((part) => typeof part === 'string')) return null;
  const entry = waiting.get(id as string);
  waiting.delete(id as string);
  if (!entry || entry.expiresAt < Date.now()) return null;
  try {
    const shared = entry.private.computeSecret(key as string, 'base64url');
    const secret = Buffer.from(crypto.hkdfSync('sha256', shared, id as string, INFO, 32));
    const bytes = Buffer.from(data as string, 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', secret, Buffer.from(iv as string, 'base64url')).setAuthTag(bytes.subarray(-16));
    const text = Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]).toString('utf8');
    const fields: unknown = JSON.parse(text);
    return fields && typeof fields === 'object' && !Array.isArray(fields) ? (fields as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** For routes that carry a secret: an unencrypted form is refused. */
export function sealedOnly(req: Request, res: Response, next: NextFunction): void {
  const fields = openForm(req.body?.sealed);
  if (!fields) {
    res.status(400).json({ error: 'This form could not be read securely. Please send it again.' });
    return;
  }
  req.body = fields;
  next();
}
