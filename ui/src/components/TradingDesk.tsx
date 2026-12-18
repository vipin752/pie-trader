import React, { useCallback, useEffect, useState } from 'react';
import { pieApi, type Desk, type LivePrices, type MarketView, type TodaysPlays } from '../services/pieApiClient';
import { AngelOnePanel } from './AngelOnePanel';
import { Dialog } from './Dialog';
import { MissedTrades } from './MissedTrades';
import { ManualOrder } from './ManualOrder';
import { PastDay } from './PastDay';
import { PlayCards } from './PlayCards';
import { TradingSetupDialog } from './TradingSetup';

const REFRESH_MS = 5_000;
const CARD = 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 text-sm';
const SMALL = 'text-slate-600 dark:text-slate-300';
const num = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const signed = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
const tone = (n: number) => (n > 0 ? 'text-emerald-700 dark:text-emerald-300' : n < 0 ? 'text-rose-700 dark:text-rose-300' : '');
const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });

/** Asks again a few seconds after each answer, so slow answers cannot pile up. Keeps the last good value. */
export function usePolling<T>(ask: () => Promise<T>, on: boolean, everyMs = REFRESH_MS): { value: T | null; error: string; again: () => Promise<void> } {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState('');
  const again = useCallback(
    () => ask().then((next) => { setValue(next); setError(''); }, (err: Error) => setError(err.message)),
    [ask]
  );
  useEffect(() => {
    if (!on) {
      setValue(null);
      setError('');
      return undefined;
    }
    let active = true;
    let timer = 0;
    const tick = async () => {
      await again();
      if (active) timer = window.setTimeout(tick, everyMs);
    };
    void tick();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [again, on, everyMs]);
  return { value, error, again };
}

/** The owner's dashboard, in the order a trading day is decided: market, side, setup, money, positions. Real values only. */
export const TradingDesk: React.FC<{ onSetupSaved: () => Promise<void> | void }> = ({ onSetupSaved }) => {
  const desk = usePolling(pieApi.getDesk, true);
  const connected = desk.value?.brokerConnected === true;
  const prices = usePolling(pieApi.getLivePrices, connected);
  const plays = usePolling(pieApi.getTodaysPlays, true);
  const [setup, setSetup] = useState<'auto' | 'open' | 'closed'>('auto');
  const notSet = desk.value?.moneyState === 'NOT_APPROVED';

  return (
    <div className="space-y-5">
      <h1 className="font-display text-xl font-bold">Trading desk</h1>
      {desk.error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{desk.error} {desk.value && 'The values below are the last ones received.'}</p>}
      {!desk.value && !desk.error && <p className="text-sm">Loading…</p>}
      {desk.value && !connected && (
        <div className="space-y-2">
          <p className="text-sm">Connect your broker to see live values. Angel One ends every login at night, so this is needed once each trading day.</p>
          <AngelOnePanel onConnected={desk.again} />
        </div>
      )}
      {connected && <Prices live={prices.value} error={prices.error} />}
      <div className="grid gap-5 lg:grid-cols-2">
        <Side today={plays.value} waiting={noCandles(desk.value)} />
        {desk.value && <Money desk={desk.value} onSetup={() => setSetup('open')} />}
      </div>
      {desk.value && <Positions desk={desk.value} onClosed={desk.again} />}
      <PlayCards today={plays.value} error={plays.error} waiting={noCandles(desk.value)} />
      <MissedTrades ready={Boolean(plays.value?.last_candle)} />
      <ManualOrder />
      <PastDay />
      {/* News, FII and DII are on the Market Intel page. */}
      {(setup === 'open' || (setup === 'auto' && connected && notSet)) && (
        <TradingSetupDialog
          onClose={() => setSetup('closed')}
          onSaved={async () => {
            setSetup('closed');
            await Promise.all([desk.again(), onSetupSaved()]);
          }}
        />
      )}
    </div>
  );
};

export const Prices: React.FC<{ live: LivePrices | null; error: string; source?: string }> = ({ live, error, source = 'your Angel One account' }) => (
  <section aria-label="Live index prices" className="space-y-1">
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {live?.prices.map(({ index, price, close }) => {
        const change = price !== null && close !== null ? ((price - close) / close) * 100 : null;
        return (
          <div key={index} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] px-4 py-3">
            <dt className={`text-xs ${SMALL}`}>{index}</dt>
            <dd className="text-lg font-semibold tabular-nums">{price === null ? 'No price' : num(price)}</dd>
            {change !== null && <dd className={`text-xs tabular-nums ${tone(change)}`}>{change > 0 ? '+' : change < 0 ? '−' : ''}{Math.abs(change).toFixed(2)}% today</dd>}
          </div>
        );
      })}
    </dl>
    {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p>}
    <p className={`text-xs ${SMALL}`}>{live ? `From ${source} at ${new Date(live.fetchedAt).toLocaleTimeString('en-IN')}.` : !error && 'Loading prices…'}</p>
  </section>
);

