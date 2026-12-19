import React, { useCallback, useState } from 'react';
import { pieApi, type LongLevel, type StructureView } from '../services/pieApiClient';
import { Card, Chip, Page, Stat, type Tone } from './Look';
import { usePolling } from './TradingDesk';
import { FAMILY, familyOf, ZoneChart, type Family } from './ZoneChart';

const num = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', iso.length > 10 ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
const FRAMES = [['3', '3 min'], ['5', '5 min'], ['15', '15 min'], ['30', '30 min'], ['60', '1 hour'], ['day', 'Day']] as const;
const frameName = (f: string | null) => FRAMES.find(([id]) => id === f)?.[1] ?? '';
const STATE: Record<string, [string, Tone]> = { FRESH: ['Fresh', 'accent'], TOUCHED: ['Touched', 'warn'], FILLED: ['Filled', 'soft'], TURNED: ['Turned', 'warn'], RECLAIMED: ['Reclaimed', 'accent'] };
export const way = (s: 'CE' | 'PE' | null) => (s === 'CE' ? '▲ Up' : s === 'PE' ? '▼ Down' : 'No clear way');
const tone = (s: 'CE' | 'PE' | null): Tone => (s === 'CE' ? 'up' : s === 'PE' ? 'down' : 'soft');

export const useStructure = (frame: string) => {
  const ask = useCallback(() => pieApi.getStructure(frame), [frame]);
  return usePolling(ask, true, 60_000);
};

