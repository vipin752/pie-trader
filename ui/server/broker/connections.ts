/** Each trader's own broker accounts. Connecting one never allows trading. */
import crypto from 'node:crypto';
import type { IndexSymbol } from '../../src/types/pie';
import { authoritativeDb, type BrokerConnectionRecord } from '../store/authoritativeDb';
import { angelLoginUrl, angelLogout, angelPrices, angelProfile, BrokerSessionEnded, isAngelConfigured } from './angelPublisher';
import { isVaultReady, open, seal } from './vault';

const PENDING_MS = 10 * 60 * 1000;
const PRICE_CACHE_MS = 3_000;
const MAX_PENDING = 5_000;

/** `signIn` tells the trader what to have ready. Every Indian broker API needs a
 * second factor, normally a TOTP code, and ends the session within a day. It is
 * typed on the broker's page, never here, and PIE Trader never stores it.
 * `apiFee` is what the broker charges the trader, checked December 2026. */
const ASK_BROKER = 'Fee not confirmed; check with the broker';
export const PROVIDERS = [
  {
    id: 'angel',
    name: 'Angel One',
    apiFee: 'No API or data fee',
    can: ['Live index prices', 'Read your client ID and exchanges'],
    signIn:
      "On Angel One's page, choose mobile number (OTP), client ID or authenticator app (TOTP), then enter your PIN. Nothing is typed here. Angel One ends the connection daily, so you sign in again each trading day.",
  },
  { id: 'kite', name: 'Zerodha Kite', apiFee: '₹500 a month per API key for live prices', can: [], signIn: '' },
  { id: 'upstox', name: 'Upstox', apiFee: 'No API or data fee; ₹10 per API order until 31 Dec 2026', can: [], signIn: '' },
  { id: 'dhan', name: 'Dhan', apiFee: 'Live prices ₹499 + tax a month', can: [], signIn: '' },
  { id: 'groww', name: 'Groww', apiFee: '₹499 a month or ₹4,999 a year, + tax', can: [], signIn: '' },
  { id: 'fyers', name: 'FYERS', apiFee: 'No API or data fee', can: [], signIn: '' },
  { id: 'icici', name: 'ICICI Direct Breeze', apiFee: 'No API or data fee', can: [], signIn: '' },
  { id: 'kotak', name: 'Kotak Neo', apiFee: 'No API fee at present', can: [], signIn: '' },
  { id: '5paisa', name: '5paisa', apiFee: 'No API or data fee', can: [], signIn: '' },
  { id: 'shoonya', name: 'Shoonya', apiFee: ASK_BROKER, can: [], signIn: '' },
  { id: 'aliceblue', name: 'Alice Blue', apiFee: ASK_BROKER, can: [], signIn: '' },
  { id: 'flattrade', name: 'Flattrade', apiFee: ASK_BROKER, can: [], signIn: '' },
  { id: 'pocketful', name: 'Pocketful', apiFee: ASK_BROKER, can: [], signIn: '' },
  { id: 'motilal', name: 'Motilal Oswal', apiFee: ASK_BROKER, can: [], signIn: '' },
] as const;

export function listProviders() {
  return PROVIDERS.map((provider) => ({
    ...provider,
    status: provider.id !== 'angel' ? 'planned' : isAngelConfigured() && isVaultReady() ? 'ready' : 'needs-setup',
  }));
}

// ---------- Connecting ----------
const pending = new Map<string, { email: string; startedAt: number }>();

export function beginConnection(email: string): { url: string; nonce: string } | null {
  if (!isAngelConfigured() || !isVaultReady()) return null;
  const now = Date.now();
  for (const [nonce, entry] of pending) if (now - entry.startedAt > PENDING_MS) pending.delete(nonce);
  if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
  const nonce = crypto.randomBytes(24).toString('base64url');
  pending.set(nonce, { email, startedAt: now });
  return { url: angelLoginUrl(nonce), nonce };
}

/**
 * Angel One often leaves `state` out of its reply, so state alone cannot prove
 * who started this. The HttpOnly cookie set at the start does: the reply must
 * reach the same browser and the same signed-in user, once, within 10 minutes.
 * If state does come back, it has to match as well.
 */
export async function finishConnection(params: {
  email: string;
  cookieNonce: string | undefined;
  state: unknown;
  authToken: unknown;
}): Promise<boolean> {
  const started = pending.get(params.cookieNonce ?? '');
  pending.delete(params.cookieNonce ?? '');
  if (!started || started.email !== params.email || Date.now() - started.startedAt > PENDING_MS) return false;
  if (params.state !== undefined && params.state !== params.cookieNonce) return false;
  if (typeof params.authToken !== 'string' || params.authToken.length > 8_000) return false;
  const token = params.authToken.replace(/^Bearer /, '');
  if (!token) return false;

  // Ask Angel One whose token this is, instead of trusting the address bar.
  const profile = await angelProfile(token);
  const id = connectionId(params.email, 'angel', profile.accountId);
  authoritativeDb.saveBrokerConnection({
    id,
    email: params.email,
    provider: 'angel',
    accountId: profile.accountId,
    exchanges: profile.exchanges,
    sealedToken: seal(token, id),
    connectedAt: Date.now(),
    expiresAt: tokenExpiry(token),
    health: 'ok',
  });
  priceCache.delete(id);
  const sources = authoritativeDb.getDataSources(params.email);
  const own = new Set(authoritativeDb.listBrokerConnections(params.email).map((c) => c.id));
  // The first account becomes the source wherever nothing valid is chosen yet.
  for (const index of INDICES) if (!own.has(sources[index] ?? '')) sources[index] = id;
  authoritativeDb.saveDataSources(params.email, sources);
  return true;
}

