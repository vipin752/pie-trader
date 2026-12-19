import React, { useCallback } from 'react';
import { pieApi, type EvidenceItem, type PlayCard, type PlanTime, type Selector } from '../services/pieApiClient';
import { Chip, Stat, type Tone } from './Look';
import { usePolling } from './TradingDesk';

/** The parts of a decision. Each answers its own question: what is known, which plan fits, what it costs, and whether it is allowed. */

export const NAMES: Record<string, string> = {
  order_block_15m: '15-minute order block', confirmation: 'Break of structure or pattern', volume_spread: 'Volume agrees', liquidity_sweep: 'Liquidity sweep', bias: 'Day, week and month all this way',
  session_flow: 'Session flow', daily_trend: 'Daily trend', weekly_trend: 'Weekly trend', discount_or_premium: 'Good side of the range', fair_value_gap: 'Unfilled fair value gap', fii_dii: 'FII and DII', fii_positions: 'FII index futures',
};
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const price = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Cards stored before the items existed have only yes, no or not known. */
export const itemsOf = (d: PlayCard['detail']): EvidenceItem[] =>
  d.items ?? Object.entries(d.evidence).map(([name, v]) => ({ name, state: v === null ? 'MISSING' : 'AVAILABLE', for: v, source: '', timeframe: '', at: null }));

const look = (i: EvidenceItem): [string, Tone] =>
  i.state === 'MISSING' ? ['Missing', 'warn'] : i.state === 'STALE' ? ['Too old', 'warn'] : i.state === 'NOT APPLICABLE' ? ['Does not apply', 'soft'] : i.state === 'INVALID' ? ['Invalid', 'down']
    : i.state === 'CONFLICTING' ? ['Against', 'down'] : i.for ? ['For', 'up'] : ['Not seen', 'soft'];

export const Evidence: React.FC<{ items: EvidenceItem[] }> = ({ items }) => (
  <details className="well p-3">
    <summary className="cursor-pointer font-semibold">Evidence: {items.filter((i) => i.for).length} for, {items.filter((i) => i.state === 'CONFLICTING').length} against, {items.filter((i) => i.state === 'MISSING' || i.state === 'STALE').length} missing or too old</summary>
    <ul className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-2">
      {items.map((i) => {
        const [word, tone] = look(i);
        return <li key={i.name} className="flex items-start justify-between gap-3 border-t border-line pt-2"><span>{NAMES[i.name] ?? i.name}{i.source && <span className="block text-xs text-soft">{i.source}, {i.timeframe}{i.at && (i.at.length > 10 ? `, ${i.at.slice(11, 16)}` : `, published for ${i.at}`)}</span>}</span><Chip tone={tone}>{word}</Chip></li>;
      })}
    </ul>
  </details>
);

const percent = (n: number) => `${Math.round(n * 100)}%`;
const inTime = (t: PlanTime): string => t.state === 'NOT_ENOUGH_DATA' ? `Time to the target: not enough data (${t.trades} trades).`
  : `${percent(t.in_time!)} of ${t.trades} earlier trades reached the last target within ${t.minutes_left} minutes. Stopped first: ${percent(t.stop_first!)}.`;
const left = (l: Record<string, number>): string => {
  const out = Object.entries(l).filter(([, n]) => n > 0).map(([why, n]) => `${n} ${why}`);
  return out.length ? ` Not counted: ${out.join(', ')}.` : '';
};

