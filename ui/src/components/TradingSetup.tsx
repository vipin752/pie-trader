import React, { useEffect, useState } from 'react';
import { pieApi, type TraderProfile, type TradingSetupInput } from '../services/pieApiClient';
import { dailyLossLimitInr, MAX_APPROVED_INR, MIN_APPROVED_INR } from '../engine/approvedCapital';
import { Dialog } from './Dialog';

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
const choice = (active: boolean) =>
  `min-h-[44px] rounded-lg border px-4 py-2 text-sm cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-sky-500 ${
    active ? 'border-sky-500 bg-sky-500/10' : 'border-slate-300 dark:border-slate-600'
  }`;
const STYLES: { value: TradingSetupInput['tradingStyle']; name: string; note: string }[] = [
  { value: 'SCALP', name: 'Scalping', note: 'Every trade aims for 1:3 and ends there. No trades on expiry day.' },
  { value: 'FULL', name: 'Full plan', note: '1:3, and 1:6 or 1:10 when your amount and the chart allow it.' },
];

/** The three choices that change how PIE Trader trades. Java's Risk Engine enforces all of them. */
export const TradingSetup: React.FC<{ onSaved: () => Promise<void> | void }> = ({ onSaved }) => {
  const [before, setBefore] = useState<TraderProfile | null | undefined>(undefined);
  const [amount, setAmount] = useState('');
  const [approve, setApprove] = useState(false);
  const [style, setStyle] = useState<TradingSetupInput['tradingStyle'] | null>(null);
  const [trades, setTrades] = useState(2);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    pieApi.getProfile().then(
      ({ profile }) => {
        if (!active) return;
        setBefore(profile);
        if (!profile) return;
        setAmount(String(profile.approvedCapitalInr || ''));
        setStyle(profile.tradingStyle);
        setTrades(Math.min(3, profile.maxTradesPerDay));
      },
      (err: Error) => active && setError(err.message)
    );
    return () => {
      active = false;
    };
  }, []);

  if (before === undefined) return <p className="text-sm">{error || 'Loading…'}</p>;
  const inr = Number(amount);
  const amountOk = Number.isInteger(inr) && inr >= MIN_APPROVED_INR && inr <= MAX_APPROVED_INR;
  const isNew = inr !== before?.approvedCapitalInr;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!style) {
      setError('Choose how you want to trade.');
      return;
    }
    setBusy(true);
    setError('');
    setNote('');
    try {
      const { profile } = await pieApi.saveTradingSetup({ approvedCapitalInr: inr, approveAmount: approve, tradingStyle: style, maxTradesPerDay: trades });
      setBefore(profile);
      setApprove(false);
      setNote('Saved. It counts from the next trade.');
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your choices could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-5 text-sm">
      <div className="space-y-2">
        <label className="block font-semibold">
          Most money PIE Trader may use (₹)
          <input
            type="number" inputMode="numeric" required min={MIN_APPROVED_INR} max={MAX_APPROVED_INR} step={1} value={amount}
            onChange={(e) => { setAmount(e.target.value); setApprove(false); }}
            className="mt-1 block w-full min-h-[44px] rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent px-3 font-normal"
          />
        </label>
        {amountOk && <p>Trading stops for the day at a loss of <strong>{rupees(dailyLossLimitInr(inr))}</strong>.</p>}
        {amountOk && isNew && (
          <label className="flex min-h-[44px] items-center gap-3 cursor-pointer">
            <input type="checkbox" required checked={approve} onChange={(e) => setApprove(e.target.checked)} className="h-5 w-5 shrink-0" />
            I approve up to {rupees(inr)}, and no more
          </label>
        )}
      </div>
      <fieldset className="space-y-2">
        <legend className="font-semibold">How do you want to trade?</legend>
        {STYLES.map((s) => (
          <label key={s.value} className={`block ${choice(style === s.value)}`}>
            <input type="radio" name="style" className="sr-only" checked={style === s.value} onChange={() => setStyle(s.value)} />
            <span className="font-medium">{s.name}</span>
            <span className="block text-slate-600 dark:text-slate-300">{s.note}</span>
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend className="mb-2 font-semibold">Most trades in a day</legend>
        <div className="flex gap-2">
          {[1, 2, 3].map((n) => (
            <label key={n} className={`flex items-center ${choice(trades === n)}`}>
              <input type="radio" name="trades" className="sr-only" checked={trades === n} onChange={() => setTrades(n)} />
              {n}
            </label>
          ))}
        </div>
      </fieldset>
      {error && <p role="alert" className="text-rose-700 dark:text-rose-300">{error}</p>}
      {note && <p role="status" className="text-emerald-700 dark:text-emerald-300">{note}</p>}
      <button type="submit" disabled={busy} className="min-h-[44px] rounded-lg bg-sky-700 px-5 font-semibold text-white cursor-pointer disabled:opacity-60">
        {busy ? 'Saving…' : 'Save'}
      </button>
    </form>
  );
};

export const TradingSetupDialog: React.FC<{ onSaved: () => Promise<void> | void; onClose: () => void }> = ({ onSaved, onClose }) => (
  <Dialog title="Set your trading limits" onClose={onClose}>
    <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">Your broker is connected. PIE Trader takes no trade until you choose these.</p>
    <TradingSetup onSaved={onSaved} />
  </Dialog>
);
