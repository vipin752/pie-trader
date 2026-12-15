/**
 * Razorpay Orders API. Switched off until PIE_PAYMENTS_ENABLED=true: with the
 * flag off, nothing here is called and no key is needed.
 */
import crypto from 'node:crypto';

const apiUrl = () => (process.env.RAZORPAY_API_URL?.trim() || 'https://api.razorpay.com/v1').replace(/\/$/, '');
const keyId = () => process.env.RAZORPAY_KEY_ID?.trim() ?? '';
const keySecret = () => process.env.RAZORPAY_KEY_SECRET?.trim() ?? '';
const webhookSecret = () => process.env.RAZORPAY_WEBHOOK_SECRET?.trim() ?? '';

export function paymentsEnabled(): boolean {
  return process.env.PIE_PAYMENTS_ENABLED?.trim() === 'true' && Boolean(keyId() && keySecret());
}

export function publicKeyId(): string {
  return keyId();
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const resp = await fetch(`${apiUrl()}${path}`, {
    ...init,
    headers: {
      Authorization: `Basic ${Buffer.from(`${keyId()}:${keySecret()}`).toString('base64')}`,
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) throw new Error(`Razorpay answered HTTP ${resp.status}`);
  return (await resp.json()) as T;
}

export function createOrder(amountPaise: number, receipt: string): Promise<{ id: string }> {
  return call('/orders', { method: 'POST', body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt }) });
}

export interface RazorpayPayment {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
}

export function fetchPayment(paymentId: string): Promise<RazorpayPayment> {
  return call(`/payments/${encodeURIComponent(paymentId)}`);
}

function signatureMatches(payload: string | Buffer, signature: unknown, secret: string): boolean {
  if (!secret || typeof signature !== 'string') return false;
  const expected = Buffer.from(crypto.createHmac('sha256', secret).update(payload).digest('hex'));
  const given = Buffer.from(signature);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

export function checkoutSignatureMatches(orderId: string, paymentId: string, signature: unknown): boolean {
  return signatureMatches(`${orderId}|${paymentId}`, signature, keySecret());
}

export function webhookSignatureMatches(rawBody: Buffer | undefined, signature: unknown): boolean {
  return Boolean(rawBody) && signatureMatches(rawBody!, signature, webhookSecret());
}
