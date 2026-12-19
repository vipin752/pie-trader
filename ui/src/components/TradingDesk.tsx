import React, { useCallback, useEffect, useState } from 'react';
import { pieApi, type Desk, type LivePrices, type Market, type MarketView, type TodaysPlays } from '../services/pieApiClient';
import { TwoCharts } from './Charts';
import { AngelOnePanel } from './AngelOnePanel';
import { Dialog } from './Dialog';
import { Card, Chip, Page, Stat, Tabs } from './Look';
import { TradeJournal } from './Journal';
import { ManualOrder } from './ManualOrder';
import { MissedTrades } from './MissedTrades';
import { PlayCards, WatchedIndices } from './PlayCards';
import { TradingSetupDialog } from './TradingSetup';

const REFRESH_MS = 5_000;
const num = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const signed = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
const tone = (n: number) => (n > 0 ? 'text-up' : n < 0 ? 'text-down' : '');
const percent = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(2)}%`;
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

/** The owner's desk, in the order a trading day is decided: market, side, setup, money. Real values only. */
export const TradingDesk: React.FC<{ onSetupSaved: () => Promise<void> | void }> = ({ onSetupSaved }) => {
  const desk = usePolling(pieApi.getDesk, true);
  const connected = desk.value?.brokerConnected === true;
  const prices = usePolling(pieApi.getLivePrices, connected);
  const plays = usePolling(pieApi.getTodaysPlays, true);
  const [setup, setSetup] = useState<'auto' | 'open' | 'closed'>('auto');
  const [tab, setTab] = useState<'top' | 'charts' | 'active' | 'missed' | 'others'>('top');
  const notSet = desk.value?.moneyState === 'NOT_APPROVED';

  return (
    <Page title="Trading desk">
      {desk.error && <p role="alert" className="text-sm text-down">{desk.error} {desk.value && 'The values below are the last ones received.'}</p>}
      {!desk.value && !desk.error && <p className="text-sm">Loading…</p>}
      {desk.value && !connected && (
        <div className="space-y-2">
          <p className="text-sm">Connect your broker to see live values. Angel One ends every login at night, so this is needed once each trading day.</p>
          <AngelOnePanel onConnected={desk.again} />
        </div>
      )}
      {connected && <Prices live={prices.value} error={prices.error} state={desk.value?.market?.state} />}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_330px]">
        <div className="min-w-0 space-y-5">
          <Side today={plays.value} waiting={noCandles(desk.value)} />
          <Tabs
            label="Trades" active={tab} onSelect={setTab}
            tabs={[
              { id: 'top', name: 'Top opportunities', count: plays.value?.cards.length },
              { id: 'active', name: 'Active trades', count: desk.value?.positions.length },
              { id: 'charts', name: 'Both charts' },
              { id: 'missed', name: 'Missed' },
              { id: 'others', name: 'Other indices' },
            ]}
          >
            {tab === 'top' && <PlayCards today={plays.value} error={plays.error} waiting={noCandles(desk.value)} open={desk.value?.positions ?? []} />}
            {tab === 'active' && desk.value && <Positions desk={desk.value} onClosed={desk.again} />}
            {tab === 'charts' && <TwoCharts />}
            {tab === 'missed' && <MissedTrades ready={Boolean(plays.value?.last_candle)} />}
            {tab === 'others' && <WatchedIndices />}
          </Tabs>
        </div>
        {desk.value && <Money desk={desk.value} onSetup={() => setSetup('open')} />}
      </div>
      {(setup === 'open' || (setup === 'auto' && connected && notSet)) && (
        <TradingSetupDialog
          onClose={() => setSetup('closed')}
          onSaved={async () => {
            setSetup('closed');
            await Promise.all([desk.again(), onSetupSaved()]);
          }}
        />
      )}
    </Page>
  );
};

/** Open and closed trades, missed cards, and an order by hand. */
export const TradeManagement: React.FC = () => {
  const desk = usePolling(pieApi.getDesk, true);
  const plays = usePolling(pieApi.getTodaysPlays, true);
  const [tab, setTab] = useState<'open' | 'journal' | 'missed' | 'hand'>('open');
  return (
    <Page title="Trade management">
      {desk.error && <p role="alert" className="text-sm text-down">{desk.error}</p>}
      <Tabs
        label="Trade management" active={tab} onSelect={setTab}
        tabs={[{ id: 'open', name: 'Open positions', count: desk.value?.positions.length }, { id: 'journal', name: 'Journal' }, { id: 'missed', name: 'Missed and refused' }, { id: 'hand', name: 'Order by hand' }]}
      >
        {tab === 'open' && (desk.value ? <Positions desk={desk.value} onClosed={desk.again} /> : !desk.error && <p className="text-sm">Loading…</p>)}
        {tab === 'journal' && <TradeJournal />}
        {tab === 'missed' && (plays.value?.last_candle ? <MissedTrades ready /> : <p className="card p-4 sm:p-5 text-sm">{plays.error || noCandles(desk.value)}</p>)}
        {tab === 'hand' && <ManualOrder usual={desk.value?.money?.lots} closed={desk.value?.market && desk.value.market.state !== 'LIVE' ? desk.value.market.note ?? 'Prices are not live.' : ''} />}
      </Tabs>
    </Page>
  );
};

const INDEX_NAMES: Record<string, string> = { NIFTY: 'NIFTY 50' };

export const Prices: React.FC<{ live: LivePrices | null; error: string; source?: string; state?: Market['state'] }> = ({ live, error, source = 'your Angel One account', state }) => (
  <section aria-label="Live index prices" className="space-y-2">
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {live?.prices.map(({ index, price, close }) => {
        const change = price !== null && close !== null && close > 0 ? ((price - close) / close) * 100 : null;
        return (
          <div key={index} className="card px-4 py-3">
            <dt className="text-xs font-semibold text-soft">{INDEX_NAMES[index] ?? index}</dt>
            <dd className="num mt-1 text-lg font-semibold">{price === null ? 'No price' : num(price)}</dd>
            {change !== null && <dd className={`num text-sm font-medium ${tone(change)}`}>{percent(change)}</dd>}
          </div>
        );
      })}
    </dl>
    {error && <p role="alert" className="text-sm text-down">{error}</p>}
    <p className="text-xs text-soft">{live ? `${state === 'CLOSED' ? 'Market closed: these are the last prices of the session, ' : state === 'OPTIONS_ONLY' ? 'The index has closed, options trade until 3:45. Prices ' : state === 'STALE' ? 'Not live: no new price from the exchange. Last prices ' : 'Prices '}from ${source}, checked at ${new Date(live.fetchedAt).toLocaleTimeString('en-IN')}.` : !error && 'Loading prices…'}</p>
  </section>
);

const SESSIONS = ['9:15 to 10:30', '11:30 to 1:00', '1:30 to 3:00'];

/** What the five charts say now. A direction is never an order, so the words never sound like one. */
function sideInWords(view: MarketView): { title: string; why: string } {
  const k = view.confidence;
  if (view.side && k) {
    return {
      title: view.side === 'CE' ? 'Bullish: only calls are looked at' : 'Bearish: only puts are looked at',
      why: `${k.charts} of ${k.of} charts point ${view.side === 'CE' ? 'up' : 'down'}. This is a direction, not a trade: a trade also needs a setup that meets every rule.`,
    };
  }
  const count = (way: string) => view.charts?.filter((c) => c.way === way).length ?? 0;
  return { title: 'Wait: the charts do not agree', why: `${count('CE')} charts point up and ${count('PE')} down. Four of the five must point one way. This can change with the next candles.` };
}

const ORDER = { low: 'low first, then high', high: 'high first, then low' } as const;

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
  const old = view?.day && view.day !== now;
  return (
    <Card
      id="side-title" title="NIFTY 50: which side"
      aside={old ? <Chip tone="warn">{new Date(`${view.day}T00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}, historical</Chip> : undefined}
    >
      {!words || !view ? (
        <p>{waiting}</p>
      ) : (
        <>
          <div>
            <p className={`text-2xl font-bold ${old ? '' : view.side === 'CE' ? 'text-up' : view.side === 'PE' ? 'text-down' : ''}`}>{old ? 'Historical review' : words.title}</p>
            {old && <p className="mt-1 font-medium">On that day: {words.title}</p>}
            <p className="mt-1">{words.why}</p>
          </div>
          {view.charts && (
            <table className="w-full text-left">
              <caption className="pb-2 text-left font-semibold">The five charts</caption>
              <thead className="text-xs text-soft"><tr>{['Chart', 'Now', 'Up again above', 'Down again below'].map((h) => <th key={h} className="py-1 pr-3 font-medium">{h}</th>)}</tr></thead>
              <tbody>
                {view.charts.map((c) => (
                  <tr key={c.minutes} className="border-t border-line">
                    <td className="py-2 pr-3">{c.minutes} min</td>
                    <td className={`pr-3 font-semibold ${c.way === 'CE' ? 'text-up' : c.way === 'PE' ? 'text-down' : ''}`}>{c.behind ? 'Candles missing' : c.way === 'CE' ? '▲ Up' : c.way === 'PE' ? '▼ Down' : 'Not clear'}</td>
                    <td className="num pr-3">{c.up_above === null ? 'None open' : num(c.up_above)}</td><td className="num">{c.down_below === null ? 'None open' : num(c.down_below)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {view.candles && (
            <div className="space-y-2 border-t border-line pt-4">
              <h3 className="font-semibold">The larger picture</h3>
              <p className="text-xs text-soft">For confidence only; it never stops a trade.{view.confidence && ` ${view.confidence.larger} of 3 finished candles point the same way as the charts, ${view.confidence.larger_against} the other way.${view.confidence.opening === null ? '' : view.confidence.opening ? ' The opening fits.' : ' The opening was the other way.'}`}</p>
              <ul className="space-y-1.5">
                {(['day', 'week', 'month'] as const).map((k) => {
                  const c = view.candles?.[k];
                  return c && <li key={k} className="well p-3"><span className="font-semibold">{k[0].toUpperCase() + k.slice(1)}</span>, {c.first ? ORDER[c.first] : 'just started'} <span className="text-soft">(last finished: {view.bias[k] === 'CE' ? 'up' : view.bias[k] === 'PE' ? 'down' : 'not clear'})</span><span className="num block">Open {num(c.open)}, high {num(c.high)}, low {num(c.low)}, {old ? 'last' : 'now'} {num(c.close)}</span></li>;
                })}
              </ul>
            </div>
          )}
          <dl className="grid grid-cols-2 gap-x-5 gap-y-4 border-t border-line pt-4 sm:grid-cols-3">
            {view.yesterday && <Stat label="Day before, high and low">{num(view.yesterday.high)}<br />{num(view.yesterday.low)}</Stat>}
            {view.today && <Stat label="Opened at">{num(view.today.open)}</Stat>}
            {view.level !== null && <Stat label="Strike from" note={`last 15-minute ${view.side === 'CE' ? 'higher high' : 'lower low'}`}>{num(view.level)}</Stat>}
            <Stat label="India VIX" note={view.vix === null ? undefined : view.mood}>{view.vix === null ? 'Not known' : view.vix.toFixed(2)}</Stat>
            <Stat label="Session" note={view.session ? SESSIONS[view.session - 1] : 'between sessions or closed'}>{view.session ? `${view.session} of 3` : 'No new trade'}</Stat>
          </dl>
        </>
      )}
    </Card>
  );
};

/** What may be used and lost today. The Java Risk Engine decides all of it. */
export const Money: React.FC<{ desk: Desk; onSetup: () => void; title?: string }> = ({ desk, onSetup, title = 'Capital and risk' }) => {
  const m = desk.money;
  const total = m ? m.booked + m.open : 0;
  const rows: [string, React.ReactNode][] = m ? [
    ['Approved amount', rupees(m.approved)],
    ...(m.inUse !== undefined ? [['In use', rupees(m.inUse)], ['Free', rupees(Math.max(0, m.approved - m.inUse))]] as [string, React.ReactNode][] : []),
    ['Closed trades, after charges', <span className={tone(m.booked)}>{signed(m.booked)}</span>],
    ['Open trades', <span className={tone(m.open)}>{signed(m.open)}</span>],
    ['Daily loss limit', rupees(m.lossLimit)],
    ['Can still lose', rupees(m.canStillLose)],
    ...(m.weekLossLimit ? [['Lost this week', `${rupees(Math.max(0, -(m.week ?? 0)))} of ${rupees(m.weekLossLimit)}`] as [string, React.ReactNode]] : []),
    ['Trades today', `${m.trades} of ${m.maxTrades}`],
    ['Lots a trade', m.lots],
    ['Style', m.scalping ? 'scalping' : 'full plan'],
    ...Object.entries(m.coolingDownMinutes).map(([symbol, minutes]): [string, React.ReactNode] => [`${symbol} waits`, `${minutes} min after a loss`]),
  ] : [];
  const stopped = m && (m.canStillLose <= 0 || m.trades >= m.maxTrades);
  return (
    <Card id="money-title" title={title} aside={m && <Chip tone={stopped ? 'down' : 'up'}>{stopped ? 'Limit reached' : 'Within limits'}</Chip>}>
      {desk.moneyState === 'UNKNOWN' && <p role="alert">The Risk Engine does not answer, so your limits are not known and no trade is possible.</p>}
      {desk.moneyState === 'NOT_APPROVED' && <p>You have not set your limits yet, so no trade is possible.</p>}
      {m && (
        <>
          <div>
            <p className="text-xs text-soft">Profit or loss today, on paper</p>
            <p className={`num text-2xl font-bold ${tone(total)}`}>{signed(total)}</p>
          </div>
          <dl className="divide-y divide-line border-y border-line">
            {rows.map(([name, value]) => <div key={name} className="flex items-baseline justify-between gap-4 py-2"><dt className="text-soft">{name}</dt><dd className={`${typeof value === 'string' && !/\d/.test(value) ? '' : 'num'} text-right font-medium`}>{value}</dd></div>)}
          </dl>
        </>
      )}
      {desk.moneyState !== 'UNKNOWN' && (
        <button type="button" onClick={onSetup} className={`min-h-[44px] w-full rounded-lg px-4 font-semibold cursor-pointer ${m ? 'border border-edge hover:bg-raised' : 'bg-brand text-white hover:bg-brand-strong'}`}>
          {m ? 'Change limits' : 'Set your trading limits'}
        </button>
      )}
    </Card>
  );
};

/** Where the price stands between the stop and the target. All four are the trade's own prices. */
const Way: React.FC<{ p: Desk['positions'][number] }> = ({ p }) => {
  const low = Math.min(p.stop, p.entry, p.price);
  const high = Math.max(p.target, p.price);
  const at = (n: number) => `${high > low ? ((n - low) / (high - low)) * 100 : 0}%`;
  return (
    <div className="relative mx-1 h-2 rounded-full bg-raised" role="img" aria-label={`Stop ${num(p.stop)}, bought at ${num(p.entry)}, now ${num(p.price)}, target ${num(p.target)}`}>
      <span className={`absolute inset-y-0 rounded-full ${p.price >= p.entry ? 'bg-up' : 'bg-down'}`} style={{ left: at(Math.min(p.entry, p.price)), right: `calc(100% - ${at(Math.max(p.entry, p.price))})` }} />
      <span className="absolute -inset-y-1 w-0.5 -translate-x-1/2 bg-ink" style={{ left: at(p.entry) }} />
      <span className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel bg-accent" style={{ left: at(p.price) }} />
    </div>
  );
};

/** A price older than ten seconds is not used for the stop, so it must not look live. */
const fresh = (at?: number | null) => at === undefined || (at !== null && Date.now() - at < 15_000);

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
    <>
      <Card
        id="positions-title" title="Positions"
        aside={desk.positions.length > 0 && <button type="button" onClick={() => setAsking(true)} className="min-h-[44px] rounded-lg border border-down px-4 font-semibold text-down cursor-pointer hover:bg-raised">Close all now</button>}
      >
        {desk.positions.length === 0 && <p>No open position.</p>}
        {desk.positions.map((p) => (
          <article key={`${p.symbol}${p.since}`} className="well space-y-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold">{p.symbol} {p.option}</h3>
                <p className="text-xs text-soft">1:{p.play} plan, {p.quantity} of {p.bought} still open, since {clock(p.since)}</p>
              </div>
              <div className="sm:text-right"><p className="text-xs text-soft">Profit or loss</p><p className={`num text-lg font-bold ${tone(p.pnl)}`}>{signed(p.pnl)}</p></div>
            </div>
            <Way p={p} />
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Stat label="Stop">{num(p.stop)}</Stat><Stat label="Bought at">{num(p.entry)}</Stat><Stat label={fresh(p.priceAt) ? 'Price now' : 'Last price'} tone={fresh(p.priceAt) ? 'text-accent' : 'text-warn'} note={fresh(p.priceAt) ? undefined : p.priceAt ? `old, from ${new Date(p.priceAt).toLocaleTimeString('en-IN')}. The stop needs a fresh price.` : 'none since buying'}>{num(p.price)}</Stat><Stat label="Target">{num(p.target)}</Stat>
            </dl>
          </article>
        ))}
      </Card>
      {desk.closedToday.length > 0 && (
        <Card id="closed-title" title="Closed today">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left tabular-nums">
              <thead className="text-xs text-soft"><tr>{['Time', 'Option', 'Entry', 'Exit', 'Why', 'Profit or loss'].map((h) => <th key={h} className="py-2 pr-4 font-medium">{h}</th>)}</tr></thead>
              <tbody>
                {desk.closedToday.map((c, i) => (
                  <tr key={i} className="border-t border-line">
                    <td className="py-2.5 pr-4">{c.at ? clock(c.at) : '–'}</td><td className="pr-4">{c.symbol} {c.option}</td><td className="pr-4">{c.entry ? num(c.entry) : '–'}</td><td className="pr-4">{c.exit ? num(c.exit) : '–'}</td>
                    <td className="pr-4">{c.reason?.toLowerCase().replaceAll('_', ' ') ?? '–'}</td><td className={`font-semibold ${tone(c.pnl ?? 0)}`}>{c.pnl === null ? '–' : signed(c.pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {asking && (
        <Dialog title="Close all positions?" onClose={() => setAsking(false)}>
          <p className="mb-4 text-sm">All {desk.positions.length} open {desk.positions.length === 1 ? 'position is' : 'positions are'} sold at the market price now. This cannot be undone.</p>
          {error && <p role="alert" className="mb-3 text-sm text-down">{error}</p>}
          <button type="button" disabled={busy} onClick={() => void closeAll()} className="min-h-[44px] rounded-lg bg-rose-700 px-5 text-sm font-semibold text-white cursor-pointer disabled:opacity-60">{busy ? 'Closing…' : 'Close all now'}</button>
        </Dialog>
      )}
    </>
  );
};
