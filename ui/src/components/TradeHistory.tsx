import React, { useCallback, useEffect, useState } from 'react';
import { pieApi, type Bar, type PastDecision, type Replay } from '../services/pieApiClient';
import { Candles, type Line, type Mark } from './Charts';
import { Evidence, PlanChoice } from './Decision';
import { Card, Chip, Stat, type Tone } from './Look';
import { usePolling } from './TradingDesk';

const inr = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
const num = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const time = (iso: string) => iso.slice(11, 16);
const date = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' });
const tone = (n: number) => (n > 0 ? 'text-up' : n < 0 ? 'text-down' : '');
const RESULT: Record<PastDecision['result'], [string, Tone]> = { WIN: ['Won', 'up'], LOSS: ['Lost', 'down'], 'BREAK EVEN': ['Break-even', 'accent'], REJECTED: ['Refused', 'soft'] };
const PAGE = 20;

const FILTERS: { name: string; options: [string, string, (t: PastDecision) => boolean][] }[] = [
  { name: 'Result', options: [['traded', 'Traded', (t) => t.result !== 'REJECTED'], ['won', 'Won', (t) => t.result === 'WIN'], ['lost', 'Lost', (t) => t.result === 'LOSS'], ['even', 'Break-even', (t) => t.result === 'BREAK EVEN'], ['refused', 'Refused', (t) => t.result === 'REJECTED']] },
  { name: 'Side', options: [['ce', 'Calls', (t) => t.side === 'CE'], ['pe', 'Puts', (t) => t.side === 'PE']] },
  { name: 'Plan', options: [['3', '1:3', (t) => t.plan === 3], ['6', '1:6', (t) => t.plan === 6], ['10', '1:10', (t) => t.plan === 10]] },
  { name: 'Day', options: [['expiry', 'Expiry day', (t) => t.expiry_day], ['normal', 'Other days', (t) => !t.expiry_day]] },
  { name: 'Market', options: [['quiet', 'Quiet', (t) => t.pace === 'quiet'], ['moving', 'Normal movement', (t) => t.pace === 'normal']] },
  { name: 'Session', options: [['1', '9:15 to 10:30', (t) => t.session === 1], ['2', '11:30 to 1:00', (t) => t.session === 2], ['3', '1:30 to 3:00', (t) => t.session === 3]] },
];

