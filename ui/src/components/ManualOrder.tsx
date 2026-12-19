import React, { useCallback, useEffect, useState } from 'react';
import { pieApi, type OrderAnswer, type OrderRecord } from '../services/pieApiClient';
import { OtpDialog } from './OtpDialog';

const FIELD = 'block mt-1 min-h-[44px] rounded-lg border border-edge bg-transparent px-3 py-2 text-sm';
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const STATUS: Record<OrderRecord['status'], string> = {
  waiting: 'Waiting for your code', approved: 'Approved', placed: 'Placed', refused: 'Refused', cancelled: 'Cancelled', expired: 'Code expired',
};

/** A trade chosen by hand. More lots than usual need a code sent by email. */
/** `closed`: why no order is possible now. The gateway and the Risk Engine refuse it as well. */
export const ManualOrder: React.FC<{ closed: string; usual?: number }> = ({ closed, usual }) => {
  const [form, setForm] = useState({ symbol: 'NIFTY', strike: '', type: 'CE' as 'CE' | 'PE', lots: null as string | null });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [approval, setApproval] = useState<OrderAnswer['approval'] | null>(null);
  const [past, setPast] = useState<OrderRecord[]>([]);

  const loadPast = useCallback(() => void pieApi.getOrders().then(setPast).catch(() => undefined), []);
  useEffect(loadPast, [loadPast]);

  const show = (answer: OrderAnswer) => {
    setNotice({ ok: answer.status === 'placed', text: answer.message });
    loadPast();
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const answer = await pieApi.placeOrder({ ...form, lots: Number(form.lots ?? usual ?? 3) });
      if (answer.approval) setApproval(answer.approval);
      else show(answer);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'The order could not be sent.' });
    }
    setBusy(false);
  };
  const set = (patch: Partial<typeof form>) => setForm((prev) => ({ ...prev, ...patch }));
  const q = approval?.quote;

  return (
    <section aria-labelledby="order-title" className="card p-4 sm:p-5 space-y-4">
      <div>
        <h2 id="order-title" className="text-base font-bold">Order by hand</h2>
        <p className="text-sm text-soft">
          A paper trade with a 10% stop and the 1:3 plan. More lots than your usual number need a code we send to your email.
        </p>
      </div>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <label className="text-sm">Index
          <select value={form.symbol} onChange={(e) => set({ symbol: e.target.value })} className={FIELD}>
            {['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX'].map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
        <label className="text-sm">Strike
          <input required inputMode="numeric" pattern="[0-9]{3,6}" title="A strike such as 25900" placeholder="25900" value={form.strike} onChange={(e) => set({ strike: e.target.value.trim() })} className={`${FIELD} w-28`} />
        </label>
        <label className="text-sm">Type
          <select value={form.type} onChange={(e) => set({ type: e.target.value as 'CE' | 'PE' })} className={FIELD}><option value="CE">Call (CE)</option><option value="PE">Put (PE)</option></select>
        </label>
        <label className="text-sm">Lots
          <input required type="number" min={1} max={100} value={form.lots ?? String(usual ?? 3)} onChange={(e) => set({ lots: e.target.value })} className={`${FIELD} w-20`} />
        </label>
        <button type="submit" disabled={busy || Boolean(closed)} className="min-h-[44px] rounded-lg bg-brand px-4 text-sm font-semibold text-white cursor-pointer disabled:opacity-60">{busy ? 'Checking…' : 'Buy on paper'}</button>
      </form>
      {closed && <p className="text-sm text-warn">No order now. {closed}</p>}
      {notice && <p role="status" className={`text-sm ${notice.ok ? 'text-up' : 'text-down'}`}>{notice.text}</p>}
      {past.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Approvals so far ({past.length})</summary>
          <ul className="mt-2 space-y-2">
            {past.map((o) => (
              <li key={o.id}>
                {new Date(o.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} · {o.quote.lots} lots of {o.quote.symbol} {o.quote.strike}, {inr(o.quote.cost)} · <strong>{STATUS[o.status]}</strong>
                {o.result && <span className="block text-xs">{o.result}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {approval && q && (
        <OtpDialog
          title={`Approve ${q.lots} lots?`}
          label={`Code sent to ${approval.email}`}
          action="Approve and buy"
          expiresIn={approval.expiresIn}
          onClose={() => {
            void pieApi.cancelOrder(approval.id).then(loadPast).catch(() => undefined);
            setApproval(null);
          }}
          onSubmit={async (code) => {
            const answer = await pieApi.approveOrder(approval.id, code);
            setApproval(null);
            show(answer);
          }}
        >
          <p>Your usual number is {q.usualLots} lots. This order is {(q.lots / q.usualLots).toFixed(1)} times that.</p>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
            <dt>Option</dt><dd className="text-right font-semibold">{q.symbol} {q.strike}</dd>
            <dt>Price, stop</dt><dd className="text-right">₹{q.price}, ₹{q.stop}</dd>
            <dt>Cost</dt><dd className="text-right font-semibold">{inr(q.cost)}</dd>
            <dt>Loss at the stop</dt><dd className="text-right font-semibold text-down">{inr(q.risk)}</dd>
            <dt>Your daily loss limit</dt><dd className="text-right">{inr(q.dailyLossLimitInr)}</dd>
            <dt>You approved in total</dt><dd className="text-right">{inr(q.approvedInr)}</dd>
          </dl>
          {(q.risk > q.dailyLossLimitInr - q.lostTodayInr || q.cost > q.approvedInr) && (
            <p className="text-down">This is past your own limits, so the Risk Engine will refuse it even with the code. Choose fewer lots.</p>
          )}
        </OtpDialog>
      )}
    </section>
  );
};
