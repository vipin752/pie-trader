import React from 'react';
import type { PlayCard, TodaysPlays } from '../services/pieApiClient';

const EVIDENCE: [string, string][] = [
  ['order_block_15m', '15-minute order block'],
  ['confirmation', 'Break of structure'],
  ['volume_spread', 'Volume agrees'],
  ['liquidity_sweep', 'Liquidity sweep'],
  ['bias', 'Day, week and month bias'],
  ['session_flow', 'Session flow'],
  ['daily_trend', 'Daily trend'],
  ['weekly_trend', 'Weekly trend'],
  ['discount_or_premium', 'Good side of the range'],
  ['fair_value_gap', 'Unfilled fair value gap'],
  ['fii_dii', 'FII and DII'],
  ['fii_positions', 'FII index futures'],
];
const BIAS: Record<string, string> = { CE: 'up', PE: 'down' };
const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const time = (iso: string) => iso.slice(11, 16);

/** Today's setups from the chart engine, and how often each play worked before. */
export const PlayCards: React.FC<{ today: TodaysPlays | null; error: string; waiting: string }> = ({ today, error, waiting }) => {
  return (
    <section aria-labelledby="plays-title" className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 space-y-4">
      <div>
        <h2 id="plays-title" className="font-display text-lg font-bold">Today’s NIFTY 50 plays</h2>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          From live charts. Only you can see this, because the prices come from your own Angel One account.
        </p>
      </div>
      {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p>}
      {!error && !today && <p className="text-sm">Loading…</p>}
      {today && today.cards.length === 0 && (
        <p className="text-sm">
          {today.last_candle ? 'No setup yet today. PIE Trader takes a trade only when every rule is met.' : waiting}
        </p>
      )}
      {today?.cards.map((c) => <Card key={c.id} c={c} />)}
      {today?.past && today.past.length > 0 && (
        <div className="space-y-1 text-sm">
          <h3 className="font-semibold">Last setups in the past prices</h3>
          <p className="text-slate-600 dark:text-slate-300">What the same rules found, measured on the index chart. These were not traded.</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left tabular-nums">
              <thead className="text-slate-600 dark:text-slate-300"><tr>{['Found', 'Side', 'NIFTY entry', 'Stop', 'Score', 'Best play'].map((h) => <th key={h} className="py-1 pr-4 font-medium">{h}</th>)}</tr></thead>
              <tbody>
                {today.past.map((s) => (
                  <tr key={s.id} className="border-t border-slate-200 dark:border-slate-800">
                    <td className="py-2 pr-4">{new Date(s.found_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, {time(s.found_at)}</td>
                    <td className="pr-4">{s.side === 'CE' ? 'Call' : 'Put'}</td>
                    <td className="pr-4">{rupees(s.entry).slice(1)}</td><td className="pr-4">{rupees(s.stop).slice(1)}</td><td className="pr-4">{s.score}</td>
                    <td>{ending(s)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {today && <p className="text-xs text-slate-600 dark:text-slate-300">Past setups measured: {today.history}</p>}
    </section>
  );
};

function ending({ plays, outcome }: NonNullable<TodaysPlays['past']>[number]): string {
  const hit = plays.filter((n) => outcome[n]?.hit).at(-1);
  const r = outcome[hit ?? plays[0] ?? 3]?.r ?? 0;
  return hit ? `1:${hit} reached` : r > 0 ? `ended early, +${r}R` : r < 0 ? `stopped, ${r}R` : 'ended at the buying price';
}

const Card: React.FC<{ c: PlayCard }> = ({ c }) => {
  const { card, detail } = c;
  const past = card.probability;
  return (
    <article className="rounded-xl border border-slate-200 dark:border-slate-700 p-4 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">
          {time(c.found_at)} · {card.option ? `Buy ${card.option}` : `${c.side === 'CE' ? 'Call' : 'Put'} setup`}
        </h3>
        <span className="text-sm">Evidence score {c.score}/100</span>
      </div>
      {card.traded && card.entry && card.stop ? (
        <p className="text-sm">
          Entry {rupees(card.entry)} · Stop {rupees(card.stop)} · Valid until {time(card.valid_until)} · Plan sent for <strong>1:{card.play}</strong>
        </p>
      ) : (
        <p className="text-sm">Not traded: {card.reason}</p>
      )}
      {card.option_detail?.delta != null && (
        <p className="text-xs">
          Delta {card.option_detail.delta} · gamma {card.option_detail.gamma} · time costs ₹{Math.abs(card.option_detail.theta_hour ?? 0)} an hour · IV {card.option_detail.iv}%
          {card.option_detail.pcr != null && ` · put to call ratio ${card.option_detail.pcr} · writers moved ${Math.abs(card.option_detail.writers ?? 0)}% towards ${(card.option_detail.writers ?? 0) > 0 ? 'calls' : 'puts'}`}
        </p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[3, 6, 10].map((n) => {
          const offered = detail.plays.includes(n);
          const p = past.plays[n];
          const result = c.outcome?.[n];
          return (
            <div key={n} className={`rounded-lg border p-3 text-sm space-y-1 ${n === card.play ? 'border-sky-500' : 'border-slate-200 dark:border-slate-700'}`}>
              <div className="font-semibold">1:{n}{card.targets?.[n] ? ` · target ${rupees(card.targets[n])}` : ''}</div>
              {n > 3 && <div className="text-xs">{n === 6 ? '6 lots, from ₹2 lakh approved' : `10 lots, from ₹${card.expiry_day ? 2 : 3} lakh approved`}</div>}
              {!offered ? (
                <div>No room to this target today.</div>
              ) : p ? (
                <div>
                  Reached in <strong>{Math.round(p.probability * 100)}%</strong> of {past.history} {past.basis}
                  <span className="block text-xs">Likely range {Math.round(p.low * 100)}–{Math.round(p.high * 100)}% · average {p.average_r > 0 ? '+' : ''}{p.average_r}R</span>
                </div>
              ) : (
                <div>Not enough history ({past.history} of 30 setups).</div>
              )}
              {result && offered && <div className="text-xs">Result on the index chart: {result.hit ? 'target reached' : 'ended early'}, {result.r > 0 ? '+' : ''}{result.r}R</div>}
            </div>
          );
        })}
      </div>
      {detail.context && (
        <p className="text-xs">
          {detail.context.session ? `Session ${detail.context.session}` : 'Between sessions'} · Bias:{' '}
          {(['day', 'week', 'month'] as const).map((k) => `${k} ${BIAS[detail.context?.bias[k] ?? ''] ?? 'not clear'}`).join(', ')} · India VIX{' '}
          {detail.context.vix == null ? 'not known' : `${detail.context.vix.toFixed(2)} (${detail.context.mood})`}
        </p>
      )}
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {EVIDENCE.map(([key, label]) => {
          const v = detail.evidence[key];
          return <li key={key}>{v === true ? '✓' : v === false ? '✗' : '–'} {label}{v == null ? ' (not known)' : ''}</li>;
        })}
      </ul>
    </article>
  );
};