const NAME = { CE: 'up', PE: 'down' } as const;
const SESSIONS = ['9:15 to 10:30', '11:30 to 1:00', '1:30 to 3:00'];

function sideInWords(view: MarketView): { title: string; why: string } {
  if (view.side) {
    const beyond = view.opening ? ` and the market opened ${view.side === 'CE' ? 'above' : 'below'} the old level` : '';
    const bias = Object.values(view.bias).some(Boolean) ? `The larger trend points ${NAME[view.side]}` : 'The larger trend is not clear';
    return { title: view.side === 'CE' ? 'Calls only' : 'Puts only', why: `${bias}${beyond}.` };
  }
  return view.agree
    ? { title: 'No clear side', why: 'Neither the larger trend nor the opening shows a direction, so there is no trade.' }
    : { title: 'No trade today', why: 'The larger trend and the opening point in different directions.' };
}

/** Why there is no side and no setup yet. */
export function noCandles(desk: Desk | null): string {
  const past = desk?.pastPrices;
  if (!desk?.brokerConnected || !past) return 'Connect Angel One, then PIE Trader loads the last six months of NIFTY prices and decides the side.';
  if (past.state === 'FAILED') return `The past prices could not be loaded: ${past.problem} Then connect Angel One again.`;
  if (past.state === 'LOADING') return `Loading the last six months of NIFTY prices: ${past.candles.toLocaleString('en-IN')} minutes so far. This takes a minute or two.`;
  return `${past.candles.toLocaleString('en-IN')} minutes of prices are loaded. The intelligence engine is reading them now.`;
}

