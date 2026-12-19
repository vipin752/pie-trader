import React, { useCallback, useState } from 'react';
import { pieApi, type BoardCard, type CardStatus } from '../services/pieApiClient';
import { Chip, Page, Stat, Tabs, type Tone } from './Look';
import { Card } from './PlayCards';
import { usePolling } from './TradingDesk';

const STATUS: Record<CardStatus, [string, Tone]> = {
  AVAILABLE: ['Available', 'accent'], EXECUTED_PAPER: ['Executed, paper', 'up'], EXECUTED_LIVE: ['Executed, live', 'up'], SKIPPED: ['Skipped', 'soft'],
  MISSED: ['Missed opportunity', 'warn'], REFUSED: ['Refused by a rule', 'soft'], INVALIDATED: ['Invalidated', 'down'], EXPIRED: ['Expired', 'soft'],
};
const date = (iso: string, how: Intl.DateTimeFormatOptions) => new Date(`${iso}T00:00`).toLocaleDateString('en-IN', how);
const price = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
const BUTTON = 'min-h-[44px] rounded-lg border border-edge px-4 text-sm font-semibold cursor-pointer hover:bg-raised disabled:opacity-40 disabled:cursor-default';

/** Every card of a week, bought or not. A card here tells what happened; none of them can be bought. */
export const CardBoard: React.FC = () => {
  const [week, setWeek] = useState('');
  const [chosen, setChosen] = useState('');
  const [only, setOnly] = useState<CardStatus | ''>('');
  const ask = useCallback(() => pieApi.getCardWeek(week), [week]);
  const { value, error, again } = usePolling(ask, true, 15_000);
  // While another week loads, the old cards must not stand under its name.
  const w = value && (!week || value.monday === week) ? value : null;
  const go = (to: string) => { setWeek(to); setChosen(''); setOnly(''); };
  const open = w && (w.days.find((d) => d.day === chosen) ?? w.days.find((d) => d.day === w.selected));
  const there = open ? [...new Set(open.cards.map((c) => c.status))] : [];
  const shown = open?.cards.filter((c) => !only || c.status === only) ?? [];
  return (
    <Page title="Trade cards" aside={w && `Week of ${date(w.monday, { day: 'numeric', month: 'long', year: 'numeric' })}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-soft">Every card that was found stays here under its day, whether it was bought or not.</p>
        <div className="flex gap-2">
          <button type="button" disabled={!w?.earlier} onClick={() => go(w!.earlier!)} className={BUTTON}>Earlier week</button>
          <button type="button" disabled={!w?.later} onClick={() => go(w!.later!)} className={BUTTON}>Later week</button>
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-down">{error} {w && 'The cards below are the last ones received.'}</p>}
      {!w && !error && <p className="text-sm">Loading the cards…</p>}
      {w && open && (
        <Tabs label="Trading days" active={open.day} onSelect={(d) => { setChosen(d); setOnly(''); }}
          tabs={w.days.map((d) => ({ id: d.day, name: `${date(d.day, { weekday: 'long', day: 'numeric', month: 'short' })}${d.day === w.today ? ', today' : ''}${d.trading ? '' : ', special session'}`, count: d.cards.length }))}>
          {there.length > 1 && (
            <label className="block text-sm">Status
              <select value={only} onChange={(e) => setOnly(e.target.value as CardStatus | '')} className="ml-2 min-h-[44px] rounded-lg border border-edge bg-field px-3">
                <option value="">All ({open.cards.length})</option>
                {there.map((s) => <option key={s} value={s}>{STATUS[s][0]} ({open.cards.filter((c) => c.status === s).length})</option>)}
              </select>
            </label>
          )}
          {open.cards.length === 0 && (
            <div className="card space-y-1 p-5 text-sm">
              <p className="text-base font-bold">{open.day > w.today ? 'This day has not come yet' : 'No card on this day'}</p>
              <p>{open.day > w.today ? 'Its cards will appear here.' : 'No setup met every rule, or PIE Trader was not running.'}</p>
            </div>
          )}
          {shown.map((c) => <Stored key={c.card.id} c={c} onSkip={async () => { await pieApi.skipCard(c.card.id); await again(); }} />)}
        </Tabs>
      )}
    </Page>
  );
};

const Stored: React.FC<{ c: BoardCard; onSkip: () => Promise<void> }> = ({ c, onSkip }) => {
  const [problem, setProblem] = useState('');
  const x = c.execution, results = Object.entries(c.card.outcome ?? {});
  return (
    <Card c={c.card} symbol={c.card.symbol} filled={false} history={{
      chip: <Chip tone={STATUS[c.status][1]}>{STATUS[c.status][0]}</Chip>,
      why: c.why,
      children: (
        <>
          {x && (
            <dl className="grid grid-cols-2 gap-4 border-y border-line py-4 sm:grid-cols-4">
              <Stat label="Really bought at" note={`${x.lots} lots, ${x.quantity} units`}>{x.entry === null ? 'Not known' : price(x.entry)}</Stat>
              <Stat label={x.open ? 'Still open' : 'Last sale at'}>{x.open ? `${x.quantity - x.sold} units` : x.exit === null ? 'Not known' : price(x.exit)}</Stat>
              <Stat label="Charges">{x.charges === null ? 'After the close' : price(x.charges)}</Stat>
              <Stat label="Result after charges" tone={x.net === null ? '' : x.net > 0 ? 'text-up' : 'text-down'} note="from the record of the paper trade">{x.net === null ? 'Open' : signed(x.net)}</Stat>
            </dl>
          )}
          {!x && results.length > 0 && <p className="text-soft">Not bought, so it is in no result. On the index chart this setup would have ended: {results.filter(([n]) => c.card.detail.plays.includes(Number(n))).map(([n, r]) => `1:${n} ${r.hit ? 'reached' : `${r.r > 0 ? '+' : ''}${r.r}R`}`).join(', ') || 'without room for a plan'}.</p>}
          <ol aria-label="What happened to this card" className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
            {c.steps.map((s, i) => <li key={i} title={s.note}><span className="num text-soft">{s.at.slice(11, 16)}</span> <span className="font-semibold">{s.what}</span></li>)}
          </ol>
          {c.maySkip && <button type="button" onClick={() => void onSkip().catch((e: Error) => setProblem(e.message))} className={BUTTON}>Skip this card</button>}
          {problem && <p role="alert" className="text-down">{problem}</p>}
        </>
      ),
    }} />
  );
};
