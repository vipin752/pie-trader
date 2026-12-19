import React, { useState } from 'react';
import { pieApi, type Desk, type PlayCard, type TodaysPlays } from '../services/pieApiClient';
import { CardResearch } from './CardResearch';
import { TwoCharts, type Line } from './Charts';
import { Evidence, InRupees, itemsOf, PlanChoice } from './Decision';
import { Card as Box, Chip, Stat } from './Look';
import { usePolling } from './TradingDesk';

const BIAS: Record<string, string> = { CE: 'up', PE: 'down' };
const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const time = (iso: string) => iso.slice(11, 16);

/** Today's setups from the chart engine, newest first as the engine gives them. */
export const PlayCards: React.FC<{ today: TodaysPlays | null; error: string; waiting: string; open: Desk['positions'] }> = ({ today, error, waiting, open }) => (
  <section aria-label="Today’s NIFTY 50 plays" className="space-y-4 text-sm">
    {error && <p role="alert" className="text-down">{error}</p>}
    {!error && !today && <p>Loading…</p>}
    {today && today.cards.length === 0 && (
      <div className="card space-y-1 p-5">
        <p className="text-base font-bold">{today.last_candle ? 'Wait: no setup yet today' : 'Wait: no prices yet'}</p>
        <p>{today.last_candle ? 'PIE Trader takes a trade only when every rule is met.' : waiting}</p>
      </div>
    )}
    {today?.cards.map((c) => <Card key={c.id} c={c} filled={open.some((p) => p.symbol === today.symbol && p.option === c.card.option && c.card.traded)} />)}
  </section>
);