/** Every setup the rules found in the stored days, traded or refused. One click opens it on both charts. */
export const TradeHistory: React.FC = () => {
  const [days, setDays] = useState(180);
  const [chosen, setChosen] = useState<Record<string, string>>({ Result: 'traded' });
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const ask = useCallback(() => pieApi.getHistory(days), [days]);
  const { value: h, error } = usePolling(ask, true, ready ? 300_000 : 3_000);
  useEffect(() => setReady(h?.state === 'READY'), [h?.state]);
  const all = h?.trades ?? [];
  const shown = all.filter((t) => FILTERS.every((f) => f.options.find(([id]) => id === chosen[f.name])?.[2](t) ?? true));
  const pages = Math.max(1, Math.ceil(shown.length / PAGE)), s = h?.sum;
  return (
    <Card id="history-title" title="Past trades on both charts" aside={
      <label className="flex items-center gap-2">Period
        <select value={days} onChange={(e) => { setDays(Number(e.target.value)); setPage(0); setOpen(null); setReady(false); }} className="min-h-[44px] rounded-lg border border-edge bg-field px-3">
          <option value={30}>1 month</option><option value={180}>6 months</option><option value={365}>1 year</option><option value={2200}>Everything stored</option>
        </select>
      </label>
    }>
      <p className="text-soft">What today’s rules would have done on past days. These are not your own orders; those are in the journal. The first figures are without your money limits; the line below shows what the limits would have left.</p>
      {error && !h && <p role="alert" className="text-down">{error}</p>}
      {h?.state === 'FAILED' && <p role="alert" className="text-down">The past days could not be read. Look at the Python window for the reason.</p>}
      {(!h || h.state === 'WORKING') && !error && <p>Reading the past days. Five years take about a minute.</p>}
      {s && (
        <>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-7">
            <Stat label="Traded" note={`${s.rejected} refused`}>{s.taken}</Stat><Stat label="Won">{s.wins}</Stat><Stat label="Lost">{s.losses}</Stat><Stat label="Break-even">{s.even}</Stat>
            <Stat label="Average result" note={s.range_r === null ? undefined : `after charges, give or take ${s.range_r.toFixed(2)} R`}>{s.average_r === null ? 'None' : `${s.average_r > 0 ? '+' : ''}${s.average_r.toFixed(2)} R`}</Stat>
            <Stat label="After charges" tone={tone(s.net)}>{inr(s.net)}</Stat><Stat label="Deepest fall">{s.fall_r.toFixed(1)} R</Stat>
          </dl>
          {s.average_r !== null && s.range_r !== null && Math.abs(s.average_r) <= s.range_r && <p className="text-warn">This range includes zero, so these trades prove neither a profit nor a loss.</p>}
          {s.average_r !== null && s.range_r !== null && s.average_r < -s.range_r && <p className="text-down">In this period the rules lost money, by more than chance explains.</p>}
          {h!.days_with_prices! < h!.days_with_setups! && <p className="text-warn">Option prices are stored for {h!.days_with_prices} of the {h!.days_with_setups} days with a setup. On the others no trade can be shown, and none is made up.</p>}
          {h!.limits && s.taken > 0 && (
            <ul className="grid gap-3 sm:grid-cols-3">
              {h!.limits.map((l) => <li key={l.approved} className="well p-3"><span className="text-xs text-soft">With ₹{(l.approved / 100000).toLocaleString('en-IN')} lakh and the Risk Engine’s limits</span><span className="block"><strong className={`num ${tone(l.net)}`}>{inr(l.net)}</strong>, {l.taken} trades, deepest fall ₹{l.fall.toLocaleString('en-IN')}</span></li>)}
            </ul>
          )}
          <div className="flex flex-wrap gap-3">
            {FILTERS.map((f) => (
              <label key={f.name} className="text-xs text-soft">{f.name}
                <select value={chosen[f.name] ?? ''} onChange={(e) => { setChosen({ ...chosen, [f.name]: e.target.value }); setPage(0); }} className="mt-1 block min-h-[44px] rounded-lg border border-edge bg-field px-3 text-sm text-ink">
                  <option value="">All</option>{f.options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
            ))}
          </div>
          {shown.length === 0 ? <p>Nothing matches these filters.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left">
                <thead className="text-xs text-soft"><tr>{['Found', 'Trade', 'Plan', 'Result', 'R', 'After charges', 'Best / worst', 'To 1:3', ''].map((x, i) => <th key={i} className="py-2 pr-4 font-medium">{x}</th>)}</tr></thead>
                <tbody>
                  {shown.slice(page * PAGE, (page + 1) * PAGE).map((t) => (
                    <tr key={t.at} className={`border-t border-line ${open === t.at ? 'bg-raised' : ''}`}>
                      <td className="num whitespace-nowrap py-2 pr-4">{date(t.at)}, {time(t.at)}</td>
                      <td className="pr-4">{t.option ?? (t.side === 'CE' ? 'Call setup' : 'Put setup')}{t.reason && <span className="block max-w-72 text-xs text-soft">{t.reason}</span>}</td>
                      <td className="pr-4">{t.plan ? `1:${t.plan}` : '–'}{t.expiry_day && <span className="block text-xs text-soft">expiry day</span>}</td>
                      <td className="pr-4"><Chip tone={RESULT[t.result][1]}>{RESULT[t.result][0]}</Chip></td>
                      <td className={`num pr-4 ${tone(t.r ?? 0)}`}>{t.r === undefined ? '–' : `${t.r > 0 ? '+' : ''}${t.r.toFixed(2)}`}</td>
                      <td className={`num pr-4 ${tone(t.net ?? 0)}`}>{t.net === undefined ? '–' : inr(t.net)}</td>
                      <td className="num pr-4">{t.mfe === undefined ? '–' : `${t.mfe.toFixed(1)} / ${t.mae!.toFixed(1)} R`}</td>
                      <td className="num pr-4">{t.minutes_to?.['3'] === undefined ? '–' : `${t.minutes_to['3']} min`}</td>
                      <td><button type="button" onClick={() => setOpen(open === t.at ? null : t.at)} aria-expanded={open === t.at} className="min-h-[44px] rounded-lg border border-edge px-3 font-semibold cursor-pointer hover:bg-raised">{open === t.at ? 'Close' : 'Open'}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 && (
            <div className="flex items-center gap-3">
              <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)} className="min-h-[44px] rounded-lg border border-edge px-4 font-semibold disabled:opacity-40 cursor-pointer">Newer</button>
              <span className="num">{page + 1} of {pages}</span>
              <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)} className="min-h-[44px] rounded-lg border border-edge px-4 font-semibold disabled:opacity-40 cursor-pointer">Older</button>
            </div>
          )}
          {open && <OnBothCharts key={open} at={open} />}
        </>
      )}
    </Card>
  );
};

