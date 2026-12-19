import React from 'react';
import { Area, AreaChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { pieApi } from '../services/pieApiClient';
import { Card, Chip, Stat } from './Look';
import { usePolling } from './TradingDesk';

const signed = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
const price = (n: number | null) => (n === null ? '–' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const tone = (n: number) => (n > 0 ? 'text-up' : n < 0 ? 'text-down' : '');
const when = (ms: number) => new Date(ms).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const ESTIMATE = 'Charges are an estimate: ₹20 an order, STT 0.15% of the sale, exchange and SEBI charges, GST and stamp duty, as of December 2026.';

/** What the closed paper trades add up to. */
export const Performance: React.FC = () => {
  const { value, error } = usePolling(pieApi.getJournal, true, 30_000);
  const s = value?.summary;
  return (
    <Card id="performance-title" title="Performance of the paper trades" aside={s && s.trades > 0 && s.trades < 30 ? <Chip tone="warn">Only {s.trades} trades: proves nothing yet</Chip> : undefined}>
      {error && !value && <p role="alert" className="text-down">{error}</p>}
      {!value && !error && <p>Loading…</p>}
      {s && s.trades === 0 && <p>No paper trade is closed yet. The curve and the figures start with the first one.</p>}
      {value && s && s.trades > 0 && (
        <>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="After charges" tone={tone(s.net)}>{signed(s.net)}</Stat><Stat label="Before charges" tone={tone(s.gross)}>{signed(s.gross)}</Stat><Stat label="Charges">{`₹${Math.round(s.charges).toLocaleString('en-IN')}`}</Stat><Stat label="Largest fall" note="from the best total">{`₹${Math.round(s.largestFall).toLocaleString('en-IN')}`}</Stat>
            <Stat label="Won" note={`${s.won} won, ${s.lost} lost`}>{s.winRate === null ? '–' : `${s.winRate.toFixed(0)}%`}</Stat><Stat label="Average trade">{s.average === null ? '–' : signed(s.average)}</Stat><Stat label="Average in R" note="before charges">{s.averageR === null ? '–' : `${s.averageR > 0 ? '+' : ''}${s.averageR.toFixed(2)}R`}</Stat><Stat label="Won for ₹1 lost">{s.profitFactor === null ? 'No loss yet' : `₹${s.profitFactor.toFixed(2)}`}</Stat>
          </dl>
          <div className="h-56" role="img" aria-label={`Total after ${s.trades} trades: ${signed(s.net)}`}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={[{ n: 0, total: 0, at: '' }, ...value.curve.map((p, i) => ({ n: i + 1, total: p.total, at: when(p.at) }))]} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <XAxis dataKey="n" tick={{ fontSize: 11, fill: 'var(--pie-soft)' }} stroke="var(--pie-line)" label={{ value: 'Trades', position: 'insideBottomRight', fontSize: 11, fill: 'var(--pie-soft)', offset: 0 }} />
                <YAxis width={64} tickFormatter={(v: number) => v.toLocaleString('en-IN')} tick={{ fontSize: 11, fill: 'var(--pie-soft)' }} stroke="var(--pie-line)" />
                <ReferenceLine y={0} stroke="var(--pie-edge)" />
                <Tooltip contentStyle={{ background: 'var(--pie-panel)', border: '1px solid var(--pie-line)', borderRadius: 8 }} formatter={(v) => [signed(Number(v)), 'Total after charges']} labelFormatter={(n, p) => `${n} trades${p?.[0]?.payload?.at ? `, ${p[0].payload.at}` : ''}`} />
                <Area dataKey="total" stroke="var(--pie-accent)" fill="var(--pie-accent)" fillOpacity={0.14} strokeWidth={2} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
      <p className="text-xs text-soft">{ESTIMATE} Paper trades buy at the asking price and sell at the bid, always in full. Real orders may fill worse, or in parts.</p>
    </Card>
  );
};

export const TradeJournal: React.FC = () => {
  const { value, error } = usePolling(pieApi.getJournal, true, 30_000);
  return (
    <Card id="journal-title" title="Trade journal">
      {error && !value && <p role="alert" className="text-down">{error}</p>}
      {value?.trades.length === 0 && <p>No paper trade is closed yet.</p>}
      {value && value.trades.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left tabular-nums">
            <thead className="text-xs text-soft"><tr>{['Closed', 'Option', 'Plan', 'Entry', 'First stop', 'Exit', 'Why', 'Before charges', 'Charges', 'Result', 'R'].map((h) => <th key={h} className="py-2 pr-4 font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {value.trades.map((t) => (
                <tr key={`${t.closedAt}${t.option}`} className="border-t border-line">
                  <td className="py-2.5 pr-4">{when(t.closedAt)}</td><td className="pr-4">{t.symbol} {t.option}</td><td className="pr-4">{t.play ? `1:${t.play}` : '–'}{t.byHand && ', by hand'}{t.lots ? `, ${t.lots} lots` : ''}</td><td className="pr-4">{price(t.entry)}</td><td className="pr-4">{price(t.stop)}</td><td className="pr-4">{price(t.exit)}</td>
                  <td className="pr-4">{t.reason?.toLowerCase().replaceAll('_', ' ') ?? '–'}</td><td className={`pr-4 ${tone(t.gross)}`}>{signed(t.gross)}</td><td className="pr-4">{t.charges === null ? 'not known' : `₹${t.charges.toFixed(0)}`}</td><td className={`pr-4 font-semibold ${tone(t.net)}`}>{signed(t.net)}</td><td>{t.r === null ? '–' : `${t.r > 0 ? '+' : ''}${t.r.toFixed(2)}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-soft">{ESTIMATE}</p>
    </Card>
  );
};
