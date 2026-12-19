import React, { useEffect, useState } from 'react';
import { pieApi, type CardPlan } from '../services/pieApiClient';
import { Chip, Stat } from './Look';

const price = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}₹${Math.abs(n).toLocaleString('en-IN')}`;
const HEAD = 'py-2 pr-4 font-medium';

/** Three targets from real levels, and the strikes side by side. Research: the approved plan and its sales stay as they are. */
export const CardResearch: React.FC<{ id: string }> = ({ id }) => {
  const [p, setP] = useState<CardPlan | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let here = true;
    pieApi.getCardPlan(id).then((v) => here && setP(v), (e: Error) => here && setError(e.message));
    return () => { here = false; };
  }, [id]);
  if (error) return <p role="alert" className="text-down">{error}</p>;
  if (!p) return <p>Working out the targets from the stored prices…</p>;
  if (p.error) return <p>{p.error}</p>;
  return (
    <div className="space-y-5 border-y border-line py-4">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2"><h4 className="text-base font-bold">Where it could go</h4><Chip tone="warn">Research, not the plan</Chip></div>
        {p.warning && <p className="font-semibold text-warn">{p.warning}</p>}
        <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left tabular-nums">
          <thead className="text-xs text-soft"><tr>{['Tier', 'Target on NIFTY', 'Away', 'Times the stop', 'Option there, estimated', `Result of ${p.option?.lots ?? ''} lots after charges`, 'The same in risks', 'Days that moved so far', 'Book, left'].map((h) => <th key={h} className={HEAD}>{h}</th>)}</tr></thead>
          <tbody>{p.rows.map((r) => (
            <tr key={r.tier} className="border-t border-line align-top [&>td]:py-2.5">
              <td className="py-2.5 pr-4 font-semibold !font-sans">{r.tier}</td>
              {r.price === undefined ? <td colSpan={8} className="!font-sans text-soft">Not available. {r.reason}</td> : (
                <>
                  <td className="pr-4"><span className="font-semibold">{price(r.price)}</span><span className="block max-w-56 text-xs !font-sans text-soft">{r.names!.slice(0, 3).join(', ')}</span>{!r.available && <span className="block text-xs !font-sans text-warn">Not available. {r.reason}</span>}</td>
                  <td className="pr-4">{price(r.points!)}</td><td className="pr-4">{r.r!.toFixed(1)}</td><td className="pr-4">{r.premium === undefined ? '–' : `₹${price(r.premium)}`}</td>
                  <td className={`pr-4 ${(r.net ?? 0) > 0 ? 'text-up' : ''}`}>{r.net === undefined ? '–' : signed(r.net)}</td><td className="pr-4">{r.net_r === undefined ? '–' : `${r.net_r.toFixed(2)} R`}</td>
                  <td className="pr-4">{r.past!.days ? <>{r.past!.reached} of {r.past!.days}{r.past!.minutes !== null && <span className="block text-xs !font-sans text-soft">half within {r.past!.minutes} min</span>}</> : '–'}</td>
                  <td>{r.book === undefined ? '–' : `${r.book}, ${r.left}`}</td>
                </>
              )}
            </tr>
          ))}</tbody>
        </table></div>
        {p.in_the_way.length > 0 && <p>Nearer than the stop, so in the way and no target: {p.in_the_way.map((t) => `${price(t.price)} (${t.names[0]})`).join(', ')}.</p>}
        {p.beyond && <p><strong>1:X potential:</strong> the farthest known level that one of the last days reached in this time is {price(p.beyond.price)} ({p.beyond.names[0]}), {p.beyond.r} times the stop away. The exit plan does not change for it.</p>}
        <dl className="grid gap-4 sm:grid-cols-3"><Stat label="Pullback">{p.pullback.kind}</Stat><Stat label="Time until everything is sold">{p.minutes_left} min</Stat><Stat label="VWAP then" note={p.vwap?.source ?? 'the future’s volume is not stored for the whole day'}>{p.vwap ? price(p.vwap.price) : 'Not known'}</Stat></dl>
        <ul className="list-disc pl-5 text-soft">{p.pullback.why.map((w) => <li key={w}>{w}</li>)}</ul>
      </div>
      <div className="space-y-3">
        <h4 className="text-base font-bold">The strikes side by side{p.strikes.expiry && `, ending ${new Date(`${p.strikes.expiry}T00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`}</h4>
        {p.strikes.rows.length > 0 && (
          <div className="overflow-x-auto"><table className="w-full min-w-[1000px] text-left tabular-nums">
            <thead className="text-xs text-soft"><tr>{['Option', 'Price', 'Stop', 'Risk', 'At the first target', 'Reward for risk', 'Delta', 'Gamma', 'Theta, an hour', 'Vega', 'IV', 'OI, last 30 min or since 9:15', 'Why or why not'].map((h) => <th key={h} className={HEAD}>{h}</th>)}</tr></thead>
            <tbody>{p.strikes.rows.map((s) => (
              <tr key={s.option} className={`border-t border-line ${s.chosen ? 'bg-accent/10' : ''}`}>
                <td className="py-2.5 pr-4"><span className="font-semibold">{s.option}</span><span className="block text-xs !font-sans text-soft">{s.where}{s.chosen && ', chosen'}</span></td>
                <td className="pr-4">{s.price === undefined ? '–' : price(s.price)}</td><td className="pr-4">{s.stop === undefined ? '–' : price(s.stop)}</td><td className="pr-4">{s.risk_pct === undefined ? '–' : `${s.risk_pct}%`}</td><td className="pr-4">{s.at_target === undefined ? '–' : price(s.at_target)}</td>
                <td className="pr-4">{s.reward?.toFixed(2) ?? '–'}</td><td className="pr-4">{s.delta?.toFixed(2) ?? '–'}</td><td className="pr-4">{s.gamma ?? '–'}</td><td className="pr-4">{s.theta_hour ?? '–'}</td><td className="pr-4">{s.vega ?? '–'}</td><td className="pr-4">{s.iv === undefined ? '–' : `${s.iv}%`}</td>
                <td className="pr-4">{s.oi_change_pct == null ? '–' : `${s.oi_change_pct > 0 ? '+' : ''}${s.oi_change_pct}%`}</td><td className="!font-sans">{s.verdict}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        <p className="text-xs text-soft">{p.strikes.note}</p>
      </div>
      <p className="text-xs text-soft">Option prices at a target are a model with today’s volatility and the usual time. “Days that moved so far” counts every day from this minute to 3:10, not only days with a setup. The gap between buying and selling price is not in it.</p>
    </div>
  );
};
