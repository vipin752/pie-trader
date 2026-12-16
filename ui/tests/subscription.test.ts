/** Payments and expiry, with stand-ins for Razorpay and Keycloak. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createServer } from 'node:http';
import test, { after, before } from 'node:test';

import { createTestDatabase } from './testDatabase';

const { closeDatabase, migrate } = await import('../server/store/db');
const { authoritativeDb } = await import('../server/store/authoritativeDb');
const { PLANS } = await import('../server/subscription/plans');
const razorpay = await import('../server/subscription/razorpay');
const subs = await import('../server/subscription/subscriptionService');

const DAY = 24 * 60 * 60 * 1000;
const asha = { email: 'asha@x.in', userId: 'u-asha' };
const payment = { status: 'captured', amount: 49_900, currency: 'INR', order_id: '' };
let orders = 0;
let roleCalls: string[] = [];
let keycloakDown = false;

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const url = req.url ?? '';
    const send = (status: number, json: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(json));
    };
    if (url.startsWith('/v1/orders')) return send(200, { id: `order_${(orders += 1)}` });
    if (url.startsWith('/v1/payments/')) return send(200, { id: url.split('/').pop(), ...payment });
    if (url.endsWith('/token')) return send(200, { access_token: 't', expires_in: 300 });
    if (keycloakDown) return send(500, {});
    if (url.includes('/role-mappings/')) {
      roleCalls.push(`${req.method} ${/users\/([^/]+)/.exec(url)?.[1]}`);
      return send(204, {});
    }
    if (url.includes('/roles/')) return send(200, { id: 'r', name: 'trader.read' });
    return send(200, [{ id: 'c' }]);
  });
});

let drop: () => Promise<void>;
before(async () => {
  const db = await createTestDatabase();
  drop = db.drop;
  process.env.DATABASE_URL = db.url;
  await migrate();
  for (const name of ['asha', 'ravi', 'thief']) await authoritativeDb.activateAccount(`${name}@x.in`, name, `u-${name}`);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  Object.assign(process.env, {
    CUSTOM_OIDC_TOKEN_URL: `${base}/realms/x/protocol/openid-connect/token`,
    PIE_REGISTRAR_CLIENT_ID: 'r',
    PIE_REGISTRAR_CLIENT_SECRET: 's',
    RAZORPAY_API_URL: `${base}/v1`,
    RAZORPAY_KEY_ID: 'key',
    RAZORPAY_KEY_SECRET: 'secret',
    RAZORPAY_WEBHOOK_SECRET: 'hook',
    PIE_PAYMENTS_ENABLED: 'true',
  });
  PLANS.find((p) => p.id === 'pro')!.priceInr = 499;
});
after(async () => {
  server.close();
  await closeDatabase();
  await drop?.();
});

const sign = (orderId: string, paymentId: string) =>
  crypto.createHmac('sha256', 'secret').update(`${orderId}|${paymentId}`).digest('hex');
async function newOrder() {
  roleCalls = [];
  const { orderId } = await subs.startCheckout(asha, 'pro');
  Object.assign(payment, { status: 'captured', amount: 49_900, currency: 'INR', order_id: orderId });
  return orderId;
}

test('PAY-1: a real payment opens the plan once, however many times it is reported', async () => {
  const orderId = await newOrder();
  const event = { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: orderId } } } };
  const confirm = { orderId, paymentId: 'pay_1', signature: sign(orderId, 'pay_1') };
  await Promise.all([subs.confirmCheckout(asha, confirm), subs.handleWebhook(event), subs.handleWebhook(event)]);
  await subs.confirmCheckout(asha, confirm);
  assert.deepEqual(roleCalls, ['POST u-asha']);
  const days = ((await authoritativeDb.getSubscription(asha.email))!.expiresAt - Date.now()) / DAY;
  assert.ok(days > 29.9 && days <= 30, String(days));
});

test('PAY-2: forged, unpaid, underpaid and borrowed payments open nothing', async () => {
  const orderId = await newOrder();
  const good = { orderId, paymentId: 'pay_2', signature: sign(orderId, 'pay_2') };
  await assert.rejects(subs.confirmCheckout(asha, { ...good, signature: 'bad' }));
  await assert.rejects(subs.confirmCheckout(asha, { ...good, signature: undefined }));
  await assert.rejects(subs.confirmCheckout({ email: 'thief@x.in', userId: 'u-thief' }, good));
  for (const wrong of [{ status: 'authorized' }, { amount: 100 }, { currency: 'USD' }, { order_id: 'order_other' }]) {
    const saved = { ...payment };
    Object.assign(payment, wrong);
    await assert.rejects(subs.confirmCheckout(asha, good), JSON.stringify(wrong));
    Object.assign(payment, saved);
  }
  assert.deepEqual(roleCalls, []);
});

test('PAY-3: if Keycloak fails after payment, trying again completes it', async () => {
  const orderId = await newOrder();
  const good = { orderId, paymentId: 'pay_3', signature: sign(orderId, 'pay_3') };
  keycloakDown = true;
  await assert.rejects(subs.confirmCheckout(asha, good));
  keycloakDown = false;
  assert.equal((await authoritativeDb.getPaymentOrder(orderId))?.status, 'created');
  await subs.confirmCheckout(asha, good);
  assert.equal((await authoritativeDb.getPaymentOrder(orderId))?.status, 'paid');
});

test('PAY-4: webhook signatures cover the exact bytes', () => {
  const raw = Buffer.from('{"a":1}');
  const signature = crypto.createHmac('sha256', 'hook').update(raw).digest('hex');
  assert.equal(razorpay.webhookSignatureMatches(raw, signature), true);
  assert.equal(razorpay.webhookSignatureMatches(Buffer.from('{"a": 1}'), signature), false);
  assert.equal(razorpay.webhookSignatureMatches(undefined, signature), false);
});

test('PAY-5: with the switch off, nothing can be bought', async () => {
  process.env.PIE_PAYMENTS_ENABLED = 'false';
  await assert.rejects(subs.startCheckout(asha, 'pro'), /not available/);
  process.env.PIE_PAYMENTS_ENABLED = 'true';
});

test('EXPIRY-1: an ended plan blocks at once; its role is removed, with retry after an outage', async () => {
  roleCalls = [];
  const ravi = { email: 'ravi@x.in', userId: 'u-ravi' };
  await subs.activateFreePlan(ravi, 'demo');
  assert.equal(await subs.hasExpired(ravi.email), false);
  const later = Date.now() + 31 * DAY;
  assert.equal(await subs.hasExpired(ravi.email, later), true);

  keycloakDown = true;
  await subs.revokeExpired(later);
  assert.equal(await subs.hasExpired(ravi.email, later), true);
  keycloakDown = false;
  roleCalls = [];
  await subs.revokeExpired(later);
  await subs.revokeExpired(later);
  assert.equal(roleCalls.filter((c) => c === 'DELETE u-ravi').length, 1);
});
