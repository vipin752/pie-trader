import React, { useCallback, useState } from 'react';
import { pieApi, type Bar, type Charts as Both, type Level } from '../services/pieApiClient';
import { Card, Chip, Stat, type Tone } from './Look';
import { usePolling } from './TradingDesk';

const num = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const time = (iso: string) => iso.slice(11, 16);
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const WAY = { CE: '▲ up', PE: '▼ down' } as const;
const W = 420, H = 260, RIGHT = 68, TOP = 10, BOTTOM = 22, TEXT = 12;
/** Something that happened, drawn at its candle. */
export interface Mark { at: string; price: number; text: string; tone: Line['tone']; below?: boolean }
export interface Line { name: string; price: number; tone: 'up' | 'down' | 'warn' | 'accent' }

/** Five-minute candles with price lines. Lines far from the candles are left out, so that the candles stay readable. */
export const Candles: React.FC<{
  title: string; bars: Bar[]; lines?: Line[]; band?: { top: number; bottom: number; side: 'CE' | 'PE' } | null;
  marks?: Mark[]; pointed?: string | null; onPoint?: (at: string | null) => void;
}> = ({ title, bars, lines = [], band, marks = [], pointed, onPoint }) => {
  if (!bars.length) return <p className="well flex min-h-40 items-center justify-center p-4 text-center text-soft">No prices to draw.</p>;
  let low = Math.min(...bars.map((b) => b[3])), high = Math.max(...bars.map((b) => b[2]));
  const room = Math.max(high - low, high * 0.0005);
  const near = lines.filter((l) => l.price >= low - room * 0.5 && l.price <= high + room * 0.5);
  low = Math.min(low, ...near.map((l) => l.price)) - room * 0.04;
  high = Math.max(high, ...near.map((l) => l.price)) + room * 0.04;
  const y = (p: number) => TOP + ((high - p) / (high - low)) * (H - TOP - BOTTOM);
  const slots = Math.max(bars.length, 30), step = (W - RIGHT) / slots;
  const ticks = Array.from({ length: 5 }, (_, i) => low + ((high - low) * (i + 0.5)) / 5);
  const last = bars[bars.length - 1];
  const place = (at: string) => bars.filter((b) => b[0] <= at).length - 1;
  const point = pointed ? place(pointed) : -1;
  const follow = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect(), i = Math.floor((((e.clientX - box.left) / box.width) * W) / step);
    onPoint?.(bars[i]?.[0] ?? null);
  };
  const read = bars[point >= 0 ? point : bars.length - 1];
  return (
    <>
    {onPoint && <p className="num text-xs text-soft">{time(read[0])} · open {num(read[1])} · high {num(read[2])} · low {num(read[3])} · close {num(read[4])}</p>}
    <svg viewBox={`0 0 ${W} ${H}`} onPointerMove={onPoint && follow} onPointerLeave={onPoint && (() => onPoint(null))} role="img" aria-label={`${title}: from ${num(bars[0][1])} at ${time(bars[0][0])} to ${num(last[4])} at ${time(last[0])}`} className="num block w-full">
      {ticks.map((t) => <g key={t}><line x1={0} x2={W - RIGHT} y1={y(t)} y2={y(t)} stroke="var(--pie-line)" strokeWidth={0.7} /><text x={W - RIGHT + 5} y={y(t) + 3.5} fontSize={TEXT} fill="var(--pie-soft)">{num(t)}</text></g>)}
      {band && band.top > low && band.bottom < high && <rect x={0} width={W - RIGHT} y={y(Math.min(high, band.top))} height={Math.max(2, y(Math.max(low, band.bottom)) - y(Math.min(high, band.top)))} fill={band.side === 'CE' ? 'var(--pie-up)' : 'var(--pie-down)'} opacity={0.13} />}
      {bars.map((b, i) => {
        const x = i * step + step / 2, up = b[4] >= b[1], color = up ? 'var(--pie-up)' : 'var(--pie-down)';
        return (
          <g key={b[0]}>
            <title>{`${time(b[0])}: open ${num(b[1])}, high ${num(b[2])}, low ${num(b[3])}, close ${num(b[4])}`}</title>
            <line x1={x} x2={x} y1={y(b[2])} y2={y(b[3])} stroke={color} strokeWidth={1} />
            <rect x={x - step * 0.34} width={step * 0.68} y={y(Math.max(b[1], b[4]))} height={Math.max(1, Math.abs(y(b[1]) - y(b[4])))} fill={color} fillOpacity={up ? 0.25 : 1} stroke={color} strokeWidth={0.8} />
            {i % Math.ceil(slots / 5) === 0 && <text x={x} y={H - 6} fontSize={TEXT} textAnchor={i ? 'middle' : 'start'} fill="var(--pie-soft)">{time(b[0])}</text>}
          </g>
        );
      })}
      {marks.map((m, i) => {
        const at = place(m.at);
        if (at < 0 || m.at < bars[0][0]) return null;
        const x = at * step + step / 2, edge = m.below ? Math.min(H - BOTTOM - 4, y(bars[at][3]) + 13) : Math.max(TOP + 9, y(bars[at][2]) - 6);
        return <text key={i} x={Math.min(W - RIGHT - 12, Math.max(12, x))} y={edge} textAnchor="middle" fontSize={10.5} fontWeight={700} fill={`var(--pie-${m.tone})`} stroke="var(--pie-panel)" strokeWidth={3} paintOrder="stroke">{m.text}</text>;
      })}
      {point >= 0 && <line x1={point * step + step / 2} x2={point * step + step / 2} y1={TOP} y2={H - BOTTOM} stroke="var(--pie-ink)" strokeWidth={0.7} strokeDasharray="3 3" />}
      {near.map((l, i) => (
        <g key={l.name + l.price}>
          <line x1={0} x2={W - RIGHT} y1={y(l.price)} y2={y(l.price)} stroke={`var(--pie-${l.tone})`} strokeWidth={1} strokeDasharray="5 4" />
          <text x={i % 2 ? (W - RIGHT) / 2 : 6} y={y(l.price) - 3} fontSize={TEXT} fontWeight={600} fill={`var(--pie-${l.tone})`} stroke="var(--pie-panel)" strokeWidth={3} paintOrder="stroke">{l.name} {num(l.price)}</text>
        </g>
      ))}
    </svg>
    </>
  );
};

