import React from 'react';
import { pieApi, type MissedTrade } from '../services/pieApiClient';
import { usePolling } from './TradingDesk';

const SMALL = 'text-slate-600 dark:text-slate-300';
const time = (iso: string) => iso.slice(11, 16);
const price = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}₹${Math.abs(n).toLocaleString('en-IN')}`;
const tone = (n: number) => (n > 0 ? 'text-emerald-700 dark:text-emerald-300' : n < 0 ? 'text-rose-700 dark:text-rose-300' : '');

/** Trade cards of the last trading day that expired before they were taken. */
export const MissedTrades: React.FC<{ ready: boolean }> = ({ ready }) => {
  const { value, error } = usePolling(pieApi.getMissedTrades, ready, 60_000);
  if (!ready) return null;
  const today = value?.day === new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const name = value?.day && !today ? `Missed on ${new Date(`${value.day}T00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}` : 'Missed today';
  const why = Object.entries(value?.not_taken ?? {});
  return (
    <section aria-labelledby="missed-title" className="space-y-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 text-sm">
      <div>
        <h2 id="missed-title" className="font-display text-lg font-bold">{name}</h2>
        <p className={SMALL}>Trade cards that expired before they were taken. Each one is valid for 5 minutes.</p>
      </div>
      {error && <p role="alert" className="text-rose-700 dark:text-rose-300">{error}</p>}
      {!value && !error && <p>Checking every minute of the day. This takes a few seconds…</p>}
      {value?.error && <p>{value.error}</p>}
      {value && !value.error && value.trades.length === 0 && (
        <>
          <p>No trade card was missed. No setup met every rule{value.side ? '' : ', and the day had no clear direction'}.</p>
          {why.length > 0 && <div><p className="font-semibold">Why possible entries were refused</p><ul className="list-disc pl-5">{why.map(([reason, n]) => <li key={reason}>{reason} ({n} times)</li>)}</ul></div>}
        </>
      )}
      {value && value.trades.length > 0 && <div className="grid gap-4 lg:grid-cols-2">{value.trades.map((t) => <Card key={t.at + t.side} t={t} />)}</div>}
    </section>
  );
};

const Card: React.FC<{ t: MissedTrade }> = ({ t }) => (
  <article className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-700 p-4">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-base font-semibold">{t.option ? `NIFTY ${t.option}` : `NIFTY ${t.side === 'CE' ? 'call' : 'put'} setup`}</h3>
      <span className="font-medium text-amber-700 dark:text-amber-300">Expired at {time(t.expired_at)}</span>
    </div>
    <dl className="grid grid-cols-3 gap-3 tabular-nums">
      <div><dt className={SMALL}>Entry</dt><dd className="font-semibold">{t.entry ? price(t.entry) : `NIFTY ${t.index}`}</dd></div>
      <div><dt className={SMALL}>Stop</dt><dd className="font-semibold">{t.stop ? price(t.stop) : `NIFTY ${t.index_stop}`}</dd></div>
      {Object.entries(t.targets ?? {}).map(([n, at]) => <div key={n}><dt className={SMALL}>Target 1:{n}</dt><dd className="font-semibold">{price(at)}</dd></div>)}
      <div><dt className={SMALL}>Found at</dt><dd>{time(t.at)}</dd></div>
      <div><dt className={SMALL}>Score</dt><dd>{t.score} of 100</dd></div>
    </dl>
    {t.trade && (
      <p>
        {t.running ? 'It would still be open, now at ' : 'It would have ended with '}
        <strong className={tone(t.trade.result)}>{signed(t.trade.result)}</strong> on {t.trade.lots} lots.{!t.running && ` ${t.trade.steps.at(-1)!.what} at ${time(t.trade.ended)}.`}
      </p>
    )}
    {t.reason && <p>This one would not have been traded: {t.reason}</p>}
    <p className={SMALL}>Why it was missed: {t.why_missed}</p>
  </article>
);
