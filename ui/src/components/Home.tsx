import React, { useCallback } from 'react';
import { pieApi, type CardStatus } from '../services/pieApiClient';
import type { PrimaryWorkspaceTab } from '../types/pie';
import { Card, Chip, Page, Stat, type Tone } from './Look';
import { AngelOnePanel } from './AngelOnePanel';
import { noCandles, Prices, usePolling } from './TradingDesk';
import { Story, useStructure, way } from './Zones';

const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const price = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
const NAMES: [CardStatus, string][] = [['AVAILABLE', 'Available'], ['EXECUTED_PAPER', 'Executed on paper'], ['EXECUTED_LIVE', 'Executed live'], ['MISSED', 'Missed'], ['REFUSED', 'Refused by a rule'], ['INVALIDATED', 'Invalidated'], ['SKIPPED', 'Skipped'], ['EXPIRED', 'Expired']];
const LINK = 'min-h-[44px] rounded-lg border border-edge px-4 text-sm font-semibold cursor-pointer hover:bg-raised';

/** The day on one page. Every figure is read from where it is decided; nothing is worked out here. */
export const Home: React.FC<{ go: (tab: PrimaryWorkspaceTab) => void }> = ({ go }) => {
  const desk = usePolling(pieApi.getDesk, true);
  const connected = desk.value?.brokerConnected === true;
  const prices = usePolling(pieApi.getLivePrices, connected);
  const chart = useStructure('15');
  const cards = usePolling(useCallback(() => pieApi.getCardWeek(''), []), true, 15_000);
  const v = chart.value && !chart.value.error ? chart.value : null;
  const w = cards.value, day = w?.days.find((d) => d.day === w.selected), m = desk.value?.money, open = desk.value?.positions ?? [];
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const old = v && v.at.slice(0, 10) !== today ? `${new Date(v.at).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}, historical` : null;
  const bought = day?.cards.flatMap((c) => (c.execution ? [c.execution] : [])) ?? [], done = bought.filter((x) => x.net !== null);
  const steps: [string, string, Tone][] = [
    ['Broker', connected ? 'Connected' : 'Not connected', connected ? 'up' : 'down'],
    ['Prices', { LIVE: 'Live', STALE: 'Old', OPTIONS_ONLY: 'Index closed', CLOSED: 'Market closed', DISCONNECTED: 'None' }[desk.value?.market?.state ?? 'DISCONNECTED'], desk.value?.market?.state === 'LIVE' ? 'up' : 'warn'],
    ['Limits', desk.value?.moneyState === 'READY' ? 'Approved' : desk.value?.moneyState === 'NOT_APPROVED' ? 'Not set' : 'Not known', desk.value?.moneyState === 'READY' ? 'up' : 'down'],
    ['Orders', 'Paper only', 'accent'],
  ];
  return (
    <Page title="Home" aside={new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })}>
      {desk.error && <p role="alert" className="text-sm text-down">{desk.error}</p>}
      <dl className="card grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">{steps.map(([name, is, t]) => <div key={name}><dt className="text-xs text-soft">{name}</dt><dd className="mt-1"><Chip tone={t}>{is}</Chip></dd></div>)}</dl>
      {desk.value && !connected && <AngelOnePanel onConnected={desk.again} />}
      {connected && <Prices live={prices.value} error={prices.error} state={desk.value?.market?.state} />}
      <div className="grid items-start gap-5 lg:grid-cols-3">
        <Card id="home-cards" title={day && day.day !== today ? `Trade cards of ${new Date(`${day.day}T00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}` : 'Trade cards today'}>
          {cards.error && !w && <p role="alert" className="text-down">{cards.error}</p>}
          {day && day.cards.length === 0 && <p>No card. A card appears only when a setup is confirmed.</p>}
          {day && day.cards.length > 0 && <ul className="divide-y divide-line">{NAMES.filter(([s]) => day.cards.some((c) => c.status === s)).map(([s, name]) => <li key={s} className="flex justify-between gap-3 py-2"><span>{name}</span><span className="num font-semibold">{day.cards.filter((c) => c.status === s).length}</span></li>)}</ul>}
          <button type="button" onClick={() => go('cards')} className={LINK}>Open the trade cards</button>
        </Card>
        <Card id="home-trades" title="Paper trades">
          {open.length === 0 ? <p>No open position.</p> : open.map((p) => <div key={p.symbol + p.since} className="well flex justify-between gap-3 p-3"><span className="font-semibold">{p.symbol} {p.option}<span className="block text-xs font-normal text-soft">1:{p.play}, {p.quantity} of {p.bought} left</span></span><span className={`num font-bold ${p.pnl > 0 ? 'text-up' : p.pnl < 0 ? 'text-down' : ''}`}>{signed(p.pnl)}</span></div>)}
          {done.length > 0 && <p>Closed on this day: {done.length}, {signed(done.reduce((sum, x) => sum + x.net!, 0))} after charges.</p>}
          <button type="button" onClick={() => go('trades')} className={LINK}>Open trade management</button>
        </Card>
        <Card id="home-money" title="Capital and risk" aside={m && <Chip tone={m.canStillLose <= 0 || m.trades >= m.maxTrades ? 'warn' : 'up'}>{m.canStillLose <= 0 ? 'Loss limit reached' : m.trades >= m.maxTrades ? 'All trades taken' : 'Within limits'}</Chip>}>
          {m ? <dl className="grid grid-cols-2 gap-4"><Stat label="Approved">{rupees(m.approved)}</Stat><Stat label="Today, on paper" tone={m.booked + m.open < 0 ? 'text-down' : m.booked + m.open > 0 ? 'text-up' : undefined}>{signed(m.booked + m.open)}</Stat><Stat label="Can still lose">{rupees(m.canStillLose)}</Stat><Stat label="Trades today">{`${m.trades} of ${m.maxTrades}`}</Stat></dl>
            : <p>{desk.value?.moneyState === 'NOT_APPROVED' ? 'You have not set your limits yet, so no trade is possible.' : 'The limits are not known.'}</p>}
          <button type="button" onClick={() => go('capital')} className={LINK}>Open risk and capital</button>
        </Card>
      </div>
      {v ? <Story v={v} old={old} /> : <p className="card p-5 text-sm">{chart.error || chart.value?.error || noCandles(desk.value)}</p>}
      {v && (
        <Card id="home-liquidity" title="Nearest zones, 15 minutes" aside={<span className="text-xs text-soft">larger chart: {way(v.parentTrend)}</span>}>
          <ul className="grid gap-x-8 sm:grid-cols-2">{v.zones.slice(0, 6).map((z) => <li key={z.kind + z.created + z.top} className="flex justify-between gap-3 border-t border-line py-2"><span>{z.kind}<span className="text-soft">, {z.touches ? `touched ${z.touches} times` : 'fresh'}</span></span><span className={`num ${z.side === 'CE' ? 'text-up' : 'text-down'}`}>{price(z.bottom)} to {price(z.top)}</span></li>)}</ul>
          <button type="button" onClick={() => go('zones')} className={LINK}>Open zone and structure</button>
        </Card>
      )}
    </Page>
  );
};