export const PlanChoice: React.FC<{ s: Selector }> = ({ s }) => (
  <details className="well p-3">
    <summary className="cursor-pointer"><span className="font-semibold">Plan chosen: {s.plan === 'WAIT' ? 'wait' : `1:${s.plan}`}.</span> {s.why}</summary>
    <div className="mt-3 space-y-3">
      <div className="grid gap-3 md:grid-cols-3">
        {Object.entries(s.plans).map(([n, p]) => (
          <div key={n} className="space-y-1">
            <p className="flex items-center gap-2 font-semibold">1:{n} <Chip tone={p.fits ? 'up' : 'soft'}>{p.fits ? 'Fits' : 'Does not fit'}</Chip></p>
            {p.eligibility?.cost != null && <p className="text-xs text-soft">{p.eligibility.lots} lots, {inr(p.eligibility.cost)}</p>}
            <ul className="space-y-1 text-xs">{p.for.map((t) => <li key={t}><span className="text-up">For:</span> {t}</li>)}{p.against.map((t) => <li key={t}><span className="text-warn">Against:</span> {t}</li>)}</ul>
            {p.time && <p className="text-xs text-soft">{inTime(p.time)}</p>}
          </div>
        ))}
      </div>
      {s.evidence && <p className="text-xs">{s.evidence.trades ? `Evidence: ${s.evidence.trades} finished option trades, ${s.evidence.from} to ${s.evidence.to}, each on its own option’s prices.` : 'Evidence: no finished option trade yet, so 1:3 stays the standard.'}{left(s.evidence.left_out)}</p>}
      {s.contract && <p className="text-xs">Option: {s.contract.underlying} {s.contract.strike} {s.contract.opt}, ends {s.contract.expiry}, lot of {s.contract.lot}. Entry {price(s.contract.entry)}, stop {price(s.contract.stop)}.</p>}
      <p className="text-xs"><strong>The setup is over if:</strong> {s.invalid_if.join(' ')}</p>
      <p className="text-xs text-soft">A recommendation, not a permission. The Risk Engine decides.</p>
    </div>
  </details>
);

/** Lots, rupees and the Risk Engine's answer for a card that can still be bought. */
export const InRupees: React.FC<{ symbol: string; card: PlayCard['card'] }> = ({ symbol, card }) => {
  const { option, expiry, entry, stop, play } = card;
  const ask = useCallback(() => pieApi.getCard(symbol, { option, expiry, entry, stop, play } as PlayCard['card']), [symbol, option, expiry, entry, stop, play]);
  const { value: c, error } = usePolling(ask, true, 10_000);
  if (error && !c) return <p role="alert" className="text-warn">The card’s cost is not known: {error}</p>;
  if (!c) return <p className="text-soft">Asking the Risk Engine…</p>;
  return (
    <div className="space-y-3 border-b border-line pb-4">
      <div className="flex flex-wrap items-center gap-2"><Chip tone={c.allowed ? 'up' : 'down'}>{c.allowed ? 'Risk Engine: allowed now' : 'Risk Engine: refused'}</Chip>{!c.live && <span className="text-xs text-warn">No live price now. Worked out from the card’s entry price.</span>}</div>
      {c.play !== play && <p className="text-warn">The selector recommends 1:{play}. With your approved money and style this is traded as 1:{c.play}.</p>}
      {c.reasons.length > 0 && <ul className="list-disc pl-5">{c.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
      {c.lots > 0 && c.risk > 0 && (
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Buy" note={`${c.lots} lots of ${c.lotSize}, plan 1:${c.play}`}>{c.quantity} units</Stat>
          <Stat label="Money needed" note={`at ${price(c.price)}`}>{inr(c.cost)}</Stat>
          <Stat label="Lost at the stop" tone="text-down" note={`${c.stopPercent.toFixed(1)}% of the price, with ${inr(c.chargesAtStop)} charges`}>{inr(c.risk + c.chargesAtStop + (c.spreadCost ?? 0))}</Stat>
          <Stat label="Won at the last target" tone="text-up" note={`after ${inr(c.chargesAtTarget)} charges`}>{inr(c.reward - c.chargesAtTarget - (c.spreadCost ?? 0))}</Stat>
          <Stat label="Reward for each rupee of risk" note="after charges and spread">{c.netRatio.toFixed(2)}</Stat>
          <Stat label="Lost between buy and sell price">{c.spreadCost === null ? 'Not known' : inr(c.spreadCost)}</Stat>
        </dl>
      )}
      <p className="text-xs text-soft">Estimate. The order itself asks the Risk Engine again.</p>
    </div>
  );
};