export const Side: React.FC<{ today: TodaysPlays | null; waiting: string }> = ({ today, waiting }) => {
  const view = today?.view;
  const now = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const words = view?.day ? sideInWords(view) : null;
  return (
    <section aria-labelledby="side-title" className={`${CARD} space-y-3`}>
      <h2 id="side-title" className="font-display text-lg font-bold">NIFTY 50: which side</h2>
      {!words || !view ? (
        <p>{waiting}</p>
      ) : (
        <>
          {view.day !== now && <p className="font-medium text-amber-700 dark:text-amber-300">This is from {new Date(`${view.day}T00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}, the last day with prices.</p>}
          <p className="text-2xl font-bold">{words.title}</p>
          <p>{words.why}</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className={SMALL}>Trend</dt>
            <dd>{(['day', 'week', 'month'] as const).map((k) => `${k} ${view.bias[k] ? NAME[view.bias[k]!] : 'not clear'}`).join(', ')}</dd>
            {view.yesterday && (<><dt className={SMALL}>Day before</dt><dd className="tabular-nums">high {num(view.yesterday.high)}, low {num(view.yesterday.low)}</dd></>)}
            {view.today && (<><dt className={SMALL}>Opened at</dt><dd className="tabular-nums">{num(view.today.open)}</dd></>)}
            {view.level !== null && (<><dt className={SMALL}>Strike from</dt><dd className="tabular-nums">{num(view.level)}, the last 15-minute {view.side === 'CE' ? 'higher high' : 'lower low'}</dd></>)}
            <dt className={SMALL}>Session</dt>
            <dd>{view.session ? `${view.session}, ${SESSIONS[view.session - 1]}` : 'Between sessions or closed: no new trade'}</dd>
            <dt className={SMALL}>India VIX</dt>
            <dd>{view.vix === null ? 'not known' : `${view.vix.toFixed(2)}, ${view.mood}`}</dd>
          </dl>
        </>
      )}
    </section>
  );
};

export const Money: React.FC<{ desk: Desk; onSetup: () => void }> = ({ desk, onSetup }) => {
  const m = desk.money;
  const total = m ? m.booked + m.open : 0;
  return (
    <section aria-labelledby="money-title" className={`${CARD} space-y-3`}>
      <div className="flex items-center justify-between gap-3">
        <h2 id="money-title" className="font-display text-lg font-bold">Your money today</h2>
        <span className={SMALL}>{desk.mode === 'LIVE' ? 'Live' : 'Paper trading'}</span>
      </div>
      {desk.moneyState === 'UNKNOWN' && <p role="alert">The Risk Engine does not answer, so your limits are not known and no trade is possible.</p>}
      {desk.moneyState === 'NOT_APPROVED' && <p>You have not set your limits yet, so no trade is possible.</p>}
      {m && (
        <>
          <p className={`text-2xl font-bold tabular-nums ${tone(total)}`}>{signed(total)}</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 tabular-nums">
            <dt className={SMALL}>Closed trades</dt><dd>{signed(m.booked)}</dd>
            <dt className={SMALL}>Open trades</dt><dd>{signed(m.open)}</dd>
            <dt className={SMALL}>Can still lose</dt><dd>{rupees(m.canStillLose)} of {rupees(m.lossLimit)} today</dd>
            <dt className={SMALL}>Trades</dt><dd>{m.trades} of {m.maxTrades} today</dd>
            <dt className={SMALL}>Approved</dt><dd>{rupees(m.approved)}, {m.lots} lots a trade, {m.scalping ? 'scalping' : 'full plan'}</dd>
            {Object.entries(m.coolingDownMinutes).map(([symbol, minutes]) => (
              <React.Fragment key={symbol}><dt className={SMALL}>Waiting</dt><dd>{symbol}: {minutes} minutes after a loss</dd></React.Fragment>
            ))}
          </dl>
        </>
      )}
      {desk.moneyState !== 'UNKNOWN' && (
        <button type="button" onClick={onSetup} className={`min-h-[44px] rounded-lg px-4 font-semibold cursor-pointer ${m ? 'border border-slate-300 dark:border-slate-600' : 'bg-sky-700 text-white'}`}>
          {m ? 'Change limits' : 'Set your trading limits'}
        </button>
      )}
    </section>
  );
};

const Positions: React.FC<{ desk: Desk; onClosed: () => Promise<void> }> = ({ desk, onClosed }) => {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const closeAll = async () => {
    setBusy(true);
    setError('');
    try {
      await pieApi.closeAllPositions();
      await onClosed();
      setAsking(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The positions could not be closed. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby="positions-title" className={`${CARD} space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="positions-title" className="font-display text-lg font-bold">Positions</h2>
        {desk.positions.length > 0 && (
          <button type="button" onClick={() => setAsking(true)} className="min-h-[44px] rounded-lg border border-rose-600 px-4 font-semibold text-rose-700 dark:text-rose-300 cursor-pointer">Close all now</button>
        )}
      </div>
      {desk.positions.length === 0 && <p>No open position.</p>}
      {desk.positions.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left tabular-nums">
            <thead className={SMALL}><tr>{['Option', 'Open quantity', 'Bought at', 'Price now', 'Stop', 'Target', 'Profit or loss'].map((h) => <th key={h} className="py-1 pr-4 font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {desk.positions.map((p) => (
                <tr key={`${p.symbol}${p.since}`} className="border-t border-slate-200 dark:border-slate-800">
                  <td className="py-2 pr-4"><span className="font-medium">{p.symbol} {p.option}</span><span className={`block text-xs ${SMALL}`}>1:{p.play} since {clock(p.since)}</span></td>
                  <td className="pr-4">{p.quantity} of {p.bought}</td><td className="pr-4">{num(p.entry)}</td><td className="pr-4">{num(p.price)}</td>
                  <td className="pr-4">{num(p.stop)}</td><td className="pr-4">{num(p.target)}</td><td className={`font-semibold ${tone(p.pnl)}`}>{signed(p.pnl)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {desk.closedToday.length > 0 && (
        <>
          <h3 className="font-semibold">Closed today</h3>
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {desk.closedToday.map((c, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-3 py-2 tabular-nums">
                <span>{c.at && clock(c.at)} {c.symbol} {c.option}{c.entry && c.exit ? `: ${num(c.entry)} to ${num(c.exit)}` : ''}{c.reason && <span className={SMALL}> · {c.reason.toLowerCase().replaceAll('_', ' ')}</span>}</span>
                {c.pnl !== null && <span className={`font-semibold ${tone(c.pnl)}`}>{signed(c.pnl)}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {asking && (
        <Dialog title="Close all positions?" onClose={() => setAsking(false)}>
          <p className="mb-4 text-sm">All {desk.positions.length} open {desk.positions.length === 1 ? 'position is' : 'positions are'} sold at the market price now. This cannot be undone.</p>
          {error && <p role="alert" className="mb-3 text-sm text-rose-700 dark:text-rose-300">{error}</p>}
          <button type="button" disabled={busy} onClick={() => void closeAll()} className="min-h-[44px] rounded-lg bg-rose-700 px-5 text-sm font-semibold text-white cursor-pointer disabled:opacity-60">{busy ? 'Closing…' : 'Close all now'}</button>
        </Dialog>
      )}
    </section>
  );
};
