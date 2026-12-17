/**
 * Orders the owner chooses by hand. Up to the usual lots they go straight to
 * the gateway. Above that, the cost and the possible loss are shown first and a
 * code is emailed; only with that code does the Risk Engine hear of an
 * approval. It still refuses anything past the approved amount or the day's loss limit.
 */
import crypto from 'node:crypto';
import { sendMail } from '../mail/mailer';
import { approveOrder } from '../risk/riskEngine';
import { rows, transaction } from '../store/db';
import { GatewayError, gateway } from './angelOne';

export const CODE_MINUTES = 5;
const MAX_WRONG = 3;
/** The price may rise this much between the approval and the order. */
const PRICE_ROOM = 1.02;
const INDICES = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX'];

export interface Quote {
  symbol: string; strike: string; expiry: string; price: number; stop: number; target: number; lots: number; lotSize: number;
  cost: number; risk: number; usualLots: number; approvedInr: number; dailyLossLimitInr: number; lostTodayInr: number;
}
export interface OrderAnswer {
  status: 'placed' | 'refused' | 'needs-approval';
  message: string;
  approval?: { id: string; email: string; expiresIn: number; quote: Quote };
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const hashCode = (id: string, code: string) => crypto.createHmac('sha256', process.env.PIE_SESSION_SECRET ?? '').update(`order:${id}:${code}`).digest('hex');

export async function quoteOrder(token: string, body: Record<string, unknown>): Promise<Quote> {
  const { symbol, strike, type, lots } = body;
  if (!INDICES.includes(String(symbol)) || !/^\d{3,6}$/.test(String(strike ?? '')) || (type !== 'CE' && type !== 'PE')) {
    throw new GatewayError(400, 'Choose an index, a strike such as 25900, and call or put.');
  }
  if (!Number.isInteger(lots) || (lots as number) < 1 || (lots as number) > 100) throw new GatewayError(400, 'Enter the number of lots, from 1 to 100.');
  const answer = await gateway('/api/manual-trade/quote', token, {
    method: 'POST', body: JSON.stringify({ symbol, strike: `${strike} ${type}`, lots: String(lots) }),
  });
  return answer as unknown as Quote;
}

async function place(token: string, q: Quote, approvalId?: string): Promise<{ placed: boolean; message: string }> {
  const answer = await gateway('/api/manual-trade', token, {
    method: 'POST',
    body: JSON.stringify({ symbol: q.symbol, strike: q.strike, direction: 'BUY', lots: String(q.lots), ...(approvalId && { approvalId }) }),
  }, 15_000);
  const placed = answer.status === 'OK';
  return {
    placed,
    message: placed
      ? `Bought ${q.lots} lots of ${q.symbol} ${q.strike} at ₹${answer.entryPrice} (${String(answer.mode).toLowerCase()} trade).`
      : String(answer.message || 'The order was refused.'),
  };
}

export async function order(token: string, email: string, body: Record<string, unknown>): Promise<OrderAnswer> {
  const quote = await quoteOrder(token, body);
  if (quote.lots <= quote.usualLots) {
    const result = await place(token, quote);
    return { status: result.placed ? 'placed' : 'refused', message: result.message };
  }
  const id = crypto.randomUUID();
  const code = String(crypto.randomInt(1_000_000)).padStart(6, '0');
  await transaction(async (sql) => {
    await sql.query('SELECT 1 FROM account WHERE email = $1 FOR UPDATE', [email]);
    const { rows: recent } = await sql.query<{ n: number }>("SELECT count(*)::int AS n FROM order_approval WHERE email = $1 AND created_at > now() - interval '1 hour'", [email]);
    if (recent[0].n >= 10) throw new GatewayError(429, 'Too many approvals were asked for. Try again in an hour.');
    await sql.query("UPDATE order_approval SET status = 'cancelled', decided_at = now(), result = 'Replaced by a newer order' WHERE email = $1 AND status = 'waiting' AND expires_at > now()", [email]);
    await sql.query(`INSERT INTO order_approval (id, email, quote, status, code_hash, expires_at) VALUES ($1, $2, $3, 'waiting', $4, now() + interval '${CODE_MINUTES} minutes')`,
      [id, email, JSON.stringify(quote), hashCode(id, code)]);
  });
  try {
    await sendMail(email, `${code} approves your order of ${quote.lots} lots`, [
      `You asked to buy ${quote.lots} lots of ${quote.symbol} ${quote.strike}. Your usual number is ${quote.usualLots}.`,
      `It costs about ${inr(quote.cost)}. If the stop at ₹${quote.stop} is hit, you lose about ${inr(quote.risk)}.`,
      `Enter this code in PIE Trader to approve it. It works for ${CODE_MINUTES} minutes. If this was not you, do nothing: without the code there is no order.`,
    ], code);
  } catch (err) {
    console.error('The approval code could not be emailed:', err instanceof Error ? err.message : err);
    await finish(id, 'cancelled', 'The email could not be sent');
    throw new GatewayError(503, 'We could not send the approval email, so there is no order. Try again shortly.');
  }
  return { status: 'needs-approval', message: '', approval: { id, email, expiresIn: CODE_MINUTES * 60, quote } };
}

const finish = (id: string, status: string, result: string) =>
  rows('UPDATE order_approval SET status = $2, result = $3, decided_at = now() WHERE id = $1', [id, status, result]);

export async function approve(token: string, email: string, id: string, code: unknown): Promise<OrderAnswer> {
  if (!/^[0-9a-f-]{36}$/.test(id) || typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new GatewayError(400, 'Enter the 6-digit code from the email.');
  // The wrong try has to be saved, so it is returned from the transaction, not thrown in it.
  const found = await transaction(async (sql): Promise<GatewayError | Quote> => {
    const { rows: [row] } = await sql.query<{ quote: Quote; status: string; code_hash: string; wrong_tries: number; late: boolean }>(
      'SELECT quote, status, code_hash, wrong_tries, expires_at < now() AS late FROM order_approval WHERE id = $1 AND email = $2 FOR UPDATE', [id, email]);
    if (!row || row.status !== 'waiting' || row.late) return new GatewayError(410, 'This approval has ended. Send the order again.');
    if (crypto.timingSafeEqual(Buffer.from(hashCode(id, code)), Buffer.from(row.code_hash))) {
      await sql.query("UPDATE order_approval SET status = 'approved', decided_at = now() WHERE id = $1", [id]);
      return row.quote;
    }
    const left = MAX_WRONG - row.wrong_tries - 1;
    await sql.query(
      "UPDATE order_approval SET wrong_tries = wrong_tries + 1, status = CASE WHEN $2 THEN 'cancelled' ELSE status END, result = CASE WHEN $2 THEN 'Three wrong codes' ELSE result END WHERE id = $1",
      [id, left <= 0]);
    return left > 0 ? new GatewayError(400, `Wrong code. ${left} ${left === 1 ? 'try' : 'tries'} left.`) : new GatewayError(410, 'That was three wrong codes, so the order is cancelled.');
  });
  if (found instanceof GatewayError) throw found;

  let result: { placed: boolean; message: string };
  try {
    await approveOrder(email, { approvalId: id, underlying: found.symbol, symbol: found.strike, lots: found.lots, maxCostInr: Math.round(found.cost * PRICE_ROOM) });
    result = await place(token, found, id);
  } catch (err) {
    result = { placed: false, message: err instanceof Error ? err.message : 'The order could not be sent.' };
  }
  await finish(id, result.placed ? 'placed' : 'refused', result.message);
  // For the record; the order does not depend on it.
  const admin = process.env.PIE_ADMIN_EMAIL?.trim().toLowerCase();
  for (const to of new Set([email, ...(admin ? [admin] : [])])) {
    void sendMail(to, result.placed ? 'Your approved order was placed' : 'Your approved order was refused', [result.message, ...(to === email ? [] : [`Account: ${email}`])])
      .catch((err) => console.error('Order email not sent:', err instanceof Error ? err.message : err));
  }
  return { status: result.placed ? 'placed' : 'refused', message: result.message };
}

export const cancel = (email: string, id: string) =>
  rows("UPDATE order_approval SET status = 'cancelled', decided_at = now(), result = 'Cancelled by you' WHERE id::text = $1 AND email = $2 AND status = 'waiting'", [id, email]);

export const history = (email: string) =>
  rows("SELECT id, quote, CASE WHEN status = 'waiting' AND expires_at < now() THEN 'expired' ELSE status END AS status, created_at, result FROM order_approval WHERE email = $1 ORDER BY created_at DESC LIMIT 20", [email]);
