import React, { useEffect, useState } from 'react';
import { pieApi, type TraderProfileInput } from '../services/pieApiClient';
import { RISK_PROFILE_PRESETS } from '../engine/pieEngine';
import { dailyLossLimitInr, MAX_APPROVED_INR, MIN_APPROVED_INR } from '../engine/approvedCapital';
import type { IndexSymbol, RiskProfile } from '../types/pie';

const INSTRUMENTS: IndexSymbol[] = ['NIFTY 50', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX'];
const START: TraderProfileInput = {
  approvedCapitalInr: Number.NaN, // The client decides; nothing is suggested.
  experience: 'beginner',
  instruments: ['NIFTY 50'],
  timeframe: '15m',
  riskPreference: 'Conservative',
  maxTradesPerDay: 2,
  avoidExpiryDay: true,
  avoidOvernight: true,
  aiStyle: 'brief',
};

const optionClass = (active: boolean) =>
  `min-h-[44px] px-4 py-2 rounded-lg border text-sm cursor-pointer inline-flex items-center gap-2 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-sky-500 ${
    active
      ? 'border-sky-500 bg-sky-500/10 text-sky-700 dark:text-sky-300 font-semibold'
      : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
  }`;

function Choice<T extends string>(props: {
  legend: string;
  name: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">{props.legend}</legend>
      <div className="flex flex-wrap gap-2">
        {props.options.map((option) => (
          <label key={option.value} className={optionClass(props.value === option.value)}>
            <input
              type="radio"
              className="sr-only"
              name={props.name}
              checked={props.value === option.value}
              onChange={() => props.onChange(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export const ProfileForm: React.FC<{ submitLabel: string; onSaved: () => Promise<void> | void }> = ({ submitLabel, onSaved }) => {
  const [form, setForm] = useState<TraderProfileInput | null>(null);
  const [version, setVersion] = useState(0);
  const [approved, setApproved] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    pieApi
      .getProfile()
      .then(({ profile }) => {
        if (!active) return;
        setForm({ ...START, ...profile });
        setApproved(profile?.approvedCapitalInr ?? 0);
        setVersion(profile?.version ?? 0);
      })
      .catch((err) => active && setError(err instanceof Error ? err.message : 'Your profile could not be loaded.'));
    return () => {
      active = false;
    };
  }, []);

  if (!form) return <p className="text-sm text-slate-500">{error || 'Loading your profile...'}</p>;

  const set = (patch: Partial<TraderProfileInput>) => setForm({ ...form, ...patch });
  const limit = RISK_PROFILE_PRESETS[form.riskPreference];
  const amount = form.approvedCapitalInr;
  const amountOk = amount >= MIN_APPROVED_INR && amount <= MAX_APPROVED_INR;
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { profile } = await pieApi.saveProfile(form);
      setVersion(profile.version);
      setApproved(profile.approvedCapitalInr);
      setForm({ ...START, ...profile });
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your profile could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={save}
      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-900 dark:text-slate-100 p-6 space-y-6"
    >
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Amount PIE Trader may use</legend>
        <label className="flex flex-wrap items-center gap-3 text-sm">
          <span>Approved amount (₹)</span>
          <input
            type="number"
            inputMode="numeric"
            min={MIN_APPROVED_INR}
            max={MAX_APPROVED_INR}
            step={1}
            required
            value={Number.isNaN(amount) ? '' : amount}
            onChange={(e) => set({ approvedCapitalInr: e.target.valueAsNumber, approveAmount: false })}
            className="w-44 min-h-[44px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
          />
        </label>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          The rest of your broker balance is never used.
          {amountOk && (
            <>
              {' '}
              Trading stops for the day at a loss of <strong>₹{dailyLossLimitInr(amount).toLocaleString('en-IN')}</strong>.
            </>
          )}
        </p>
        {amountOk && amount !== approved && (
          <label className="flex items-center gap-2 text-sm min-h-[44px]">
            <input type="checkbox" required checked={form.approveAmount === true} onChange={(e) => set({ approveAmount: e.target.checked })} />
            I approve PIE Trader to use up to ₹{amount.toLocaleString('en-IN')}, and no more
          </label>
        )}
      </fieldset>
      <Choice
        legend="Your experience with options"
        name="experience"
        value={form.experience}
        options={[
          { value: 'beginner', label: 'Beginner' },
          { value: 'intermediate', label: 'Intermediate' },
          { value: 'advanced', label: 'Advanced' },
        ]}
        onChange={(experience) => set({ experience })}
      />
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">Indices you follow</legend>
        <div className="flex flex-wrap gap-2">
          {INSTRUMENTS.map((symbol) => {
            const active = form.instruments.includes(symbol);
            return (
              <label key={symbol} className={optionClass(active)}>
                <input
                  type="checkbox"
                  checked={active}
                  onChange={() =>
                    set({ instruments: active ? form.instruments.filter((s) => s !== symbol) : [...form.instruments, symbol] })
                  }
                />
                {symbol}
              </label>
            );
          })}
        </div>
      </fieldset>
      <Choice
        legend="Main timeframe"
        name="timeframe"
        value={form.timeframe}
        options={[
          { value: '5m', label: '5 minutes' },
          { value: '15m', label: '15 minutes' },
          { value: '1h', label: '1 hour' },
          { value: '1d', label: '1 day' },
        ]}
        onChange={(timeframe) => set({ timeframe })}
      />
      <div className="space-y-2">
        <Choice<RiskProfile>
          legend="Risk level"
          name="risk"
          value={form.riskPreference}
          options={(['Conservative', 'Moderate', 'Aggressive'] as const).map((value) => ({ value, label: value }))}
          onChange={(riskPreference) => set({ riskPreference })}
        />
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Platform limits: {limit.maxRiskPerTradePct}% of capital per trade, {limit.maxTradesPerDay} trades a day. Your own rules can only make these stricter.
        </p>
      </div>
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Your rules</legend>
        <label className="flex flex-wrap items-center gap-3 text-sm">
          <span>Most trades in a day</span>
          <input
            type="number"
            min={1}
            max={20}
            required
            value={Number.isNaN(form.maxTradesPerDay) ? '' : form.maxTradesPerDay}
            onChange={(e) => set({ maxTradesPerDay: e.target.valueAsNumber })}
            className="w-20 min-h-[44px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
          />
        </label>
        <label className="flex items-center gap-2 text-sm min-h-[44px]">
          <input type="checkbox" checked={form.avoidExpiryDay} onChange={(e) => set({ avoidExpiryDay: e.target.checked })} />
          Do not buy options on expiry day
        </label>
        <label className="flex items-center gap-2 text-sm min-h-[44px]">
          <input type="checkbox" checked={form.avoidOvernight} onChange={(e) => set({ avoidOvernight: e.target.checked })} />
          Do not hold positions overnight
        </label>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          The expiry-day and overnight rules are saved now. They will be checked once paper trading on live prices opens.
        </p>
      </fieldset>
      <Choice
        legend="How the assistant should answer"
        name="ai"
        value={form.aiStyle}
        options={[
          { value: 'brief', label: 'Short' },
          { value: 'detailed', label: 'Detailed' },
          { value: 'coach', label: 'Like a coach' },
        ]}
        onChange={(aiStyle) => set({ aiStyle })}
      />
      {error && (
        <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <button
          type="submit"
          disabled={busy}
          className="min-h-[48px] px-6 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold text-sm cursor-pointer disabled:opacity-60"
        >
          {busy ? 'Saving...' : submitLabel}
        </button>
        {version > 0 && <span className="text-xs text-slate-500 dark:text-slate-400">Version {version} is in force</span>}
      </div>
    </form>
  );
};
