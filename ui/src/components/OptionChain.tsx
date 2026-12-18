import React, { useCallback, useEffect, useRef, useState } from 'react';
import { pieApi, type OptionChain as Chain } from '../services/pieApiClient';
import { Card, Chip, Page, Stat } from './Look';
import { usePolling } from './TradingDesk';

const REFRESH_MS = 15_000;
const INDICES = [['NIFTY', 'NIFTY 50'], ['BANKNIFTY', 'BANKNIFTY'], ['FINNIFTY', 'FINNIFTY'], ['MIDCPNIFTY', 'MIDCPNIFTY'], ['SENSEX', 'SENSEX']] as const;
const CARD = 'card p-4 sm:p-5 text-sm';
const SMALL = 'text-soft';
const GOOD = 'text-up';
const BAD = 'text-down';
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

  return (
    <Page title="Options intelligence" aside={chain?.asOf && `Angel One, prices of ${new Date(chain.asOf).toLocaleTimeString('en-IN')}`}>
      <div className="flex flex-wrap items-end gap-4">
        <div role="group" aria-label="Index" className="flex flex-wrap gap-2">
          {INDICES.map(([id, name]) => (
            <button key={id} type="button" aria-pressed={symbol === id} onClick={() => { setSymbol(id); setExpiry(''); }}
              className={`min-h-[44px] rounded-lg border px-4 text-sm font-semibold cursor-pointer ${symbol === id ? 'border-accent bg-brand text-white' : 'border-edge'}`}>
              {name}
            </button>
          ))}
        </div>
        <label className="text-sm font-medium">
          Expiry
          <select value={expiry || chain?.expiry || ''} disabled={!expiries.length} onChange={(e) => setExpiry(e.target.value)}
            className="mt-1 block min-h-[44px] rounded-lg border border-edge bg-field px-3">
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
      </div>
      {error && <p role="alert" className={`text-sm ${BAD}`}>{error} {chain && 'The values below are the last ones received.'}</p>}
      {!chain && !error && <p className="text-sm">Loading prices from Angel One. This takes a few seconds…</p>}
      {chain && <Writers chain={chain} />}
      {chain && <Gamma chain={chain} />}
      {chain && <Table key={`${chain.symbol}${chain.expiry}`} chain={chain} />}
    </Page>
  );
};