/** One-minute candles into longer ones; only minutes that had closed by `until` are used. */
export function upTo(minutes: Bar[], until: string, size: number): Bar[] {
  const out: Bar[] = [];
  let slot = -1;
  for (const [at, o, h, l, c] of minutes) {
    if (at >= until) break;
    const n = Math.floor((Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16)) - 555) / size), last = out.at(-1);
    if (last && n === slot) { last[2] = Math.max(last[2], h); last[3] = Math.min(last[3], l); last[4] = c; }
    else { out.push([at, o, h, l, c]); slot = n; }
  }
  return out;
}
const later = (iso: string, minutes: number): string => {
  const m = Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16)) + minutes;
  return `${iso.slice(0, 11)}${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
};
const EVENT: Record<string, string> = { 'Break of structure': 'BOS', 'Change of character': 'CHoCH', 'Market structure shift': 'MSS', 'Liquidity sweep': 'Sweep', BOS: 'BOS', CHOCH: 'CHoCH', SWEEP: 'Sweep' };

export const OnBothCharts: React.FC<{ at: string }> = ({ at }) => {
  const [r, setR] = useState<Replay | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let here = true;
    pieApi.getReplay(at).then((v) => here && setR(v), (e) => here && setError(e instanceof Error ? e.message : 'This trade could not be opened.'));
    return () => { here = false; };
  }, [at]);
  if (error) return <p role="alert" className="text-down">{error}</p>;
  if (!r) return <p>Loading both charts…</p>;
  return <Player r={r} />;
};

const Player: React.FC<{ r: Replay }> = ({ r }) => {
  const found = r.card.at.slice(0, 19), first = `${r.day}T09:20:00`, last = `${r.day}T15:30:00`;
  const [until, setUntil] = useState(found);
  const [size, setSize] = useState(5);
  const [playing, setPlaying] = useState(false);
  const [point, setPoint] = useState<string | null>(null);
  const [script, setScript] = useState(false);
  const go = useCallback((minutes: number) => setUntil((t) => { const n = later(t, minutes); return n < first ? first : n > last ? last : n; }), [first, last]);
  useEffect(() => {
    if (!playing) return;
    if (until >= last) { setPlaying(false); return; }
    const timer = setTimeout(() => go(size), 500);
    return () => clearTimeout(timer);
  }, [playing, until, size, go, last]);

  // A step is known once its minute has closed; the purchase is at the opening price of its minute.
  const steps = r.steps.filter((s, i) => (i === 0 ? s.at.slice(0, 19) <= until : later(s.at, 1) <= until));
  const decided = until >= found, bought = steps.length > 0, over = bought && r.steps.length === steps.length;
  const safe = steps.some((s) => s.what.includes('at the buying price'));
  const entry = r.steps[0]?.price, risk = entry !== undefined && r.card.stop !== undefined ? entry - r.card.stop : 0;
  const lines = (from: number, stop: number, targets: [string, number][]): Line[] => (!decided || over ? [] : [
    { name: 'Entry', price: from, tone: 'accent' }, ...(safe ? [] : [{ name: 'Stop', price: stop, tone: 'down' as const }]), ...targets.map(([n, p]) => ({ name: `1:${n}`, price: p, tone: 'up' as const }))]);
  const targets = Object.entries(r.plan.targets);
  const marks = (chart: 'index' | 'option'): Mark[] => steps.filter((s) => s.what.startsWith('Buy') || s.what.includes('ell')).map((s) => ({
    at: s.at.slice(0, 19), price: s[chart === 'index' ? 'index' : 'price'], text: s.what.startsWith('Buy') ? 'BUY' : 'SELL', tone: s.what.startsWith('Buy') ? 'accent' : 'warn',
    below: s.what.startsWith('Buy') === (chart === 'option' || r.card.side === 'CE') }));
  const events = (script ? r.pat.marks : r.events).filter((e) => e.known.slice(0, 19) <= until);
  const eventMarks: Mark[] = events.map((e) => ({ at: e.at.slice(0, 19), price: e.level, text: EVENT[e.kind] ?? e.kind, tone: e.side === 'CE' ? 'up' : 'down', below: e.side === 'CE' }));
  const blocks = script ? r.pat.blocks : r.zones;
  const band = decided ? blocks.find((b) => b.side === r.card.side) ?? null : null;
  const levels: Line[] = r.levels.filter((l) => l.name.startsWith('Previous day')).map((l) => ({ name: l.name.replace('Previous day', 'Day before,'), price: l.price, tone: 'warn' }));
  const index = upTo(r.index, until, size).slice(-70), option = upTo(r.option ?? [], until, size).slice(-70);
  const now = upTo(r.option ?? [], until, 1).at(-1)?.[4];
  const breaks = r.breaks.filter((b) => b.slice(0, 19) <= until && bought && (!over || b <= r.steps.at(-1)!.at));
  const BUTTON = 'min-h-[44px] rounded-lg border border-edge px-4 font-semibold cursor-pointer hover:bg-raised disabled:opacity-40';
  return (
    <div className="space-y-4 border-t border-line pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-bold">{r.card.option ? `NIFTY ${r.card.option}` : `NIFTY ${r.card.side === 'CE' ? 'call' : 'put'} setup`}, {date(r.day)} at {time(found)}</h3>
        <span className="num text-lg font-bold" aria-live="polite">{time(until)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BUTTON} disabled={until <= first} onClick={() => go(-size)}>Back</button>
        <button type="button" className={`${BUTTON} bg-brand text-white hover:bg-brand-strong`} disabled={until >= last} onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</button>
        <button type="button" className={BUTTON} disabled={until >= last} onClick={() => go(size)}>Next candle</button>
        <button type="button" className={BUTTON} onClick={() => { setPlaying(false); setUntil(found); }}>Decision</button>
        <button type="button" className={BUTTON} onClick={() => { setPlaying(false); setUntil(last); }}>Day’s end</button>
        <label className="flex items-center gap-2">Candles
          <select value={size} onChange={(e) => setSize(Number(e.target.value))} className="min-h-[44px] rounded-lg border border-edge bg-field px-3">{[1, 3, 5, 15].map((n) => <option key={n} value={n}>{n} min</option>)}</select>
        </label>
        <label className="flex min-h-[44px] items-center gap-2"><input type="checkbox" checked={script} onChange={(e) => setScript(e.target.checked)} className="size-5" />Marks of your PAT script</label>
      </div>
      <input type="range" aria-label="Time of the day" min={0} max={370} value={Number(until.slice(11, 13)) * 60 + Number(until.slice(14, 16)) - 560} onChange={(e) => { setPlaying(false); setUntil(later(first, Number(e.target.value))); }} className="w-full accent-[var(--pie-accent)]" />
      <div className="grid gap-4 xl:grid-cols-2">
        <figure className="well space-y-2 p-3"><figcaption className="font-semibold">NIFTY 50, {size} min</figcaption>
          <Candles title="NIFTY 50" bars={index} lines={[...lines(r.plan.entry, r.plan.stop, targets), ...levels]} marks={[...eventMarks, ...marks('index')]} band={band} pointed={point} onPoint={setPoint} /></figure>
        <figure className="well space-y-2 p-3"><figcaption className="font-semibold">{r.card.option ? `NIFTY ${r.card.option}, ${size} min` : 'Option'}</figcaption>
          {r.option ? <Candles title={r.card.option ?? 'Option'} bars={option} lines={entry === undefined ? [] : lines(entry, r.card.stop!, targets.map(([n]) => [n, entry + Number(n) * risk]))} marks={marks('option')} pointed={point} onPoint={setPoint} />
            : <p className="flex min-h-40 items-center justify-center p-4 text-center text-soft">{r.missing}</p>}</figure>
      </div>
      <p className="text-xs text-soft">Both charts show only what had happened by {time(until)}. {r.plan.note}{band && ` Shaded: ${script ? 'order block of your PAT script' : 'the nearest zone'}, ${num(band.bottom)} to ${num(band.top)}, as it stood at the decision.`}</p>
      <div className="grid gap-5 lg:grid-cols-2">
        <div>
          <h4 className="mb-1 font-semibold">The trade until now</h4>
          {!decided ? <p>No decision yet.</p> : !r.steps.length ? <p>Not traded: {r.card.reason}</p> : (
            <ol className="divide-y divide-line">{steps.map((s, i) => <li key={i} className="flex flex-wrap justify-between gap-2 py-2"><span><span className="num text-soft">{time(s.at)}</span> {s.what}</span><span className="num">₹{num(s.price)} <span className="text-soft">NIFTY {num(s.index)}</span></span></li>)}</ol>
          )}
          {bought && !over && now !== undefined && risk > 0 && <p className="mt-2">Open: the option is at ₹{num(now)}, {((now - entry!) / risk).toFixed(2).replace('-0.00', '0.00')} R from the entry. Stop {safe ? 'at the buying price' : `₹${num(r.card.stop!)}`}.</p>}
          {over && r.card.net !== undefined && <p className="mt-2 font-semibold">Result <span className={tone(r.card.net)}>{inr(r.card.net)}</span> after ₹{Math.round(r.card.charges!).toLocaleString('en-IN')} charges, {r.card.r!.toFixed(2)} R of a planned {r.card.plan} R. Best {r.card.mfe!.toFixed(1)} R, worst {r.card.mae!.toFixed(1)} R. Spread and slippage are not recorded in past prices.</p>}
          {breaks.length > 0 && <p className="mt-2 text-xs text-soft">3-minute trail broken at {breaks.map(time).join(', ')}. It ends a trade only after half is sold, in 1:6 and 1:10.</p>}
        </div>
        <div>
          <h4 className="mb-1 font-semibold">{script ? 'Marks of your PAT script, 5 min' : 'What the chart did, 5 min'}</h4>
          {events.length === 0 ? <p>Nothing yet.</p> : <ul className="divide-y divide-line">{events.slice(-7).reverse().map((e, i) => <li key={i} className="flex justify-between gap-2 py-2"><span><span className="num text-soft">{time(e.known)}</span> {script ? EVENT[e.kind] : e.kind}</span><span className={e.side === 'CE' ? 'text-up' : 'text-down'}>{e.side === 'CE' ? '▲' : '▼'} <span className="num">{num(e.level)}</span></span></li>)}</ul>}
        </div>
      </div>
      {decided && (
        <div className="space-y-3">
          <h4 className="font-semibold">Why, with what was known at {time(found)}</h4>
          <p>{r.decision.confidence.charts} of {r.decision.confidence.of} charts pointed {r.card.side === 'CE' ? 'up' : 'down'} ({Object.entries(r.decision.charts).map(([m, w]) => `${m} min ${w === 'CE' ? 'up' : w === 'PE' ? 'down' : 'not clear'}`).join(', ')}). Evidence score {r.decision.score} of 100, with {r.decision.coverage}% of the evidence known.{r.decision.writers !== null && ` Option writers moved ${Math.abs(r.decision.writers)}% towards ${r.decision.writers > 0 ? 'calls' : 'puts'}.`}</p>
          <PlanChoice s={r.decision.selector} />
          <Evidence items={r.decision.items} />
        </div>
      )}
    </div>
  );
};
