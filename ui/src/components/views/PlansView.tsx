import React, { useCallback, useEffect, useState } from 'react';
import { pieApi, type SubscriptionInfo } from '../../services/pieApiClient';

type RazorpayResult = { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string };
type RazorpayWindow = Window & {
  Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
};

/** Loaded only when someone pays, so nothing is fetched while payments are off. */
function loadRazorpay(): Promise<void> {
  if ((window as RazorpayWindow).Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('The payment page could not be loaded.'));
    document.head.appendChild(script);
  });
}

interface PlansViewProps {
  name: string;
  email: string;
  onActivated: () => Promise<void>;
  onLogout: () => void;
}

export const PlansView: React.FC<PlansViewProps> = ({ name, email, onActivated, onLogout }) => {
  const [info, setInfo] = useState<SubscriptionInfo | null>(null);
  const [busyPlan, setBusyPlan] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setError('');
    pieApi
      .getSubscription()
      .then(setInfo)
      .catch((err) => setError(err instanceof Error ? err.message : 'Plans could not be loaded.'));
  }, []);
  useEffect(load, [load]);

  const choose = async (plan: SubscriptionInfo['plans'][number]) => {
    setError('');
    setBusyPlan(plan.id);
    try {
      if (plan.priceInr === 0) {
        await pieApi.activatePlan(plan.id);
      } else {
        const order = await pieApi.startCheckout(plan.id);
        await loadRazorpay();
        const paid = await new Promise<RazorpayResult | null>((resolve) => {
          new (window as RazorpayWindow).Razorpay!({
            key: order.keyId,
            order_id: order.orderId,
            amount: order.amountPaise,
            currency: 'INR',
            name: 'PIE Trader',
            description: order.planName,
            prefill: { name, email },
            handler: resolve,
            modal: { ondismiss: () => resolve(null) },
          }).open();
        });
        if (!paid) return;
        await pieApi.confirmCheckout({
          orderId: paid.razorpay_order_id,
          paymentId: paid.razorpay_payment_id,
          signature: paid.razorpay_signature,
        });
      }
      await onActivated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The plan could not be activated.');
    } finally {
      setBusyPlan('');
    }
  };

  const ended = info?.current && !info.current.active;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 px-4 sm:px-8 py-8">
      <div className="max-w-4xl mx-auto space-y-8">
        <header className="flex items-center justify-between gap-4">
          <span className="font-display font-bold text-lg">PIE Trader</span>
          <button type="button" onClick={onLogout} className="min-h-[44px] px-3 text-sm text-slate-600 dark:text-slate-300 cursor-pointer">
            Sign out
          </button>
        </header>
        <div className="space-y-2">
          <h1 className="font-display text-2xl sm:text-3xl font-bold">
            {ended ? 'Your plan has ended' : `Welcome, ${name}`}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {ended ? 'Choose a plan to open your workspace again. Your data is still here.' : 'Choose a plan to open your workspace.'}
          </p>
        </div>
        {error && (
          <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">
            {error}{' '}
            {!info && (
              <button type="button" onClick={load} className="underline cursor-pointer">
                Try again
              </button>
            )}
          </p>
        )}
        {!info && !error && <p className="text-sm text-slate-500">Loading plans...</p>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          {info?.plans.map((plan) => (
            <section
              key={plan.id}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6 flex flex-col gap-5"
            >
              <div className="space-y-1">
                <h2 className="font-display text-lg font-bold">{plan.name}</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">{plan.summary}</p>
                <p className="text-xl font-semibold pt-2">
                  {plan.priceInr === 0 ? 'Free' : plan.priceInr === null ? 'Coming later' : `₹${plan.priceInr.toLocaleString('en-IN')}`}
                  {plan.priceInr !== null && (
                    <span className="text-xs font-normal text-slate-500 dark:text-slate-400"> for {plan.days} days</span>
                  )}
                </p>
              </div>
              <ul className="space-y-1.5 text-sm text-slate-600 dark:text-slate-300 flex-1 list-disc pl-4">
                {plan.features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
              <button
                type="button"
                disabled={!plan.available || Boolean(busyPlan)}
                onClick={() => choose(plan)}
                className="min-h-[48px] rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold text-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {busyPlan === plan.id ? 'Opening your workspace...' : plan.available ? `Start ${plan.name}` : 'Not available yet'}
              </button>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
};