const connectionId = (email: string, provider: string, accountId: string) =>
  crypto.createHash('sha256').update(JSON.stringify([email, provider, accountId])).digest('hex').slice(0, 24);

function tokenExpiry(token: string): number {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown };
    if (typeof claims.exp === 'number') return claims.exp * 1000;
  } catch {
    // Not a JWT.
  }
  return Date.now() + 12 * 60 * 60 * 1000;
}

// ---------- Connected accounts ----------
const INDICES: IndexSymbol[] = ['NIFTY 50', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX'];

function statusOf(connection: BrokerConnectionRecord): 'connected' | 'expired' | 'feed-problem' {
  if (connection.health === 'ended' || connection.expiresAt <= Date.now()) return 'expired';
  return connection.health === 'problem' ? 'feed-problem' : 'connected';
}

/** What the browser may know. The token is never part of it. */
export function describeConnections(email: string) {
  return {
    providers: listProviders(),
    connections: authoritativeDb.listBrokerConnections(email).map((c) => ({
      id: c.id,
      provider: c.provider,
      accountId: c.accountId,
      exchanges: c.exchanges,
      connectedAt: c.connectedAt,
      expiresAt: c.expiresAt,
      status: statusOf(c),
    })),
    dataSources: authoritativeDb.getDataSources(email),
  };
}

export async function disconnect(email: string, id: string): Promise<boolean> {
  const connection = authoritativeDb.listBrokerConnections(email).find((c) => c.id === id);
  if (!connection) return false;
  authoritativeDb.deleteBrokerConnection(id);
  priceCache.delete(id);
  const sources = authoritativeDb.getDataSources(email);
  for (const index of INDICES) if (sources[index] === id) delete sources[index];
  authoritativeDb.saveDataSources(email, sources);
  const token = open(connection.sealedToken, id);
  if (token) await angelLogout(token, connection.accountId).catch(() => undefined); // Already removed here.
  return true;
}

export function chooseDataSource(email: string, index: unknown, id: unknown): boolean {
  const symbol = INDICES.find((item) => item === index);
  if (!symbol || !authoritativeDb.listBrokerConnections(email).some((c) => c.id === id)) return false;
  authoritativeDb.saveDataSources(email, { ...authoritativeDb.getDataSources(email), [symbol]: id as string });
  return true;
}

// ---------- Live prices, from the trader's own accounts only ----------
interface Snapshot {
  prices: Map<IndexSymbol, number>;
  fetchedAt: number;
}
const priceCache = new Map<string, { value: Promise<Snapshot | null>; at: number }>();

export async function livePricesFor(email: string) {
  const connections = new Map(authoritativeDb.listBrokerConnections(email).map((c) => [c.id, c]));
  const sources = authoritativeDb.getDataSources(email);
  const prices = await Promise.all(
    INDICES.map(async (index) => {
      const connection = connections.get(sources[index] ?? '');
      const snapshot = connection ? await snapshotOf(connection) : null;
      const price = snapshot?.prices.get(index) ?? null;
      return {
        index,
        price,
        source: connection ? `${connection.provider}:${connection.accountId}` : null,
        fetchedAt: price === null ? null : snapshot!.fetchedAt,
      };
    })
  );
  return { prices };
}

function snapshotOf(connection: BrokerConnectionRecord): Promise<Snapshot | null> {
  if (statusOf(connection) === 'expired') return Promise.resolve(null);
  const cached = priceCache.get(connection.id);
  if (cached && Date.now() - cached.at < PRICE_CACHE_MS) return cached.value;
  const value = loadSnapshot(connection);
  for (const [id, entry] of priceCache) if (Date.now() - entry.at > 60_000) priceCache.delete(id);
  priceCache.set(connection.id, { value, at: Date.now() });
  return value;
}

async function loadSnapshot(connection: BrokerConnectionRecord): Promise<Snapshot | null> {
  const token = open(connection.sealedToken, connection.id);
  let health: BrokerConnectionRecord['health'] = 'ok';
  let snapshot: Snapshot | null = null;
  if (!token) {
    health = 'ended';
  } else {
    try {
      snapshot = { prices: await angelPrices(token), fetchedAt: Date.now() };
    } catch (err) {
      health = err instanceof BrokerSessionEnded ? 'ended' : 'problem';
    }
  }
  authoritativeDb.setBrokerHealth(connection.id, health);
  return snapshot;
}
