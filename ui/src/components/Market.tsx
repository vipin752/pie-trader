import React from 'react';
import { pieApi } from '../services/pieApiClient';
import { Card, Chip, Stat } from './Look';
import { usePolling } from './TradingDesk';

const num = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percent = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(2)}%`;
const tone = (n: number) => (n > 0 ? 'text-up' : n < 0 ? 'text-down' : '');

/** How the last day closed, and what the next opening did after such days. */
export const OpeningOutlook: React.FC = () => {
  const { value: o, error } = usePolling(pieApi.getOutlook, true, 60_000);
  return (
    <Card id="outlook-title" title="The next opening" aside={o && !o.error ? <Chip tone={o.finished ? 'soft' : 'warn'}>{o.finished ? `Close of ${new Date(`${o.day}T00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}` : 'The day still runs'}</Chip> : undefined}>
      {error && !o && <p role="alert" className="text-down">{error}</p>}
      {!o && !error && <p>Loading…</p>}
      {o?.error && <p>{o.error}</p>}
      {o && !o.error && (
        <>
          <p className="text-xl font-bold">NIFTY closed <span className={tone(o.change_pct)}>{percent(o.change_pct)}</span> at <span className="num">{num(o.close)}</span></p>
          <p>It closed {o.place_pct}% of the way from the day’s low to its high.</p>
          {o.measured && (
            <>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat label="Next day opened higher">{`${o.measured.opens_higher}%`}</Stat><Stat label="Rose after the opening">{`${o.measured.rises_after_open}%`}</Stat><Stat label="Closed higher">{`${o.measured.closes_higher}%`}</Stat><Stat label="Days like this" note={o.measured.period}>{o.measured.days.toLocaleString('en-IN')}</Stat>
              </dl>
              <p>The close says something about the <strong>opening</strong>. After the opening, price rose about as often as it fell, so this is no reason to buy a call or a put.</p>
            </>
          )}
        </>
      )}
    </Card>
  );
};

export const MarketAround: React.FC = () => {
  const { value: w, error } = usePolling(pieApi.getWide, true, 60_000);
  const largest = Math.max(0.5, ...(w?.sectors.map((s) => Math.abs(s.changePct ?? 0)) ?? []));
  return (
    <Card id="around-title" title="Sectors, big shares and the world" aside={w && <span className="text-xs text-soft">Angel One, read at {new Date(w.readAt).toLocaleTimeString('en-IN')}</span>}>
      {error && !w && <p>{error}</p>}
      {!w && !error && <p>Loading…</p>}
      {w && (
        <>
          <div className="grid gap-6 lg:grid-cols-2">
            <div>
              <h3 className="mb-2 font-semibold">Sectors against the day before</h3>
              <ul className="space-y-1.5">{[...w.sectors].sort((a, b) => (b.changePct ?? -99) - (a.changePct ?? -99)).map((s) => (
                <li key={s.name} className="grid grid-cols-[9rem_1fr_4rem] items-center gap-3"><span>{s.name}</span>
                  <span className="relative h-2 rounded-full bg-raised" aria-hidden="true">{s.changePct !== null && <span className={`absolute inset-y-0 rounded-full ${s.changePct >= 0 ? 'left-1/2 bg-up' : 'right-1/2 bg-down'}`} style={{ width: `${(Math.abs(s.changePct) / largest) * 50}%` }} />}</span>
                  <span className={`num text-right ${tone(s.changePct ?? 0)}`}>{s.changePct === null ? '–' : percent(s.changePct)}</span></li>
              ))}</ul>
            </div>
            <div className="space-y-5">
              <div>
                <h3 className="mb-2 font-semibold">Big NIFTY shares</h3>
                {w.shares.counted === 0 ? <p>No share price now.</p> : <>
                <p className="text-xl font-bold"><span className="text-up">{w.shares.up} up</span>, <span className="text-down">{w.shares.down} down</span></p>
                <p className="text-soft">{w.shares.counted} of {w.shares.asked} shares had a price.</p>
                <p className="mt-2">Strongest: {w.shares.best.map((s) => `${s.name} ${percent(s.changePct ?? 0)}`).join(', ')}. Weakest: {w.shares.worst.map((s) => `${s.name} ${percent(s.changePct ?? 0)}`).join(', ')}.</p>
                </>}
              </div>
              <div>
                <h3 className="mb-2 font-semibold">World, as far as Angel One has it</h3>
                <ul className="divide-y divide-line">{w.cues.map((c) => <li key={c.name} className="flex justify-between gap-3 py-2"><span>{c.name}</span>{c.price === null ? <span className="text-soft">{c.note}</span> : <span className="num">{num(c.price)} <span className={tone(c.changePct ?? 0)}>{percent(c.changePct ?? 0)}</span></span>}</li>)}</ul>
              </div>
            </div>
          </div>
          <p className="text-xs text-soft">Shown to understand the day. These values do not change a trade or its score.</p>
        </>
      )}
    </Card>
  );
};
