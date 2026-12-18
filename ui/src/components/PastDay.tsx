import React, { useState } from 'react';
import { Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { pieApi, type PastDay as Day, type PastTrade } from '../services/pieApiClient';

const money = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}₹${Math.abs(n).toLocaleString('en-IN')}`;
const price = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const time = (iso: string) => iso.slice(11, 16);
const tone = (n: number) => (n > 0 ? 'text-up' : n < 0 ? 'text-down' : '');
const SIDE = { CE: 'up, so only calls are looked at', PE: 'down, so only puts are looked at' };
const FIELD = 'block mt-1 rounded-lg border border-edge bg-transparent px-3 py-2 text-sm';

/** Pick a past day, and a strike if you like: what PIE Trader would have bought, and how it would have ended. */
export const PastDay: React.FC = () => {
  const [day, setDay] = useState('');
  const [strike, setStrike] = useState('');
  const [type, setType] = useState<'CE' | 'PE'>('CE');
  const [result, setResult] = useState<Day | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const check = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setResult(null);
    try {
      setResult(await pieApi.getPastDay(day, strike, type));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That day could not be checked.');
    }
    setBusy(false);
  };

  return (
    <section aria-labelledby="past-title" className="card p-4 sm:p-5 space-y-4">
      <div>
        <h2 id="past-title" className="text-base font-bold">Check a past day</h2>
        <p className="text-sm text-soft">
          See what PIE Trader’s rules would have bought on that day, and whether it made or lost money.
        </p>
      </div>
      <form onSubmit={check} className="flex flex-wrap items-end gap-3">
        <label className="text-sm">Day<input type="date" required value={day} onChange={(e) => setDay(e.target.value)} className={FIELD} /></label>
        <label className="text-sm">NIFTY strike (optional)
          <input inputMode="numeric" pattern="[0-9]{4,6}" title="A strike such as 25900" placeholder="25900" value={strike} onChange={(e) => setStrike(e.target.value.trim())} className={`${FIELD} w-36`} />
        </label>
        <label className="text-sm">Type
          <select value={type} onChange={(e) => setType(e.target.value as 'CE' | 'PE')} className={FIELD}><option value="CE">Call (CE)</option><option value="PE">Put (PE)</option></select>
        </label>
        <button type="submit" disabled={busy} className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{busy ? 'Checking…' : 'Check this day'}</button>
      </form>
      {error && <p role="alert" className="text-sm text-down">{error}</p>}
      {result && <Result d={result} />}
    </section>
  );
};

export const Result: React.FC<{ d: Day }> = ({ d }) => {
  const taken = d.trades.filter((t) => t.trade);
  return (
    <div className="space-y-4">
      <div className="space-y-1 text-sm">
        <p className="text-base font-semibold">
          {taken.length ? <>{taken.length} trade{taken.length > 1 ? 's' : ''}, result <span className={tone(d.result)}>{money(d.result)}</span> with {taken[0].trade!.lots} lots</> : 'No trade on this day'}
        </p>
        <p>The five charts at the close: <strong>{d.side ? SIDE[d.side] : 'not agreed'}</strong>. During the day the side can change.</p>
        <p>NIFTY opened at {price(d.open)}, high {price(d.high)}, low {price(d.low)}, closed at {price(d.close)}.{d.yesterday && ` The day before: high ${price(d.yesterday[0])}, low ${price(d.yesterday[1])}.`}</p>
        {d.expiry_day && <p>This was an expiry day: only a 1:10 trade with 10 lots is allowed, and it needs ₹2 lakh approved.</p>}
        {d.higher_high != null && d.lower_low != null && <p>Earlier 15-minute higher high {price(d.higher_high)}, lower low {price(d.lower_low)}.</p>}
      </div>
      {d.trades.map((t) => <Trade key={t.at + t.side} t={t} strike={d.strike?.option} />)}
      {!taken.length && Object.keys(d.not_taken).length > 0 && (
        <div className="text-sm">
          <p className="font-semibold">Why possible entries were refused</p>
          <ul className="list-disc pl-5">{Object.entries(d.not_taken).map(([why, n]) => <li key={why}>{why} ({n} times)</li>)}</ul>
        </div>
      )}
      {d.strike && <Strike s={d.strike} trades={taken} />}
      <p className="text-xs text-soft">
        Education only. The rules see nothing later than each minute, and ₹1 a unit is taken off for charges. One good day does not prove a rule: many days together do.
      </p>
    </div>
  );
};

const Trade: React.FC<{ t: PastTrade; strike?: string }> = ({ t, strike }) => (
  <article className="well p-4 space-y-2 text-sm">
    <h3 className="font-semibold">
      {time(t.at)} · {t.option ? `Buy ${t.option}` : `${t.side === 'CE' ? 'Call' : 'Put'} setup, not traded`}
      {t.trade && <span className={`ml-2 ${tone(t.trade.result)}`}>{money(t.trade.result)}</span>}
    </h3>
    {t.reason && <p>{t.reason}</p>}
    {t.writers != null && <p>Option writers moved {Math.abs(t.writers)}% towards {t.writers > 0 ? 'calls' : 'puts'} in the last 30 minutes. Put to call ratio {t.pcr}.</p>}
    {t.trade && (
      <>
        <p>Needs ₹{t.trade.cost.toLocaleString('en-IN')} for {t.trade.lots} lots. At the first stop it loses about ₹{t.trade.risk.toLocaleString('en-IN')}.</p>
        <ol className="space-y-1">{t.trade.steps.map((s) => <li key={s.at + s.what}>{time(s.at)} · {s.what} · ₹{price(s.price)}</li>)}</ol>
      </>
    )}
    {t.bigger?.map((b) => <p key={b.play}>As a 1:{b.play} trade with {b.lots} lots: <span className={tone(b.result)}>{money(b.result)}</span></p>)}
    {t.yours && t.option !== strike && (
      <p>With your {strike}: {t.yours.reason ? `not possible, ${t.yours.reason}.` : <span className={tone(t.yours.result ?? 0)}>{money(t.yours.result ?? 0)}</span>}</p>
    )}
  </article>
);

const Strike: React.FC<{ s: NonNullable<Day['strike']>; trades: PastTrade[] }> = ({ s, trades }) => {
  if (!s.prices) return <p className="text-sm">{s.option}: {s.error}</p>;
  const rise = s.biggest_rise;
  return (
    <div className="space-y-2 text-sm">
      <p className="font-semibold">{s.option} on that day</p>
      <div className="h-56" role="img" aria-label={`Price of ${s.option} through the day`}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={s.prices.map(([at, p]) => ({ at: time(at), p }))} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <XAxis dataKey="at" minTickGap={50} tick={{ fontSize: 11, fill: 'var(--pie-soft)' }} stroke="var(--pie-line)" />
            <YAxis domain={['auto', 'auto']} width={48} tick={{ fontSize: 11, fill: 'var(--pie-soft)' }} stroke="var(--pie-line)" />
            <Tooltip contentStyle={{ background: 'var(--pie-panel)', border: '1px solid var(--pie-line)', borderRadius: 8 }} formatter={(v) => [`₹${v}`, s.option]} />
            {trades.map((t, i) => <ReferenceLine key={t.at} x={time(t.at)} stroke="var(--pie-warn)" strokeDasharray="4 3" label={i ? undefined : { value: 'PIE entry', fontSize: 11, fill: 'var(--pie-warn)', position: 'insideTopLeft' }} />)}
            <Line dataKey="p" dot={false} stroke="var(--pie-accent)" strokeWidth={2} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      {rise && <p>Its biggest rise: ₹{price(rise.from)} at {time(rise.from_at)} to ₹{price(rise.to)} at {time(rise.to_at)}. This is only known afterwards; nobody could plan it.</p>}
    </div>
  );
};
