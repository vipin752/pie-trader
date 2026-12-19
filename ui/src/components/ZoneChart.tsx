import React, { useEffect, useRef, useState } from 'react';
import type { StructureView, ZoneView } from '../services/pieApiClient';

const num = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const W = 1000, H = 460, RIGHT = 84, TOP = 14, BOTTOM = 26;
const color = (side: 'CE' | 'PE') => (side === 'CE' ? 'var(--pie-up)' : 'var(--pie-down)');
export const FAMILY = ['Blocks', 'Gaps', 'Rejection', 'Parent chart', 'Swings', 'Breaks and sweeps'] as const;
export type Family = (typeof FAMILY)[number];
export const familyOf = (z: ZoneView): Family => (z.kind.includes('gap') ? 'Gaps' : z.kind.startsWith('Rejection') ? 'Rejection' : 'Blocks');

/** Candles of one timeframe with named zones from the candle that made them, swings and breaks. Everything on it was known at its last candle. */
export const ZoneChart: React.FC<{ v: StructureView; shown: Set<Family>; count: number; chosen: string | null }> = ({ v, shown, count, chosen }) => {
  const [point, setPoint] = useState(-1);
  // On a phone the chart is wider than the screen: start at its newest candle.
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => { if (frame.current) frame.current.scrollLeft = frame.current.scrollWidth; }, [v.frame, count]);
  const bars = v.candles.slice(-count);
  if (!bars.length) return <p className="well p-4 text-center text-soft">No prices to draw.</p>;
  const day = v.frame === 'day';
  let low = Math.min(...bars.map((b) => b[3])), high = Math.max(...bars.map((b) => b[2]));
  const room = (high - low) * 0.08;
  low -= room; high += room;
  const step = (W - RIGHT) / bars.length, y = (p: number) => TOP + ((high - p) / (high - low)) * (H - TOP - BOTTOM);
  const at = (iso: string) => Math.max(0, bars.findIndex((b) => b[0] >= iso));
  const label = (iso: string) => (day ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : iso.slice(11, 16) === '09:15' || Number(v.frame) >= 30 ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : iso.slice(11, 16));
  const zones = [...(shown.has('Parent chart') ? v.parentZones.filter((z) => shown.has(familyOf(z))).map((z) => ({ ...z, parent: true })) : []), ...v.zones.filter((z) => shown.has(familyOf(z))).map((z) => ({ ...z, parent: false }))]
    .filter((z) => z.top > low && z.bottom < high);
  // Names that would cover each other: the zone nearest to the price, or the one pointed at in the table, keeps its name. The table names all of them.
  const keyOf = (z: ZoneView) => `${z.frame}${z.kind}${z.created}${z.top}`;
  const middle = (z: ZoneView) => Math.min(H - BOTTOM - 4, Math.max(TOP + 10, (y(Math.min(high, z.top)) + y(Math.max(low, z.bottom))) / 2 + 4));
  const named = new Map<(typeof zones)[number], number>();
  for (const z of [...zones].sort((a, b) => Number(keyOf(b) === chosen) - Number(keyOf(a) === chosen) || Math.abs(middle(a) - y(v.price)) - Math.abs(middle(b) - y(v.price))))
    if (![...named.values()].some((t) => Math.abs(t - middle(z)) < 13)) named.set(z, middle(z));
  const read = bars[point >= 0 ? point : bars.length - 1];
  return (
    <>
      <p className="num text-xs text-soft">{new Date(read[0]).toLocaleString('en-IN', day ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · open {num(read[1])} · high {num(read[2])} · low {num(read[3])} · close {num(read[4])}</p>
      <div ref={frame} className="overflow-x-auto"><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`NIFTY, ${day ? 'days' : `${v.frame} minutes`}, with ${zones.length} zones. Last price ${num(v.price)}`} className="num block w-full min-w-[680px]"
        onPointerMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); setPoint(Math.min(bars.length - 1, Math.max(0, Math.floor((((e.clientX - b.left) / b.width) * W) / step)))); }} onPointerLeave={() => setPoint(-1)}>
        {Array.from({ length: 6 }, (_, i) => low + ((high - low) * (i + 0.5)) / 6).map((t) => <g key={t}><line x1={0} x2={W - RIGHT} y1={y(t)} y2={y(t)} stroke="var(--pie-line)" strokeWidth={0.7} /><text x={W - RIGHT + 6} y={y(t) + 4} fontSize={12} fill="var(--pie-soft)">{num(t)}</text></g>)}
        {zones.map((z, i) => {
          const x = z.created < bars[0][0] ? 0 : at(z.created) * step, top = y(Math.min(high, z.top)), height = Math.max(2, y(Math.max(low, z.bottom)) - top), key = keyOf(z);
          return (
            <g key={key + i} opacity={chosen && chosen !== key ? 0.3 : 1}>
              <rect x={x} width={W - RIGHT - x} y={top} height={height} fill={color(z.side)} fillOpacity={z.parent ? 0.06 : 0.14} stroke={color(z.side)} strokeOpacity={0.6} strokeWidth={chosen === key ? 2 : 0.8} strokeDasharray={z.parent ? '6 4' : undefined} />
              {named.has(z) && <text x={W - RIGHT - 6} y={named.get(z)} textAnchor="end" fontSize={11.5} fontWeight={600} fill={color(z.side)} stroke="var(--pie-panel)" strokeWidth={3} paintOrder="stroke">{z.parent ? `${z.frame === 'day' ? 'day' : z.frame === '60' ? '1 hour' : `${z.frame} min`}: ` : ''}{z.kind}{z.touches ? `, ${z.touches}×` : ''}</text>}
            </g>
          );
        })}
        {bars.map((b, i) => {
          const x = i * step + step / 2, up = b[4] >= b[1], c = up ? 'var(--pie-up)' : 'var(--pie-down)';
          return (
            <g key={b[0]}>
              <line x1={x} x2={x} y1={y(b[2])} y2={y(b[3])} stroke={c} strokeWidth={1} />
              <rect x={x - step * 0.34} width={step * 0.68} y={y(Math.max(b[1], b[4]))} height={Math.max(1, Math.abs(y(b[1]) - y(b[4])))} fill={c} fillOpacity={up ? 0.25 : 1} stroke={c} strokeWidth={0.8} />
              {i % Math.ceil(bars.length / 8) === 0 && <text x={x} y={H - 8} fontSize={12} textAnchor={i ? 'middle' : 'start'} fill="var(--pie-soft)">{label(b[0])}</text>}
            </g>
          );
        })}
        {shown.has('Swings') && v.swings.filter((s) => s.at >= bars[0][0]).map((s) => <text key={s.at + s.name} x={at(s.at) * step + step / 2} y={y(s.price) + (s.top ? -7 : 16)} textAnchor="middle" fontSize={11} fontWeight={700} fill="var(--pie-ink)" stroke="var(--pie-panel)" strokeWidth={3} paintOrder="stroke">{s.name}</text>)}
        {shown.has('Breaks and sweeps') && v.events.filter((e) => e.at >= bars[0][0]).slice(-12).map((e) => {
          const i = at(e.at), name = { 'Break of structure': 'BOS', 'Change of character': 'CHoCH', 'Market structure shift': 'MSS', 'Liquidity sweep': 'sweep' }[e.kind] ?? e.kind;
          return <g key={e.at + e.kind + e.level}><line x1={Math.max(0, (i - 8) * step)} x2={i * step + step / 2} y1={y(e.level)} y2={y(e.level)} stroke="var(--pie-accent)" strokeWidth={1} strokeDasharray="3 3" /><text x={Math.max(2, (i - 8) * step)} y={y(e.level) - 4} fontSize={10.5} fill="var(--pie-accent)" stroke="var(--pie-panel)" strokeWidth={3} paintOrder="stroke">{name}</text></g>;
        })}
        <line x1={0} x2={W - RIGHT} y1={y(v.price)} y2={y(v.price)} stroke="var(--pie-ink)" strokeWidth={0.8} strokeDasharray="2 4" />
        <text x={W - RIGHT + 6} y={y(v.price) + 4} fontSize={12.5} fontWeight={700} fill="var(--pie-ink)" stroke="var(--pie-panel)" strokeWidth={4} paintOrder="stroke">{num(v.price)}</text>
        {point >= 0 && <line x1={point * step + step / 2} x2={point * step + step / 2} y1={TOP} y2={H - BOTTOM} stroke="var(--pie-ink)" strokeWidth={0.7} strokeDasharray="3 3" />}
      </svg></div>
    </>
  );
};