const SHORT: Record<string, string> = { 'Previous day high': 'PDH', 'Previous day low': 'PDL', 'Previous day close': 'PDC', 'Previous week high': 'PWH', 'Previous week low': 'PWL', 'Opening range high': 'OR high', 'Opening range low': 'OR low' };
const levelLines = (levels: Level[]): Line[] => levels.filter((l) => SHORT[l.name]).map((l) => ({ name: SHORT[l.name], price: l.price, tone: l.side === 'BSL' ? 'down' : l.side === 'SSL' ? 'up' : 'accent' }));
const CHECK: Record<string, [string, Tone]> = { LIVE: ['Live', 'up'], PASS: ['Pass', 'up'], STALE: ['Old', 'warn'], HISTORICAL: ['Historical', 'warn'], MISSING: ['Missing', 'down'], FAIL: ['Fail', 'down'] };

/** `plan`: entry, stop and targets of the option. `until`: both charts as they were when the card was found. */
export const TwoCharts: React.FC<{ symbol?: string; option?: string; expiry?: string; until?: string; plan?: Line[] }> = ({ symbol = 'NIFTY', option, expiry, until, plan = [] }) => {
  const [chosen, setChosen] = useState('');
  const [end, setEnd] = useState('');
  const ask = useCallback(() => pieApi.getCharts(symbol, chosen || option, chosen ? end : expiry, until), [symbol, chosen, end, option, expiry, until]);
  const { value: c, error } = usePolling(ask, true, until ? 300_000 : 15_000);
  if (error && !c) return <p role="alert" className="text-sm text-down">{error}</p>;
  if (!c) return <p className="text-sm">Loading both charts…</p>;
  if (c.error) return <p className="card p-5 text-sm">{c.error}</p>;
  const zone = c.zones.find((z) => z.state === 'OPEN' || z.state === 'HELD');
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-soft">{day(c.day)}, as of {time(c.at)}{until && ', when the card was found'}</p>
        {!option && c.options.length > 0 && c.option && (
          <label className="flex items-center gap-2">Option
            <select value={chosen || c.option.name} onChange={(e) => { setEnd(c.option!.expiry); setChosen(e.target.value); }} className="min-h-[44px] rounded-lg border border-edge bg-field px-3">
              {c.options.map((o) => <option key={o}>{o}</option>)}
            </select>
          </label>
        )}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <figure className="well space-y-2 p-3"><figcaption className="font-semibold">{symbol}, 5 minutes</figcaption><Candles title={symbol} bars={c.index} lines={levelLines(c.levels)} band={zone} /></figure>
        <figure className="well space-y-2 p-3"><figcaption className="font-semibold">{c.option ? `${symbol} ${c.option.name}, 5 minutes` : 'Option'}</figcaption><Candles title={c.option?.name ?? 'Option'} bars={c.option?.candles ?? []} lines={plan} /></figure>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2">
        {c.checks.map((k) => <li key={k.name} className="well flex items-start justify-between gap-2 p-3"><span><span className="font-semibold">{k.name}</span>{k.note && <span className="block text-xs text-soft">{k.note}</span>}</span><Chip tone={CHECK[k.state][1]}>{CHECK[k.state][0]}</Chip></li>)}
      </ul>
      <p className={c.both ? 'text-up' : 'text-warn'}>{c.both ? 'Both charts are live and belong together.' : until ? 'These are the charts of that moment.' : 'Both charts are not live, so this is for review and no trade is possible from it.'}</p>
      {zone && <p className="text-xs text-soft">Shaded: {zone.kind.toLowerCase()} {num(zone.bottom)} to {num(zone.top)}.</p>}
    </div>
  );
};