/** The figures of the whole chain, then who sits close to the market. */
export const Writers: React.FC<{ chain: Chain }> = ({ chain }) => {
  const r = chain.reading;
  const change = chain.spotClose > 0 ? ((chain.spot - chain.spotClose) / chain.spotClose) * 100 : null;
  const strike = chain.rows.length ? chain.rows.reduce((a, b) => (Math.abs(b.strike - chain.spot) < Math.abs(a.strike - chain.spot) ? b : a)).strike : null;
  const iv = (['CE', 'PE'] as const).map((o) => (strike === null ? null : r?.strikes[strike]?.[o]?.iv ?? null)).filter((n) => n !== null);
  const both = r ? r.near.CE + r.near.PE : 0;
  const share = r && both ? Math.round((r.near.PE / both) * 100) : 50;
  const level = (n: number | null | undefined) => (n == null ? 'Not known' : count(n));
  return (
    <>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <Stat boxed label={`${chain.symbol} spot`} note={change !== null && <span className={`num ${tone(change)}`}>{change > 0 ? '+' : change < 0 ? '−' : ''}{Math.abs(change).toFixed(2)}%</span>}>{price(chain.spot)}</Stat>
        <Stat boxed label="Put to call ratio" note="open contracts, all strikes shown">{r?.put_call_ratio == null ? 'Not known' : r.put_call_ratio.toFixed(2)}</Stat>
        <Stat boxed label="IV at the market" note={strike !== null && `strike ${count(strike)}`}>{iv.length ? `${(iv.reduce((a, b) => a + b, 0) / iv.length).toFixed(1)}%` : 'Not known'}</Stat>
        <Stat boxed label="Max pain" note="buyers lose most here">{level(r?.max_pain)}</Stat>
        <Stat boxed label="Call wall" note="resistance, most calls open" tone="text-down">{level(r?.resistance)}</Stat>
        <Stat boxed label="Put wall" note="support, most puts open" tone="text-up">{level(r?.support)}</Stat>
      </dl>
      {!r ? <p className={CARD}>The intelligence engine does not answer, so only the prices are shown.</p> : (
        <Card id="writers-title" title="Where option writers sit">
          {both > 0 ? (
            <>
              <div>
                <p className="text-xl font-bold">{r.helps ? `Helps ${CE_PE[r.helps]}` : 'Both sides are even'}</p>
                <p className="mt-1">
                  {r.helps === 'CE' && 'More puts are written near the market, and their writers want it to stay up.'}
                  {r.helps === 'PE' && 'More calls are written near the market, and their writers want it to stay down.'}
                  {!r.helps && 'Calls and puts near the market are written in about the same number.'}
                  {r.today_helps && ` Since yesterday, writers moved towards ${CE_PE[r.today_helps]}.`}
                </p>
              </div>
              <div>
                <div className="flex h-2.5 overflow-hidden rounded-full" aria-hidden="true"><span className="bg-up" style={{ width: `${share}%` }} /><span className="flex-1 bg-down" /></div>
                <div className="num mt-2 flex justify-between gap-4"><span className={GOOD}>Puts {count(r.near.PE)} ({share}%)</span><span className={BAD}>Calls {count(r.near.CE)} ({100 - share}%)</span></div>
              </div>
            </>
          ) : <p>Open contracts near the market are not known.</p>}
          <p className="text-xs text-soft">Open contracts close to the market price. They explain the market and do not place a trade.{!r.change_known && ' The change since yesterday appears once PIE Trader has stored a day of prices for this expiry.'}</p>
        </Card>
      )}
    </>
  );
};

/** A model of what option sellers would have to trade when the index moves 1%. */
export const Gamma: React.FC<{ chain: Chain }> = ({ chain }) => {
  const g = chain.reading?.gamma;
  if (!g) return null;
  const near = Object.entries(g.strikes).map(([k, v]) => [Number(k), v] as const).sort((a, b) => Math.abs(a[0] - chain.spot) - Math.abs(b[0] - chain.spot)).slice(0, 21).sort((a, b) => a[0] - b[0]);
  const most = Math.max(0.1, ...near.map(([, v]) => Math.abs(v)));
  return (
    <Card id="gamma-title" title="Gamma exposure (GEX)" aside={<Chip tone="warn">Model, not observed</Chip>}>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <Stat label="All strikes shown" tone={tone(g.total)} note="crore rupees for a 1% move">{`${g.total > 0 ? '+' : ''}${g.total.toLocaleString('en-IN')}`}</Stat>
        <Stat label="Changes sign at" note="if the index stood there">{g.flip === null ? 'Not within 3%' : count(g.flip)}</Stat>
      </dl>
      <div className="overflow-x-auto"><div className="grid min-w-[620px] gap-1" style={{ gridTemplateColumns: `repeat(${near.length}, minmax(0, 1fr))` }}>
        {near.map(([k, v]) => (
          <div key={k} title={`${count(k)}: ${v} crore`} className="text-center">
            <div className="flex h-16 items-end">{v > 0 && <span className="w-full rounded-t-sm bg-up" style={{ height: `${(v / most) * 100}%` }} />}</div>
            <div className="flex h-16 items-start border-t border-edge">{v < 0 && <span className="w-full rounded-b-sm bg-down" style={{ height: `${(-v / most) * 100}%` }} />}</div>
            <span className="num text-[10px] text-soft">{k % 100 === 0 ? k : ''}</span>
          </div>
        ))}
      </div></div>
      <p className="text-xs text-soft">It assumes that dealers bought the calls and sold the puts. Nobody can see that, so read the shape and not the number. Above zero, such dealers would slow a move; below zero, they would push it.</p>
    </Card>
  );
};

