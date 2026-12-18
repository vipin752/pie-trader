import React, { useCallback, useEffect, useRef, useState } from 'react';
import { pieApi, type OptionChain as Chain } from '../services/pieApiClient';
import { usePolling } from './TradingDesk';

const REFRESH_MS = 15_000;
const INDICES = [['NIFTY', 'NIFTY 50'], ['BANKNIFTY', 'BANKNIFTY'], ['FINNIFTY', 'FINNIFTY'], ['MIDCPNIFTY', 'MIDCPNIFTY'], ['SENSEX', 'SENSEX']] as const;
const CARD = 'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 text-sm';
const SMALL = 'text-slate-600 dark:text-slate-300';
const GOOD = 'text-emerald-700 dark:text-emerald-300';
const BAD = 'text-rose-700 dark:text-rose-300';
const price = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = (n: number) => n.toLocaleString('en-IN');
const tone = (n: number) => (n > 0 ? GOOD : n < 0 ? BAD : '');
const day = (iso: string) => new Date(`${iso}T00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const CE_PE = { CE: 'calls (CE)', PE: 'puts (PE)' } as const;

/** The option chain of one index and expiry, from the owner's own broker account. */
export const OptionChain: React.FC = () => {
  const [symbol, setSymbol] = useState<string>('NIFTY');
  const [expiry, setExpiry] = useState(''); // empty: the nearest
  const ask = useCallback(() => pieApi.getOptionChain(symbol, expiry), [symbol, expiry]);
  const { value, error } = usePolling(ask, true, REFRESH_MS);
  // While another index or expiry loads, the old prices must not stand under its name.
  const chain = value && value.symbol === symbol && (!expiry || value.expiry === expiry) ? value : null;
  const expiries = value?.symbol === symbol ? value.expiries : [];
  const change = chain && chain.spotClose > 0 ? ((chain.spot - chain.spotClose) / chain.spotClose) * 100 : null;

  return (
    <div className="space-y-5">
      <h1 className="font-display text-xl font-bold">Option chain</h1>
      <div className="flex flex-wrap items-end gap-4">
        <div role="group" aria-label="Index" className="flex flex-wrap gap-2">
          {INDICES.map(([id, name]) => (
            <button key={id} type="button" aria-pressed={symbol === id} onClick={() => { setSymbol(id); setExpiry(''); }}
              className={`min-h-[44px] rounded-lg border px-4 text-sm font-semibold cursor-pointer ${symbol === id ? 'border-sky-700 bg-sky-700 text-white' : 'border-slate-300 dark:border-slate-600'}`}>
              {name}
            </button>
          ))}
        </div>
        <label className="text-sm font-medium">
          Expiry
          <select value={expiry || chain?.expiry || ''} disabled={!expiries.length} onChange={(e) => setExpiry(e.target.value)}
            className="mt-1 block min-h-[44px] rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-[#0B1120] px-3">
            {!expiries.length && <option value="">Loading…</option>}
            {(['WEEKLY', 'MONTHLY'] as const).map((kind) => {
              const those = expiries.filter((e) => e.kind === kind);
              return those.length > 0 && (
                <optgroup key={kind} label={kind === 'WEEKLY' ? 'Weekly' : 'Monthly'}>
                  {those.map((e) => <option key={e.date} value={e.date}>{day(e.date)}</option>)}
                </optgroup>
              );
            })}
          </select>
        </label>
        {chain && (
          <p className="tabular-nums">
            <span className="text-2xl font-bold">{price(chain.spot)}</span>{' '}
            {change !== null && <span className={tone(change)}>{change > 0 ? '+' : change < 0 ? '−' : ''}{Math.abs(change).toFixed(2)}% today</span>}
          </p>
        )}
      </div>
      {error && <p role="alert" className={`text-sm ${BAD}`}>{error} {chain && 'The values below are the last ones received.'}</p>}
      {!chain && !error && <p className="text-sm">Loading prices from Angel One. This takes a few seconds…</p>}
      {chain && <Writers chain={chain} />}
      {chain && <Table key={`${chain.symbol}${chain.expiry}`} chain={chain} />}
    </div>
  );
};

export const Writers: React.FC<{ chain: Chain }> = ({ chain }) => {
  const r = chain.reading;
  if (!r) return <p className={`${CARD}`}>The intelligence engine does not answer, so only the prices are shown.</p>;
  const both = r.near.CE + r.near.PE;
  const share = both ? Math.round((r.near.PE / both) * 100) : 50;
  return (
    <section aria-labelledby="writers-title" className={`${CARD} space-y-4`}>
      <div>
        <h2 id="writers-title" className="font-display text-lg font-bold">Where option writers sit</h2>
        <p className={SMALL}>Open contracts close to the market price. This explains the market; it does not place a trade.</p>
      </div>
      {both > 0 && (
        <>
          <p className="text-2xl font-bold">{r.helps ? `Helps ${CE_PE[r.helps]}` : 'Both sides are even'}</p>
          <p>
            {r.helps === 'CE' && 'More puts are written near the market, and their writers want it to stay up.'}
            {r.helps === 'PE' && 'More calls are written near the market, and their writers want it to stay down.'}
            {!r.helps && 'Calls and puts near the market are written in about the same number.'}
            {r.today_helps && ` Since yesterday, writers moved towards ${CE_PE[r.today_helps]}.`}
          </p>
          <div>
            <div className="flex h-3 overflow-hidden rounded-full" aria-hidden="true"><span className="bg-emerald-600" style={{ width: `${share}%` }} /><span className="flex-1 bg-rose-600" /></div>
            <div className="mt-1 flex justify-between gap-4 tabular-nums"><span className={GOOD}>Puts {count(r.near.PE)} ({share}%)</span><span className={BAD}>Calls {count(r.near.CE)} ({100 - share}%)</span></div>
          </div>
        </>
      )}
      <dl className="grid grid-cols-2 gap-4 tabular-nums lg:grid-cols-4">
        {([['Support', r.support, 'most puts written'], ['Resistance', r.resistance, 'most calls written'], ['Max pain', r.max_pain, 'buyers lose most here'], ['Put to call ratio', r.put_call_ratio, 'of all strikes shown']] as const).map(([name, value, what]) => (
          <div key={name}><dt className={SMALL}>{name}</dt><dd className="text-lg font-semibold">{value === null ? 'not known' : name === 'Put to call ratio' ? value.toFixed(2) : count(value)}</dd><dd className={`text-xs ${SMALL}`}>{what}</dd></div>
        ))}
      </dl>
      {!r.change_known && <p className={`text-xs ${SMALL}`}>The change since yesterday appears once PIE Trader has stored a day of prices for this expiry.</p>}
    </section>
  );
};

const IN_THE_MONEY = 'bg-amber-100/70 dark:bg-amber-200/10';
const WIDE = 'hidden lg:table-cell';

export const Table: React.FC<{ chain: Chain }> = ({ chain }) => {
  const { rows, reading, spot } = chain;
  const box = useRef<HTMLDivElement>(null);
  const middle = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (box.current && middle.current) box.current.scrollTop = middle.current.offsetTop - box.current.clientHeight / 2;
  }, []);
  const read = (strike: number, opt: 'CE' | 'PE') => reading?.strikes[strike]?.[opt];
  const most = Math.max(1, ...rows.flatMap((r) => [read(r.strike, 'CE')?.oi ?? 0, read(r.strike, 'PE')?.oi ?? 0]));
  const nearest = rows.reduce((a, b) => (Math.abs(b.strike - spot) < Math.abs(a.strike - spot) ? b : a), rows[0]).strike;

  const cells = (strike: number, opt: 'CE' | 'PE') => {
    const side = rows.find((r) => r.strike === strike)![opt === 'CE' ? 'call' : 'put'];
    const r = read(strike, opt);
    const shade = (opt === 'CE' ? strike < spot : strike > spot) ? IN_THE_MONEY : '';
    const moved = side && side.close > 0 && side.price > 0 ? side.price - side.close : null;
    const out = [
      <td key="oi" className={`relative px-3 py-2 ${shade}`}>
        {r && <span aria-hidden="true" className={`absolute inset-y-1 ${opt === 'CE' ? 'right-0 bg-rose-500/25' : 'left-0 bg-emerald-500/25'}`} style={{ width: `${(r.oi / most) * 100}%` }} />}
        <span className="relative">{r ? count(r.oi) : '–'}</span>
      </td>,
      <td key="change" className={`px-3 ${WIDE} ${shade} ${r?.change ? tone(r.change) : ''}`}>{r?.change == null ? '–' : `${r.change > 0 ? '+' : ''}${count(r.change)}`}</td>,
      <td key="volume" className={`px-3 ${WIDE} ${shade}`}>{r ? count(r.volume) : '–'}</td>,
      <td key="iv" className={`px-3 ${WIDE} ${shade}`}>{r?.iv == null ? '–' : r.iv.toFixed(1)}</td>,
      <td key="delta" className={`px-3 ${WIDE} ${shade}`}>{r?.delta == null ? '–' : r.delta.toFixed(2)}</td>,
      <td key="price" className={`px-3 ${shade}`}>
        <span className="font-semibold">{side && side.price > 0 ? price(side.price) : '–'}</span>
        {moved !== null && <span className={`block text-xs ${tone(moved)}`}>{moved > 0 ? '+' : ''}{price(moved)}</span>}
      </td>,
    ];
    return opt === 'CE' ? out : out.reverse();
  };
  const names: [string, string][] = [['Open contracts', ''], ['Since yesterday', WIDE], ['Volume', WIDE], ['IV %', WIDE], ['Delta', WIDE], ['Price', '']];
  const head = (list: [string, string][], side: string) => list.map(([name, hide]) => <th key={side + name} scope="col" className={`px-3 py-2 font-medium ${hide}`}>{name}</th>);
  const tag = (strike: number) => [reading?.resistance === strike && 'Resistance', reading?.support === strike && 'Support', reading?.max_pain === strike && 'Max pain'].filter(Boolean).join(', ');

  return (
    <section aria-label={`${chain.symbol} options that end on ${day(chain.expiry)}`} className={`${CARD} space-y-3`}>
      <div ref={box} tabIndex={0} aria-label="Strikes" className="relative max-h-[70vh] overflow-auto overscroll-x-contain">
        <table className="w-full text-center tabular-nums">
          <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-800">
            <tr><th colSpan={6} className={`${WIDE} py-2`}>Calls (CE)</th><th className={WIDE} /><th colSpan={6} className={WIDE}>Puts (PE)</th></tr>
            <tr className="lg:hidden"><th colSpan={2} className="py-2">Calls (CE)</th><th /><th colSpan={2}>Puts (PE)</th></tr>
            <tr className={SMALL}>{head(names, 'c')}<th scope="col" className="px-3 font-semibold">Strike</th>{head([...names].reverse(), 'p')}</tr>
          </thead>
          <tbody>
            {rows.map(({ strike }) => (
              <tr key={strike} ref={strike === nearest ? middle : undefined} className={`border-t ${strike === nearest ? 'border-y-2 border-sky-500' : 'border-slate-200 dark:border-slate-800'}`}>
                {cells(strike, 'CE')}
                <th scope="row" className="px-3 font-semibold">{count(strike)}{strike === nearest && <span className="block text-xs font-medium text-sky-700 dark:text-sky-300">Market</span>}{tag(strike) && <span className="block text-xs font-medium text-amber-700 dark:text-amber-300">{tag(strike)}</span>}</th>
                {cells(strike, 'PE')}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={`text-xs ${SMALL}`}>
        <span className={`mr-1 inline-block h-3 w-3 align-middle border border-amber-500/50 ${IN_THE_MONEY}`} /> In the money. One contract is {chain.lot} units.
        {' '}{chain.expiries.length ? 'From your Angel One account' : 'Closing prices'}{chain.asOf && `, ${chain.expiries.length ? 'prices of ' : ''} ${new Date(chain.asOf).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`}.
      </p>
    </section>
  );
};
