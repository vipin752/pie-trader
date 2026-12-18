/**
 * Keeps the Java Risk Engine's copy of each client's approved amount the same
 * as their profile. Without PIE_RISK_KEY the engine is not in use.
 */
export type ApprovalResult = 'saved' | 'in-use' | 'unreachable';

export async function sendApproval(
  userId: string,
  approval: { approvedInr: number; style?: 'FULL' | 'SCALP'; maxTradesPerDay?: number }
): Promise<ApprovalResult> {
  const key = process.env.PIE_RISK_KEY?.trim();
  if (!key) return 'saved';
  const base = process.env.PIE_RISK_ENGINE_URL?.trim() || 'http://localhost:8081';
  try {
    const res = await fetch(`${base}/api/risk/clients/${encodeURIComponent(userId)}/approval`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Risk-Key': key },
      body: JSON.stringify(approval),
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) return 'saved';
    if (res.status === 409) return 'in-use';
    console.error(`Risk Engine refused an approved amount: HTTP ${res.status}`);
  } catch (err) {
    console.error(`Risk Engine not reachable: ${err instanceof Error ? err.message : err}`);
  }
  return 'unreachable';
}

/** The client entered the emailed code for one manual order. Throws when the engine did not take it. */
export async function approveOrder(
  userId: string,
  order: { approvalId: string; underlying: string; symbol: string; lots: number; maxCostInr: number }
): Promise<void> {
  const base = process.env.PIE_RISK_ENGINE_URL?.trim() || 'http://localhost:8081';
  const res = await fetch(`${base}/api/risk/clients/${encodeURIComponent(userId)}/order-approvals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Risk-Key': process.env.PIE_RISK_KEY?.trim() ?? '' },
    body: JSON.stringify(order),
    signal: AbortSignal.timeout(4000),
  }).catch(() => null);
  if (!res?.ok) throw new Error('The Risk Engine did not take the approval, so there is no order.');
}

/** Sends amounts approved before the engine was set up. Tries again until it has them all. */
export async function syncApprovals(approvals: Map<string, number>): Promise<void> {
  for (const [userId, amount] of approvals) {
    const result = await sendApproval(userId, { approvedInr: amount });
    if (result === 'unreachable') break;
    if (result === 'in-use') console.warn('An approved amount is below what open trades use; the Risk Engine keeps the old one.');
    approvals.delete(userId);
  }
  if (approvals.size > 0) setTimeout(() => void syncApprovals(approvals), 30_000).unref();
}
