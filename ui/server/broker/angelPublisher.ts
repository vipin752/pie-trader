/**
 * Angel One's own login page ("publisher login"). The trader signs in at Angel
 * One; PIE Trader never sees their PIN or TOTP. Read calls only: this file can
 * look at trades, orders and positions, and has no call that places or changes one.
 */
import type { IndexSymbol } from '../../src/types/pie';

const apiKey = () => process.env.ANGEL_PUBLISHER_API_KEY?.trim() ?? '';
const loginUrl = () => process.env.ANGEL_LOGIN_URL?.trim() || 'https://smartapi.angelone.in/publisher-login';
const apiUrl = () => (process.env.ANGEL_API_URL?.trim() || 'https://apiconnect.angelone.in').replace(/\/$/, '');

/** SmartAPI's index tokens (instrument type AMXIDX). */
const INDEX_TOKENS: { index: IndexSymbol; exchange: 'NSE' | 'BSE'; token: string }[] = [
  { index: 'NIFTY 50', exchange: 'NSE', token: '99926000' },
  { index: 'BANKNIFTY', exchange: 'NSE', token: '99926009' },
  { index: 'FINNIFTY', exchange: 'NSE', token: '99926037' },
  { index: 'MIDCPNIFTY', exchange: 'NSE', token: '99926074' },
  { index: 'SENSEX', exchange: 'BSE', token: '99919000' },
];

export const isAngelConfigured = () => Boolean(apiKey());

export const angelLoginUrl = (state: string) => `${loginUrl()}?${new URLSearchParams({ api_key: apiKey(), state })}`;

/** The broker ended the session, so the user has to connect again. */
export class BrokerSessionEnded extends Error {}

async function call(path: string, token: string, body?: unknown, mayBeEmpty = false): Promise<Record<string, unknown>> {
  const resp = await fetch(`${apiUrl()}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-UserType': 'USER',
      'X-SourceID': 'WEB',
      'X-ClientLocalIP': process.env.ANGEL_LOCAL_IP?.trim() || '127.0.0.1',
      'X-ClientPublicIP': process.env.ANGEL_PUBLIC_IP?.trim() || '127.0.0.1',
      'X-MACAddress': process.env.ANGEL_MAC_ADDRESS?.trim() || '00:00:00:00:00:00',
      'X-PrivateKey': apiKey(),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8_000),
  });
  const json = (await resp.json().catch(() => ({}))) as { status?: boolean; errorcode?: string; data?: unknown };
  // AG8001, AG8002 and AB1010 are Angel One's invalid, expired and ended sessions.
  if (resp.status === 401 || resp.status === 403 || /^(AG800[12]|AB1010)$/.test(json.errorcode ?? '')) {
    throw new BrokerSessionEnded('Angel One ended this session.');
  }
  if (resp.ok && json.status === true && mayBeEmpty && !json.data) return {};
  if (!resp.ok || json.status !== true || typeof json.data !== 'object' || !json.data) {
    throw new Error(`Angel One answered HTTP ${resp.status}${json.errorcode ? ` (${json.errorcode})` : ''}`);
  }
  return json.data as Record<string, unknown>;
}

export async function angelProfile(token: string): Promise<{ accountId: string; exchanges: string[] }> {
  const data = await call('/rest/secure/angelbroking/user/v1/getProfile', token);
  if (typeof data.clientcode !== 'string' || !data.clientcode) throw new Error('Angel One did not say whose account this is');
  return { accountId: data.clientcode, exchanges: Array.isArray(data.exchanges) ? data.exchanges.map(String) : [] };
}

export async function angelPrices(token: string): Promise<Map<IndexSymbol, number>> {
  const exchangeTokens: Record<string, string[]> = {};
  for (const { exchange, token: instrument } of INDEX_TOKENS) (exchangeTokens[exchange] ??= []).push(instrument);
  const data = await call('/rest/secure/angelbroking/market/v1/quote/', token, { mode: 'LTP', exchangeTokens });
  const rows = Array.isArray(data.fetched) ? (data.fetched as { symbolToken?: unknown; ltp?: unknown }[]) : [];
  const prices = new Map<IndexSymbol, number>();
  for (const row of rows) {
    const match = INDEX_TOKENS.find((item) => item.token === String(row.symbolToken));
    if (match && typeof row.ltp === 'number' && row.ltp > 0) prices.set(match.index, row.ltp);
  }
  return prices;
}

/** Today's trades, orders and positions, as Angel One sends them; Java reads them. An empty day is an answer, a failure is not. */
export async function angelBooks(token: string): Promise<{ trades: unknown; orders: unknown; positions: unknown }> {
  const book = async (name: string) => {
    const data = await call(`/rest/secure/angelbroking/order/v1/${name}`, token, undefined, true);
    return Array.isArray(data) ? data : [];
  };
  return { trades: await book('getTradeBook'), orders: await book('getOrderBook'), positions: await book('getPosition') };
}

export async function angelLogout(token: string, accountId: string): Promise<void> {
  await call('/rest/secure/angelbroking/user/v1/logout', token, { clientcode: accountId });
}