const STATE: Record<Level['state'], [string, Tone]> = { OPEN: ['Open', 'accent'], SWEPT: ['Swept', 'warn'], TESTING: ['Being tested', 'warn'], BROKEN: ['Broken', 'soft'], REFERENCE: ['Reference', 'soft'] };

export const LiquidityMap: React.FC = () => {
  const ask = useCallback(() => pieApi.getCharts('NIFTY'), []);
  const { value: c, error } = usePolling(ask, true, 30_000);
  return (
    <Card id="map-title" title="NIFTY 50: liquidity map (SMC and ICT)" aside={c && !c.error ? <Chip tone={c.checks[0].state === 'LIVE' ? 'up' : 'warn'}>{c.checks[0].state === 'LIVE' ? 'Live' : `${day(c.day)}, ${time(c.at)}`}</Chip> : undefined}>
      {error && !c && <p role="alert" className="text-down">{error}</p>}
      {!c && !error && <p>Loading…</p>}
      {c?.error && <p>{c.error}</p>}
      {c && !c.error && (
        <>
          <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat label="15-minute structure">{c.structure['15']}</Stat><Stat label="5-minute structure">{c.structure['5']}</Stat>
            <Stat label="Open liquidity above" tone="text-down">{c.targets.CE.map(num).join(', ') || 'none known'}</Stat><Stat label="Open liquidity below" tone="text-up">{c.targets.PE.map(num).join(', ') || 'none known'}</Stat>
          </dl>
          {c.range && <p>The last 15-minute range is {num(c.range.low)} to {num(c.range.high)}, with the middle at {num(c.range.middle)}. Price is {{ DISCOUNT: 'in its lower half (discount)', PREMIUM: 'in its upper half (premium)', ABOVE: 'above it', BELOW: 'below it' }[c.range.where]}. OTE for calls {c.range.ote_calls.map(num).join(' to ')}, for puts {c.range.ote_puts.map(num).join(' to ')}.</p>}
          <div className="grid gap-5 xl:grid-cols-2">
            <div>
              <h3 className="mb-1 font-semibold">Levels</h3>
              <table className="w-full text-left tabular-nums"><tbody>
                {c.levels.map((l) => <tr key={l.name} className="border-t border-line"><td className="py-2 pr-2 !font-sans">{l.name}</td><td className="pr-2 font-semibold">{num(l.price)}</td><td className="text-right !font-sans"><Chip tone={STATE[l.state][1]}>{l.swept_at ? 'Swept, then broken' : STATE[l.state][0]}{l.at && l.state !== 'OPEN' ? ` ${time(l.at)}` : ''}</Chip></td></tr>)}
              </tbody></table>
            </div>
            <div className="space-y-5">
              <div>
                <h3 className="mb-1 font-semibold">Events of the day, 5-minute chart</h3>
                {c.events.length === 0 && <p>None.</p>}
                <ul className="divide-y divide-line">{c.events.slice(-8).reverse().map((e) => <li key={e.at + e.kind + e.level} className="flex flex-wrap justify-between gap-2 py-2"><span><span className="num text-soft">{time(e.at)}</span> {e.kind}</span><span className={e.side === 'CE' ? 'text-up' : 'text-down'}>{WAY[e.side]} <span className="num">{num(e.level)}</span></span></li>)}</ul>
              </div>
              <div>
                <h3 className="mb-1 font-semibold">Zones nearest to the price, 15-minute chart</h3>
                {c.zones.length === 0 && <p>None.</p>}
                <ul className="divide-y divide-line">{c.zones.slice(0, 6).map((z) => <li key={z.kind + z.since + z.top} className="flex flex-wrap justify-between gap-2 py-2"><span>{z.kind} <span className="text-soft">{z.state.toLowerCase()}</span></span><span className={z.side === 'CE' ? 'text-up' : 'text-down'}>{WAY[z.side]} <span className="num">{num(z.bottom)} to {num(z.top)}</span></span></li>)}</ul>
              </div>
              {c.pools.some((p) => p.equal) && <p>Equal highs or lows: {c.pools.filter((p) => p.equal).map((p) => `${num(p.price)} (${p.touches} times)`).join(', ')}.</p>}
            </div>
          </div>
          <p className="text-xs text-soft">This explains the market. A sweep alone is never an entry, and nothing here changes a trade or its score.</p>
        </>
      )}
    </Card>
  );
};
