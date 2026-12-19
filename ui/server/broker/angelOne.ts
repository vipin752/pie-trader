/**
 * The owner's own Angel One account, reached through backend/pietrader-gateway.
 * Its client code, PIN and API key are sealed in PostgreSQL (savedLogin.ts) and
 * go to the gateway for one login. Orders by hand are in manualOrders.ts.
 */
import type { IndexSymbol } from '../../src/types/pie';
import { mask, openLogin } from './savedLogin';

export const gatewayUrl = () => (process.env.PIE_GATEWAY_URL?.trim() || 'http://localhost:8080').replace(/\/$/, '');

// Names and tokens as in Angel One's contract list. SENSEX trades on BSE.
const INDICES: { index: IndexSymbol; symbol: string; token: string; exchange?: 'BSE' }[] = [
  { index: 'NIFTY 50', symbol: 'Nifty 50', token: '26000' },
  { index: 'BANKNIFTY', symbol: 'Nifty Bank', token: '26009' },
  { index: 'FINNIFTY', symbol: 'Nifty Fin Service', token: '26037' },
  { index: 'MIDCPNIFTY', symbol: 'NIFTY MID SELECT', token: '26074' },
  { index: 'SENSEX', symbol: 'SENSEX', token: '99919000', exchange: 'BSE' },
];
const CACHE_MS = 3_000;

export class GatewayError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message);
  }
}

export async function gateway(path: string, token: string, init: RequestInit = {}, timeoutMs = 8_000): Promise<Record<string, unknown>> {
  let resp: Response;
  try {
    resp = await fetch(`${gatewayUrl()}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new GatewayError(502, 'The Java gateway is not running or not reachable.');
  }
  const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (resp.status === 401 || resp.status === 403) {
    throw new GatewayError(502, `The Java gateway refused this login (HTTP ${resp.status}). Check its JWT_ISSUER_URI and your roles.`);
  }
  if (!resp.ok) {
    throw new GatewayError(502, typeof body.error === 'string' ? body.error.slice(0, 200) : `The Java gateway answered HTTP ${resp.status}.`);
  }
  return body;
}

export async function brokerStatus(token: string): Promise<{ connected: boolean; clientId: string; endedAt: number | null }> {
  const body = await gateway('/api/broker/status', token);
  const clientId = typeof body.clientId === 'string' && body.clientId !== 'NA' ? mask(body.clientId) : '';
  return { connected: body.connected === true, clientId, endedAt: typeof body.endedAt === 'number' ? body.endedAt : null };
}

export async function brokerLogin(token: string, email: string, totp: unknown): Promise<void> {
  if (typeof totp !== 'string' || !/^\d{6}$/.test(totp)) {
    throw new GatewayError(400, 'Enter the 6-digit code from your authenticator app.');
  }
  // Logging in also looks up prices and opens the data stream.
  await gateway('/api/broker/login', token, { method: 'POST', body: JSON.stringify({ ...(await openLogin(email)), totp }) }, 45_000);
  cache = null;
}

export interface LivePrices {
  /** `close` is yesterday's, so that the day's change can be shown. */
  prices: { index: IndexSymbol; price: number | null; close: number | null }[];
  fetchedAt: number;
}

let cache: { value: Promise<LivePrices>; at: number } | null = null;

/** Shared for a few seconds, so open tabs do not use up the broker's rate limit. */
export function livePrices(token: string): Promise<LivePrices> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const value = loadPrices(token);
  const entry = { value, at: Date.now() };
  cache = entry;
  value.catch(() => {
    if (cache === entry) cache = null;
  });
  return value;
}

async function loadPrices(token: string): Promise<LivePrices> {
  const prices = await Promise.all(
    INDICES.map(async ({ index, symbol, token: instrument, exchange = 'NSE' }) => {
      const body = await gateway(`/api/broker/test/ltp?symbol=${encodeURIComponent(symbol)}&token=${instrument}&exchange=${exchange}`, token);
      const positive = (value: unknown) => (body.success === true && typeof value === 'number' && value > 0 ? value : null);
      return { index, price: positive(body.ltp), close: positive(body.close) };
    })
  );
  return { prices, fetchedAt: Date.now() };
}
