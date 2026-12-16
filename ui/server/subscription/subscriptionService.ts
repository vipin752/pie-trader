/**
 * Who has which plan, and until when. This store decides; the Keycloak role is
 * only the result, so the gateway enforces the same answer.
 */
import { renewAccessNow } from '../auth/authService';
import { setPlanAccess } from '../identity/keycloakAdmin';
import { authoritativeDb } from '../store/authoritativeDb';
import { findPlan, type Plan } from './plans';
import { checkoutSignatureMatches, createOrder, fetchPayment, paymentsEnabled } from './razorpay';

const DAY_MS = 24 * 60 * 60 * 1000;

export class SubscriptionError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message);
  }
}

export interface Account {
  email: string;
  /** Keycloak's user id. */
  userId: string;
}

/** A revoked plan no longer counts: the role is already gone, and if an
 * administrator has given it back by hand, that decision stands. */
export async function hasExpired(email: string, now = Date.now()): Promise<boolean> {
  const current = await authoritativeDb.getSubscription(email);
  return current !== null && !current.revoked && current.expiresAt <= now;
}

async function grant(account: Account, plan: Plan): Promise<void> {
  // Role first. If it fails, no plan is recorded and the user can try again.
  await setPlanAccess(account.userId, true);
  const current = await authoritativeDb.getSubscription(account.email);
  const from = current?.planId === plan.id ? Math.max(Date.now(), current.expiresAt) : Date.now();
  renewAccessNow(account.email);
  await authoritativeDb.saveSubscription({
    email: account.email,
    userId: account.userId,
    planId: plan.id,
    startedAt: Date.now(),
    expiresAt: from + plan.days * DAY_MS,
  });
}

export async function activateFreePlan(account: Account, planId: unknown): Promise<void> {
  const plan = findPlan(planId);
  if (!plan) throw new SubscriptionError(400, 'Unknown plan.');
  if (plan.priceInr !== 0) throw new SubscriptionError(409, 'This plan is not available yet.');
  const current = await authoritativeDb.getSubscription(account.email);
  // Repeated clicks must not stack up free months.
  if (current && current.planId === plan.id && current.expiresAt > Date.now()) {
    await setPlanAccess(account.userId, true);
    return;
  }
  await grant(account, plan);
}

export async function startCheckout(account: Account, planId: unknown): Promise<{ orderId: string; amountPaise: number; planName: string }> {
  const plan = findPlan(planId);
  if (!plan) throw new SubscriptionError(400, 'Unknown plan.');
  if (!paymentsEnabled() || !plan.priceInr) throw new SubscriptionError(409, 'This plan is not available yet.');
  const amountPaise = Math.round(plan.priceInr * 100);
  const order = await createOrder(amountPaise, `${plan.id}-${Date.now()}`);
  await authoritativeDb.savePaymentOrder({ orderId: order.id, ...account, planId: plan.id, amountPaise, status: 'created', createdAt: Date.now() });
  return { orderId: order.id, amountPaise, planName: plan.name };
}

const confirming = new Map<string, Promise<void>>();

/** Runs once per order. The browser and Razorpay's webhook both report the
 * same payment, often within the same second. */
function settle(orderId: string, paymentId: string): Promise<void> {
  let pending = confirming.get(orderId);
  if (!pending) {
    pending = settleOnce(orderId, paymentId).finally(() => confirming.delete(orderId));
    confirming.set(orderId, pending);
  }
  return pending;
}

async function settleOnce(orderId: string, paymentId: string): Promise<void> {
  const order = await authoritativeDb.getPaymentOrder(orderId);
  if (!order) throw new SubscriptionError(404, 'Unknown order.');
  if (order.status === 'paid') return;
  const plan = findPlan(order.planId);
  if (!plan) throw new SubscriptionError(409, 'This plan no longer exists.');
  // Ask Razorpay itself; what the browser says is never enough.
  const payment = await fetchPayment(paymentId);
  if (
    payment.order_id !== orderId ||
    payment.amount !== order.amountPaise ||
    payment.currency !== 'INR' ||
    payment.status !== 'captured'
  ) {
    throw new SubscriptionError(402, 'The payment is not complete yet.');
  }
  await grant({ email: order.email, userId: order.userId }, plan);
  await authoritativeDb.savePaymentOrder({ ...order, status: 'paid', paymentId });
}

export async function confirmCheckout(
  account: Account,
  params: { orderId: string; paymentId: string; signature: unknown }
): Promise<void> {
  if ((await authoritativeDb.getPaymentOrder(params.orderId))?.email !== account.email) {
    throw new SubscriptionError(404, 'Unknown order.');
  }
  if (!checkoutSignatureMatches(params.orderId, params.paymentId, params.signature)) {
    throw new SubscriptionError(400, 'The payment could not be verified.');
  }
  await settle(params.orderId, params.paymentId);
}

/** Called for a webhook whose signature has already been checked. */
export async function handleWebhook(event: unknown): Promise<void> {
  const body = event as { event?: string; payload?: { payment?: { entity?: { id?: string; order_id?: string } } } };
  const payment = body?.payload?.payment?.entity;
  if (body?.event !== 'payment.captured' || !payment?.id || !payment.order_id) return;
  if (!await authoritativeDb.getPaymentOrder(payment.order_id)) return; // Not one of ours.
  await settle(payment.order_id, payment.id);
}

/** Removes the role of everyone whose plan has ended. */
export async function revokeExpired(now = Date.now()): Promise<void> {
  for (const sub of await authoritativeDb.listEndedSubscriptions(now)) {
    try {
      await setPlanAccess(sub.userId, false);
      await authoritativeDb.saveSubscription({ ...sub, revoked: true });
      renewAccessNow(sub.email);
    } catch (err) {
      console.error('Could not end an expired plan, will retry:', err instanceof Error ? err.message : err);
    }
  }
}