/** The indices PIE Trader does not trade yet: their side and setups, to look at. */
export const WatchedIndices: React.FC = () => {
  const { value, error } = usePolling(pieApi.getWatched, true, 15_000);
  return (
    <section aria-label="Other indices" className="space-y-4 text-sm">
      <p className="card border-warn/50 p-4"><strong>Watch only.</strong> The same rules run on these indices, but they are not tested on their past days yet, so PIE Trader never buys them by itself.</p>
      {error && !value && <p role="alert" className="text-down">{error}</p>}
      {value?.map((w) => {
        const side = w.view?.side;
        return (
          <div key={w.symbol} className="space-y-3">
            <div className="card flex flex-wrap items-center justify-between gap-3 p-4">
              <h3 className="text-base font-bold">{w.symbol}</h3>
              <span className="text-soft">{w.view?.day ? `${new Date(`${w.view.day}T00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}, ${w.cards.length} setups` : 'No prices yet'}</span>
              <Chip tone={side === 'CE' ? 'up' : side === 'PE' ? 'down' : 'soft'}>{side === 'CE' ? '▲ Bullish' : side === 'PE' ? '▼ Bearish' : 'No clear side'}</Chip>
            </div>
            {w.cards.map((c) => <Card key={c.id} c={c} symbol={w.symbol} filled={false} />)}
          </div>
        );
      })}
    </section>
  );
};

/** What the same rules found in the past prices. */
export const PastSetups: React.FC<{ today: TodaysPlays | null; error: string }> = ({ today, error }) => (
  <Box id="setups-title" title="Last setups in the past prices">
    <p className="text-soft">What the same rules found, measured on the index chart. These were not traded.{today && ` Setups measured: ${today.history}.`}</p>
    {error && <p role="alert" className="text-down">{error}</p>}
    {!today?.past?.length && !error && <p>{today ? 'None yet. They appear once the past prices are loaded.' : 'Loading…'}</p>}
    {today?.past && today.past.length > 0 && (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-left tabular-nums">
          <thead className="text-xs text-soft"><tr>{['Found', 'Side', 'NIFTY entry', 'Stop', 'Score', 'Best play'].map((h) => <th key={h} className="py-2 pr-4 font-medium">{h}</th>)}</tr></thead>
          <tbody>
            {today.past.map((s) => (
              <tr key={s.id} className="border-t border-line">
                <td className="py-2.5 pr-4">{new Date(s.found_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, {time(s.found_at)}</td>
                <td className="pr-4">{s.side === 'CE' ? 'Call' : 'Put'}</td>
                <td className="pr-4">{rupees(s.entry).slice(1)}</td><td className="pr-4">{rupees(s.stop).slice(1)}</td><td className="pr-4">{s.score}</td>
                <td>{ending(s)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </Box>
);

const planLines = ({ entry, stop, targets }: PlayCard['card']): Line[] => [
  ...(entry ? [{ name: 'Entry', price: entry, tone: 'accent' as const }] : []),
  ...(stop ? [{ name: 'Stop', price: stop, tone: 'down' as const }] : []),
  ...Object.entries(targets ?? {}).map(([n, price]) => ({ name: `1:${n}`, price, tone: 'up' as const })),
];

function ending({ plays, outcome }: NonNullable<TodaysPlays['past']>[number]): string {
  const hit = plays.filter((n) => outcome[n]?.hit).at(-1);
  const r = outcome[hit ?? plays[0] ?? 3]?.r ?? 0;
  return hit ? `1:${hit} reached` : r > 0 ? `ended early, +${r}R` : r < 0 ? `stopped, ${r}R` : 'ended at the buying price';
}

/** `history`: from the board. Such a card tells what happened, asks the Risk Engine nothing and can order nothing. */
export const Card: React.FC<{ c: PlayCard; filled: boolean; symbol?: string; history?: { chip: React.ReactNode; why: string; children: React.ReactNode } }> = ({ c, filled, symbol = 'NIFTY', history }) => {
  const [charts, setCharts] = useState(false);
  const [research, setResearch] = useState(false);
  const { card, detail } = c;
  const past = card.probability;
  const known = Object.values(detail.evidence).filter((v) => v != null).length;
  const refused = c.answer && c.answer.state !== 'OPENED' ? c.answer.message : null;
  const over = new Date(card.valid_until).getTime() < Date.now();
  return (
    <article className="card space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Chip tone={c.side === 'CE' ? 'up' : 'down'}>{c.side === 'CE' ? '▲ Bullish' : '▼ Bearish'}</Chip>
            {card.play && <Chip tone="accent">1:{card.play} plan</Chip>}
            {history ? history.chip : <Chip tone={filled ? 'up' : !card.traded || refused ? 'soft' : c.answer ? 'up' : over ? 'warn' : 'accent'}>{filled ? 'Filled on paper' : !card.traded || refused ? 'Rejected' : c.answer ? 'Bought on paper, finished' : over ? `Expired at ${time(card.valid_until)}` : `Candidate until ${time(card.valid_until)}`}</Chip>}
          </div>
          <h3 className="text-lg font-bold">{card.option ? `${symbol} ${card.option}` : `${symbol} ${c.side === 'CE' ? 'call' : 'put'} setup`}</h3>
          <p className="text-xs text-soft">Found at {time(c.found_at)} · setup {c.id.slice(0, 8)}</p>
        </div>
        <dl className="sm:text-right"><Stat label="Evidence score" note={detail.coverage != null ? `${detail.coverage}% of the evidence known` : `${known} of 12 checks known`}>{c.score}/100</Stat></dl>
      </div>
      {history ? <p>{history.why}</p> : (!card.traded || refused) && <p>Why not: {refused ?? card.reason}</p>}
      {history?.children}
      {card.selector && <PlanChoice s={card.selector} />}
      {card.entry && card.stop && (
        <dl className="grid grid-cols-2 gap-4 border-y border-line py-4 sm:grid-cols-5">
          <Stat label="Entry">{rupees(card.entry)}</Stat><Stat label="Stop" tone="text-down" note={`${(((card.entry - card.stop) / card.entry) * 100).toFixed(1)}%, ${rupees(card.entry - card.stop)} a unit`}>{rupees(card.stop)}</Stat>
          {Object.entries(card.targets ?? {}).map(([n, at]) => <Stat key={n} label={`Target 1:${n}`} tone="text-up">{rupees(at)}</Stat>)}
        </dl>
      )}
      {card.option && card.entry && card.stop && card.play && !over && !history && <InRupees symbol={symbol} card={card} />}
      {card.option_detail?.delta != null && (
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-5">
          <Stat label="Delta">{card.option_detail.delta}</Stat><Stat label="Gamma">{card.option_detail.gamma ?? '–'}</Stat>
          <Stat label="Time costs, an hour">₹{Math.abs(card.option_detail.theta_hour ?? 0)}</Stat><Stat label="IV">{card.option_detail.iv}%</Stat>
          <Stat label="Put to call ratio" note={card.option_detail.writers != null ? `writers ${Math.abs(card.option_detail.writers)}% towards ${card.option_detail.writers > 0 ? 'calls' : 'puts'}` : 'writers not known'}>{card.option_detail.pcr ?? 'Not known'}</Stat>
        </dl>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[3, 6, 10].map((n) => {
          const offered = detail.plays.includes(n);
          const p = past.plays[n];
          const result = c.outcome?.[n];
          return (
            <div key={n} className={`well space-y-1 p-3 ${n === card.play ? '!border-accent' : ''}`}>
              <div className="font-semibold">1:{n}{card.targets?.[n] ? ` · target ${rupees(card.targets[n])}` : ''}</div>
              {n > 3 && <div className="text-xs">{n === 6 ? '6 lots, from ₹2 lakh approved' : `10 lots, from ₹${card.expiry_day ? 2 : 3} lakh approved`}</div>}
              {!offered ? (
                <div>No room to this target today.</div>
              ) : p ? (
                <div>
                  Reached in <strong>{Math.round(p.probability * 100)}%</strong> of {p.trades ?? past.history} {past.basis}
                  <span className="block text-xs">Likely range {Math.round(p.low * 100)}–{Math.round(p.high * 100)}% · average {p.average_r > 0 ? '+' : ''}{p.average_r}R</span>
                </div>
              ) : (
                <div>Not enough history yet: 30 finished option trades with room for it are needed.</div>
              )}
              {result && offered && <div className="text-xs">Result on the index chart: {result.hit ? 'target reached' : 'ended early'}, {result.r > 0 ? '+' : ''}{result.r}R</div>}
            </div>
          );
        })}
      </div>
      {detail.context && (
        <p className="text-xs">
          {detail.context.session ? `Session ${detail.context.session}` : 'Between sessions'} ·{detail.context.confidence && ` ${detail.context.confidence.charts} of ${detail.context.confidence.of} charts this way ·`} Last finished:{' '}
          {(['day', 'week', 'month'] as const).map((k) => `${k} ${BIAS[detail.context?.bias[k] ?? ''] ?? 'not clear'}`).join(', ')} · India VIX{' '}
          {detail.context.vix == null ? 'not known' : `${detail.context.vix.toFixed(2)} (${detail.context.mood})`}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <button type="button" aria-expanded={charts} onClick={() => setCharts((v) => !v)} className="min-h-[44px] rounded-lg border border-edge px-4 font-semibold cursor-pointer hover:bg-raised">{charts ? 'Hide the charts' : 'Show both charts of this moment'}</button>
        <button type="button" aria-expanded={research} onClick={() => setResearch((v) => !v)} className="min-h-[44px] rounded-lg border border-edge px-4 font-semibold cursor-pointer hover:bg-raised">{research ? 'Hide targets and strikes' : 'Targets and strikes'}</button>
      </div>
      {research && <CardResearch id={c.id} />}
      {charts && <TwoCharts symbol={symbol} option={card.option} expiry={card.expiry} until={c.found_at.slice(0, 19)} plan={planLines(card)} />}
      <Evidence items={itemsOf(detail)} />
    </article>
  );
};
