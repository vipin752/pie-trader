/** Encrypts a form for PIE Trader's server only. The other side is server/auth/sealedForm.ts. */
const INFO = new TextEncoder().encode('pie-trader-form-v1');
const toText = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const toBytes = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export async function sealForm(fields: Record<string, unknown>): Promise<{ sealed: Record<string, string> }> {
  // Browsers offer encryption only on https and on localhost.
  if (!globalThis.crypto?.subtle) throw new Error('Open PIE Trader over https, or on localhost. This address is not secure enough for a password.');
  const resp = await fetch('/api/form-key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (!resp.ok) throw new Error('A secure connection could not be prepared. Try again.');
  const { id, key } = (await resp.json()) as { id: string; key: string };
  const curve = { name: 'ECDH', namedCurve: 'P-256' };
  const theirs = await crypto.subtle.importKey('raw', toBytes(key), curve, false, []);
  const mine = await crypto.subtle.generateKey(curve, false, ['deriveBits']);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, mine.privateKey, 256);
  const base = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const secret = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode(id), info: INFO }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, secret, new TextEncoder().encode(JSON.stringify(fields)));
  return { sealed: { id, key: toText(await crypto.subtle.exportKey('raw', mine.publicKey)), iv: toText(iv), data: toText(data) } };
}