const IN_THE_MONEY = 'bg-warn/10';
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
      <td key="oi" className={`relative px-0.5 py-2 sm:px-3 ${shade}`}>
        {r && <span aria-hidden="true" className={`absolute inset-y-1 ${opt === 'CE' ? 'right-0 bg-down/25' : 'left-0 bg-up/25'}`} style={{ width: `${(r.oi / most) * 100}%` }} />}
        <span className="relative">{r ? count(r.oi) : '–'}</span>
      </td>,
      <td key="change" className={`px-3 ${WIDE} ${shade} ${r?.change ? tone(r.change) : ''}`}>{r?.change == null ? '–' : `${r.change > 0 ? '+' : ''}${count(r.change)}`}</td>,
      <td key="volume" className={`px-3 ${WIDE} ${shade}`}>{r ? count(r.volume) : '–'}</td>,
      <td key="iv" className={`px-3 ${WIDE} ${shade}`}>{r?.iv == null ? '–' : r.iv.toFixed(1)}</td>,
      <td key="delta" className={`px-3 ${WIDE} ${shade}`}>{r?.delta == null ? '–' : r.delta.toFixed(2)}</td>,
      <td key="price" className={`px-0.5 sm:px-3 ${shade}`}>
        <span className="font-semibold">{side && side.price > 0 ? price(side.price) : '–'}</span>
        {moved !== null && <span className={`block text-xs ${tone(moved)}`}>{moved > 0 ? '+' : ''}{price(moved)}</span>}
      </td>,
    ];
    return opt === 'CE' ? out : out.reverse();
  };
  const names: [string, string][] = [['Open contracts', ''], ['Since yesterday', WIDE], ['Volume', WIDE], ['IV %', WIDE], ['Delta', WIDE], ['Price', '']];
  const head = (list: [string, string][], side: string) => list.map(([name, hide]) => <th key={side + name} scope="col" className={`px-0.5 py-2 font-medium sm:px-3 ${hide}`}>{name}</th>);
  const tag = (strike: number) => [reading?.resistance === strike && 'Resistance', reading?.support === strike && 'Support', reading?.max_pain === strike && 'Max pain'].filter(Boolean).join(', ');

  return (
    <section aria-label={`${chain.symbol} options that end on ${day(chain.expiry)}`} className="card space-y-3 p-2 text-sm sm:p-5">
      <div ref={box} tabIndex={0} aria-label="Strikes" className="relative max-h-[70vh] overflow-auto overscroll-x-contain">
        <table className="w-full text-center text-xs tabular-nums sm:text-sm">
          <thead className="sticky top-0 z-10 bg-raised">
            <tr><th colSpan={6} className={`${WIDE} py-2`}>Calls (CE)</th><th className={WIDE} /><th colSpan={6} className={WIDE}>Puts (PE)</th></tr>
            <tr className="lg:hidden"><th colSpan={2} className="py-2">Calls (CE)</th><th /><th colSpan={2}>Puts (PE)</th></tr>
            <tr className={SMALL}>{head(names, 'c')}<th scope="col" className="px-0.5 font-semibold sm:px-3">Strike</th>{head([...names].reverse(), 'p')}</tr>
          </thead>
          <tbody>
            {rows.map(({ strike }) => (
              <tr key={strike} ref={strike === nearest ? middle : undefined} className={`border-t ${strike === nearest ? 'border-y-2 border-accent' : 'border-line'}`}>
                {cells(strike, 'CE')}
                <th scope="row" className="px-0.5 font-semibold sm:px-3">{count(strike)}{strike === nearest && <span className="block text-xs font-medium text-accent">Market</span>}{tag(strike) && <span className="block text-xs font-medium text-warn">{tag(strike)}</span>}</th>
                {cells(strike, 'PE')}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={`text-xs ${SMALL}`}>
        <span className={`mr-1 inline-block h-3 w-3 align-middle border border-warn ${IN_THE_MONEY}`} /> In the money. One contract is {chain.lot} units.
        {' '}{chain.expiries.length ? 'From your Angel One account' : 'Closing prices'}{chain.asOf && `, ${chain.expiries.length ? 'prices of ' : ''} ${new Date(chain.asOf).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`}.
      </p>
    </section>
  );
};
