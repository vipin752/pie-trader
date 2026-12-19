/**
 * Brings each person's own broker trades to the Java gateway (com.pietrader.history), which keeps and measures them.
 * The broker session stays sealed here; Java gets the trades, never the session. Reading only: no order call exists.
 */
import { angelBooks, BrokerSessionEnded } from '../broker/angelPublisher';
import { GatewayError } from '../broker/angelOne';
import { open } from '../broker/vault';
import { serviceToken } from '../identity/keycloakAdmin';
import { ask, mayConnectBroker } from '../identity/people';
import { authoritativeDb, type BrokerConnectionRecord } from '../store/authoritativeDb';

const PART = 1_000; // as HistoryImport.PAGE in Java
export interface Taken { added: number; known: number; changed: number; skipped: number }

// ---------- Today's trades from the broker ----------

/** Angel One's API holds the current day only, so a day that is not read on that day can come only from a statement. */
async function readConnection(c: BrokerConnectionRecord): Promise<Taken> {
  const token = open(c.sealedToken, c.id);
  if (!token || c.health === 'ended' || c.expiresAt <= Date.now()) throw new GatewayError(409, 'Angel One has ended this connection. Connect again on the Brokers page.');
  let books;
  try {
    books = await angelBooks(token);
  } catch (err) {
    if (err instanceof BrokerSessionEnded) {
      await authoritativeDb.setBrokerHealth(c.id, 'ended');
      throw new GatewayError(409, 'Angel One has ended this connection. Connect again on the Brokers page.');
    }
    throw new GatewayError(503, "Angel One did not give today's trades. Try again in a minute.");
  }
  return ask<Taken>('/api/history/intake/today', await serviceToken(), 'POST', { email: c.email, provider: c.provider, clientCode: c.accountId, ...books });
}

const sum = (parts: Taken[]): Taken =>
  parts.reduce((a, b) => ({ added: a.added + b.added, known: a.known + b.known, changed: a.changed + b.changed, skipped: a.skipped + b.skipped }), { added: 0, known: 0, changed: 0, skipped: 0 });

export async function readNow(email: string): Promise<Taken> {
  const connections = await authoritativeDb.listBrokerConnections(email);
  if (!connections.length) throw new GatewayError(409, 'Connect your broker on the Brokers page first, or add a statement.');
  const done: Taken[] = [];
  let problem: unknown;
  for (const c of connections) await readConnection(c).then((r) => done.push(r), (err) => (problem = err));
  if (!done.length) throw problem;
  return sum(done);
}

const india = (at: Date) => {
  const part = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((p) => [p.type, p.value]));
  return { day: `${part.year}-${part.month}-${part.day}`, weekend: part.weekday === 'Sat' || part.weekday === 'Sun', minutes: Number(part.hour) * 60 + Number(part.minute) };
};
/** Options trade until 15:45. */
export const dayIsOver = (at: Date) => !india(at).weekend && india(at).minutes >= 15 * 60 + 46;

const readOn = new Map<string, string>();
/** Runs every ten minutes: each open connection once after the market day, again when that failed. */
export async function readAfterTheMarket(now = new Date()): Promise<void> {
  if (!dayIsOver(now)) return;
  const { day } = india(now);
  for (const c of await authoritativeDb.openBrokerConnections()) {
    if (readOn.get(c.id) === day || !(await mayConnectBroker(c.email))) continue;
    try {
      await readConnection(c);
      readOn.set(c.id, day);
    } catch (err) {
      console.error('A broker history was not read yet:', err instanceof Error ? err.message : err);
    }
  }
}

// ---------- A statement file ----------

interface Statement { provider: string; client: string; from: string; to: string; rows: object[]; withoutId: number; unplaced: number; periodFromFile: boolean }

export async function addStatement(email: string, file: unknown): Promise<Taken & { from: string; to: string; withoutId: number }> {
  if (!Buffer.isBuffer(file) || file.length === 0) throw new GatewayError(400, 'Choose the Excel file (.xlsx) that your broker gave you.');
  const base = process.env.PIE_ANALYTICS_URL?.trim() || 'http://localhost:8000';
  const answer = await fetch(`${base}/statement/read`, { method: 'POST', body: new Uint8Array(file), signal: AbortSignal.timeout(60_000) }).catch(() => null);
  const body = (await answer?.json().catch(() => null)) as (Statement & { detail?: unknown }) | null;
  if (!answer?.ok || !body) throw new GatewayError(answer && answer.status < 500 ? 400 : 503, typeof body?.detail === 'string' ? body.detail : 'The file reader does not answer. Try again in a minute.');
  const token = await serviceToken(), importId = crypto.randomUUID(), done: Taken[] = [];
  for (let at = 0; at === 0 || at < body.rows.length; at += PART) {
    const last = at + PART >= body.rows.length;
    done.push(await ask<Taken>('/api/history/intake/statement', token, 'POST', {
      email, provider: body.provider, clientCode: body.client,
      page: { importId, from: body.from, to: body.to, rows: body.rows.slice(at, at + PART), skipped: last ? body.withoutId : 0, last },
    }));
  }
  return { ...sum(done), from: body.from, to: body.to, withoutId: body.withoutId };
}

// ---------- The results ----------

const ASKED = ['account', 'from', 'to', 'underlying', 'by', 'page'] as const;
export const myResults = (token: string, query: Record<string, unknown>) => {
  const asked = new URLSearchParams();
  for (const key of ASKED) if (typeof query[key] === 'string' && query[key]) asked.set(key, query[key] as string);
  return ask<object>(`/api/history/mine?${asked}`, token);
};
export const deleteHistory = (token: string, account: string) => ask<object>(`/api/history/mine/${encodeURIComponent(account)}`, token, 'DELETE');
export const consent = (token: string, given: unknown) => ask<object>('/api/history/mine/consent', token, 'POST', { given: given === true });

const KEEP_MS = 5 * 60 * 1000;
let shown: { at: number; value: Promise<object> } | null = null;
/** The same answer for everybody, asked at most every five minutes. Closed: nothing but that. */
export function publicResults(): Promise<object> {
  if (shown && Date.now() - shown.at < KEEP_MS) return shown.value;
  const entry = { at: Date.now(), value: serviceToken().then((t) => ask<{ open?: boolean }>('/api/history/public', t)).then((v) => (v.open === true ? v : { open: false })) };
  shown = entry;
  entry.value.catch(() => {
    if (shown === entry) shown = null;
  });
  return entry.value;
}
export const previewResults = (token: string) => ask<object>('/api/history/preview', token);
export const study = (token: string) => ask<object>('/api/history/study', token);
export const readOwner = (token: string) => ask<Taken>('/api/history/read', token, 'POST');
export async function openResults(token: string, wanted: unknown): Promise<object> {
  const view = await ask<object>('/api/history/open', token, 'POST', { open: wanted === true });
  shown = null;
  return view;
}