/** One chart with named zones and their lives, its larger chart, and where liquidity of the longer past lies. It explains and trades nothing. */
export const ZoneStructure: React.FC = () => {
  const [frame, setFrame] = useState('15');
  const [shown, setShown] = useState<Set<Family>>(new Set<Family>(['Blocks', 'Gaps', 'Swings', 'Breaks and sweeps']));
  const [count, setCount] = useState(80);
  const [chosen, setChosen] = useState<string | null>(null);
  const { value, error } = useStructure(frame);
  const v = value && !value.error && value.frame === frame ? value : null;
  const flip = (f: Family) => setShown((s) => { const next = new Set(s); if (!next.delete(f)) next.add(f); return next; });
  const key = (z: StructureView['zones'][number]) => `${z.frame}${z.kind}${z.created}${z.top}`;
  return (
    <Page title="Zone and structure" aside={v && `NIFTY 50, as of ${when(v.at)}`}>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Timeframe">
        {FRAMES.map(([id, name]) => <button key={id} type="button" aria-pressed={frame === id} onClick={() => { setFrame(id); setChosen(null); }} className={`min-h-[44px] rounded-lg border px-4 text-sm font-semibold cursor-pointer ${frame === id ? 'border-accent bg-brand text-white' : 'border-edge'}`}>{name}</button>)}
      </div>
      {error && !v && <p role="alert" className="text-sm text-down">{error}</p>}
      {value?.error && <p className="card p-5 text-sm">{value.error}</p>}
      {!v && !error && !value?.error && <p className="text-sm">Reading the chart. This takes a few seconds…</p>}
      {v && (
        <>
          <Card id="zone-chart-title" title={`NIFTY 50, ${frameName(v.frame)}`} aside={<div className="flex flex-wrap gap-2"><Chip tone={tone(v.trend)}>{way(v.trend)}</Chip>{v.parent && <Chip tone={tone(v.parentTrend)}>{frameName(v.parent)}: {way(v.parentTrend)}</Chip>}</div>}>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              {FAMILY.filter((f) => f !== 'Parent chart' || v.parent).map((f) => <label key={f} className="flex min-h-[44px] items-center gap-2 cursor-pointer"><input type="checkbox" checked={shown.has(f)} onChange={() => flip(f)} className="size-5" />{f === 'Parent chart' ? `Zones of ${frameName(v.parent)}` : f}</label>)}
              <label className="flex min-h-[44px] items-center gap-2">Zoom<input type="range" min={25} max={v.candles.length} value={Math.min(count, v.candles.length)} onChange={(e) => setCount(Number(e.target.value))} aria-label="How many candles are shown" className="w-36" /></label>
            </div>
            <ZoneChart v={v} shown={shown} count={count} chosen={chosen} />
            {v.inducement.map((i) => <p key={i.side}><strong>Inducement:</strong> stops rest at {num(i.price)}, before the {i.side === 'CE' ? 'buyers’' : 'sellers’'} block {num(i.block[0])} to {num(i.block[1])}. Price often takes them first.</p>)}
            <p className="text-xs text-soft">Index prices in points. Only finished candles count. Nothing on this page opens or refuses a trade.</p>
          </Card>
          <Card id="zone-list-title" title="Zones near the price">
            {v.zones.length === 0 && <p>No zone within 4% of the price.</p>}
            {v.zones.length > 0 && (
              <div className="overflow-x-auto"><table className="w-full min-w-[860px] text-left tabular-nums">
                <thead className="text-xs text-soft"><tr>{['Zone', 'Speaks for', 'From', 'To', 'State', 'Touches', 'First touch', 'Deepest', 'Best move away', 'Made by', 'In a larger zone'].map((h) => <th key={h} className="py-2 pr-4 font-medium">{h}</th>)}</tr></thead>
                <tbody>{v.zones.filter((z) => shown.has(familyOf(z))).map((z) => (
                  <tr key={key(z)} onPointerEnter={() => setChosen(key(z))} onPointerLeave={() => setChosen(null)} className="border-t border-line">
                    <td className="py-2.5 pr-4 !font-sans"><span className="font-semibold">{z.kind}</span><span className="block text-xs text-soft">{when(z.created)}</span></td>
                    <td className={`pr-4 !font-sans ${z.side === 'CE' ? 'text-up' : 'text-down'}`}>{z.side === 'CE' ? 'Buyers' : 'Sellers'}</td><td className="pr-4">{num(z.bottom)}</td><td className="pr-4">{num(z.top)}</td>
                    <td className="pr-4 !font-sans"><Chip tone={STATE[z.state]?.[1] ?? 'soft'}>{STATE[z.state]?.[0] ?? z.state}</Chip></td><td className="pr-4">{z.touches}</td><td className="pr-4 !font-sans">{when(z.firstTouch)}</td>
                    <td className="pr-4">{z.touches ? `${z.depthPct}%` : '–'}</td><td className="pr-4">{z.touches ? `${z.reaction}×` : '–'}</td><td className="pr-4 !font-sans">{z.madeBy}</td><td className="!font-sans">{z.inParent ?? 'No'}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
            <p className="text-xs text-soft">Best move away: how far price went after a touch, in heights of the zone. A count of the past, not a promise.</p>
          </Card>
          <LongLiquidity levels={v.long} />
        </>
      )}
    </Page>
  );
};

const LEVEL: Record<LongLevel['state'], [string, Tone]> = { OPEN: ['Open', 'accent'], SWEPT: ['Swept', 'warn'], BROKEN: ['Broken', 'soft'] };

export const LongLiquidity: React.FC<{ levels: LongLevel[] }> = ({ levels }) => (
  <Card id="long-title" title="Liquidity of the longer past">
    <div className="overflow-x-auto"><table className="w-full min-w-[680px] text-left tabular-nums">
      <thead className="text-xs text-soft"><tr>{['Level', 'Price', 'Since then', 'Day', 'Daily chart turned after the sweep', 'Period'].map((h) => <th key={h} className="py-2 pr-4 font-medium">{h}</th>)}</tr></thead>
      <tbody>{levels.map((l) => (
        <tr key={l.name} className="border-t border-line">
          <td className="py-2.5 pr-4 font-semibold !font-sans">{l.name}</td><td className="pr-4">{num(l.price)}</td><td className="pr-4 !font-sans"><Chip tone={LEVEL[l.state][1]}>{LEVEL[l.state][0]}</Chip></td>
          <td className="pr-4 !font-sans">{when(l.at)}</td><td className="pr-4 !font-sans">{l.state !== 'SWEPT' ? '–' : l.confirmed ? `Yes, on ${when(l.confirmed)}` : 'Not yet: a sweep alone says nothing'}</td>
          <td className="!font-sans">{when(l.from)} to {when(l.to)}{!l.whole && <span className="block text-xs text-warn">Only a part of this period is stored</span>}</td>
        </tr>
      ))}</tbody>
    </table></div>
  </Card>
);

/** The same facts in sentences, and what to watch for on each side. */
export const Story: React.FC<{ v: StructureView; old: string | null }> = ({ v, old }) => (
  <Card id="story-title" title="The market in words" aside={old && <Chip tone="warn">{old}</Chip>}>
    <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
      <Stat label="Intraday side" note="four of the five charts">{way(v.side)}</Stat>
      {(['day', 'week', 'month'] as const).map((k) => <Stat key={k} label={`Last finished ${k}`} note="for confidence only">{way(v.bias[k])}</Stat>)}
    </dl>
    <ul className="space-y-1">{v.story.sentences.map((s) => <li key={s}>{s}</li>)}</ul>
    <div className="grid gap-4 md:grid-cols-2">{v.story.scenarios.map((s) => (
      <div key={s.side} className="well space-y-1 p-4"><h3 className={`font-semibold ${s.side === 'CE' ? 'text-up' : 'text-down'}`}>{s.side === 'CE' ? 'If buyers win' : 'If sellers win'}</h3><p>{s.if}</p><p>{s.then}</p><p className="text-soft">{s.not}</p>{s.trap && <p className="text-soft">{s.trap}</p>}</div>
    ))}</div>
    <p className="text-xs text-soft">Made from stored levels and finished candles. No chance is named, because none is measured for it.</p>
  </Card>
);
