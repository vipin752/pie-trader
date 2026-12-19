import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Area, AreaChart, Bar, BarChart, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { pieApi, type BrokerResults, type Figures, type HistoryTaken, type PublicResults, type ResultGroup, type ResultPeriod, type ResultSection, type ResultStudy } from '../services/pieApiClient';
import { Dialog } from './Dialog';
import { PaperTest } from './PaperTest';
import { Card, Chip, Page, Stat, Tabs, type Tone } from './Look';

const whole = (n: number) => `₹${Math.round(Math.abs(n)).toLocaleString('en-IN')}`;
const rupees = (n: number) => `${Math.round(n) < 0 ? '−' : Math.round(n) > 0 ? '+' : ''}${whole(n)}`;
const inR = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}${Math.abs(n).toFixed(2)} R`;
const tone = (n: number | null) => (n === null || n === 0 ? '' : n > 0 ? 'text-up' : 'text-down');
const day = (iso: string | null) => (iso ? new Date(`${iso}T00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
const clock = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : 'never');
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;
const PROVIDER: Record<string, string> = { angel: 'Angel One', mirae: 'Mirae Asset' };
const BUTTON = 'min-h-[44px] rounded-lg border border-edge px-4 font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-default';
const MAIN = 'min-h-[44px] rounded-lg bg-brand px-4 font-semibold text-white cursor-pointer disabled:opacity-50 disabled:cursor-default';
const FIELD = 'mt-1 block min-h-[44px] rounded-lg border border-edge bg-field px-3 text-sm text-ink';
const AXIS = { tick: { fontSize: 11, fill: 'var(--pie-soft)' }, stroke: 'var(--pie-line)' } as const;
const HINT = { background: 'var(--pie-panel)', border: '1px solid var(--pie-line)', borderRadius: 8 };

/** The same figures everywhere; only the unit differs. */
const Numbers: React.FC<{ f: Figures; show: (n: number) => string; children?: React.ReactNode }> = ({ f, show, children }) => (
  <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
    <Stat label="Net, after charges" tone={tone(f.net)}>{show(f.net)}</Stat>
    <Stat label="Gross, before charges" tone={tone(f.gross)}>{show(f.gross)}</Stat>
    <Stat label="Charges">{show(f.costs).replace('+', '')}</Stat>
    <Stat label="Trades" note={`${f.won} won, ${f.lost} lost${f.even ? `, ${f.even} even` : ''}`}>{f.trades.toLocaleString('en-IN')}</Stat>
    <Stat label="Win rate">{f.winRate === null ? '–' : `${f.winRate.toFixed(0)}%`}</Stat>
    <Stat label="Average trade, net" tone={tone(f.average)} note={f.low === null || f.high === null ? undefined : `likely ${show(f.low)} to ${show(f.high)}`}>{f.average === null ? '–' : show(f.average)}</Stat>
    <Stat label="Profit factor" note="won for each 1 lost, net">{f.profitFactor === null ? 'No loss yet' : f.profitFactor.toFixed(2)}</Stat>
    <Stat label="Largest fall" note="from the best total, net">{show(f.largestFall).replace('+', '')}</Stat>
    {children}
  </dl>
);

const PeriodBars: React.FC<{ rows: ResultPeriod[]; show: (n: number) => string; label: (from: string) => string }> = ({ rows, show, label }) => (
  <div className="h-56" role="img" aria-label={rows.map((r) => `${label(r.from)}: ${show(r.net)}, ${count(r.trades, 'trade')}`).slice(-12).join('; ')}>
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={rows.map((r) => ({ ...r, name: label(r.from) }))} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <XAxis dataKey="name" minTickGap={24} {...AXIS} />
        <YAxis width={64} domain={[(low: number) => Math.min(0, low), (high: number) => Math.max(0, high)]} tickFormatter={(v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 1 })} {...AXIS} />
        <ReferenceLine y={0} stroke="var(--pie-edge)" />
        <Tooltip cursor={{ fill: 'var(--pie-line)', opacity: 0.4 }} contentStyle={HINT} formatter={(v, _n, p) => [`${show(Number(v))}, ${count((p.payload as ResultPeriod).trades, 'trade')}`, 'Net']} />
        <Bar dataKey="net" isAnimationActive={false} maxBarSize={36}>{rows.map((r) => <Cell key={r.from} fill={r.net < 0 ? 'var(--pie-down)' : 'var(--pie-up)'} />)}</Bar>
      </BarChart>
    </ResponsiveContainer>
  </div>
);

const monthName = (from: string) => new Date(`${from}T00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });

// ---------- Private: a person's own broker account ----------

const SPANS = { daily: 'Day', weekly: 'Week', monthly: 'Month', yearly: 'Financial year' } as const;
const spanName: Record<keyof typeof SPANS, (from: string) => string> = {
  daily: (d) => day(d).replace(/ \d{4}$/, ''), weekly: (d) => `from ${day(d).replace(/ \d{4}$/, '')}`, monthly: monthName, yearly: (d) => `${d.slice(0, 4)}–${String(Number(d.slice(2, 4)) + 1).padStart(2, '0')}`,
};
const LIVE: Record<BrokerResults['liveOrders'][number]['state'], string> = { MATCHED: 'Agrees with the broker', DIFFERENT: 'Differs from the broker', NOT_AT_BROKER: 'Not at the broker', DAY_NOT_READ: 'That day was not read' };

function taken(t: HistoryTaken): string {
  const said = [t.added ? `${count(t.added, 'new execution')} added` : 'Nothing new', t.known ? `${t.known} already here` : '', t.changed ? `${t.changed} corrected by the statement` : '', t.skipped ? `${t.skipped} not readable` : ''];
  return `${said.filter(Boolean).join(', ')}.${t.from && t.to ? ` The statement covers ${day(t.from)} to ${day(t.to)}.` : ''}`;
}

const Mine: React.FC<{ owner: boolean; mayRead: boolean }> = ({ owner, mayRead }) => {
  const [asked, setAsked] = useState<Record<string, string>>({});
  const [v, setV] = useState<BrokerResults | null>(null);
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState('');
  const [span, setSpan] = useState<keyof typeof SPANS>('monthly');
  const [deleting, setDeleting] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const turn = useRef(0);

  const load = useCallback(async () => {
    const mine = (turn.current += 1);
    try {
      const next = await pieApi.getMyResults(asked);
      if (mine !== turn.current) return; // an older question answered late
      setV(next);
      setError('');
    } catch (err) {
      if (mine === turn.current) setError(err instanceof Error ? err.message : 'Your results could not be loaded.');
    }
  }, [asked]);
  useEffect(() => void load(), [load]);

  const act = async (name: string, work: () => Promise<string>) => {
    setBusy(name);
    setSaid('');
    setError('');
    try {
      const done = await work();
      await load();
      setSaid(done);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
    } finally {
      setBusy('');
    }
  };
  const ask = (key: string, value: string) => setAsked(({ page: _page, ...was }) => (value ? { ...was, [key]: value } : Object.fromEntries(Object.entries(was).filter(([k]) => k !== key))));

  const account = v?.accounts.find((a) => a.id === v.account);
  const c = account?.coverage;
  const n = v?.notCounted;
  const left: string[] = !v || !n ? [] : [
    n.expired ? `${count(n.expired, 'option was', 'options were')} bought and never sold before expiry, for ${whole(n.expiredPaid)}. The records do not say what they paid out. If they ended worthless, your result is ${whole(n.expiredPaid)} lower.` : '',
    n.stillOpen ? `${count(n.stillOpen, 'purchase is', 'purchases are')} not sold yet.` : '',
    n.soldWithoutPurchase ? `${count(n.soldWithoutPurchase, 'sale has', 'sales have')} no purchase in the records. A statement of an earlier time may have it.` : '',
    n.notSure ? `${count(n.notSure, 'trade', 'trades')} began with a sale on an earlier day (${rupees(n.notSureGross)} before charges). Either you sold the option first, or an earlier purchase is missing.` : '',
    n.withoutCharges ? `${count(n.withoutCharges, 'trade')} in shares or other products without known charges (${rupees(n.withoutChargesGross)} before charges).` : '',
  ].filter(Boolean);

  return (
    <>
      <p className="text-sm text-soft">Only you can see this. It comes from your own broker, and PIE Trader places no orders from it.</p>
      {error && <p role="alert" className="text-sm text-down">{error}</p>}
      {said && <p role="status" className="text-sm font-semibold text-up">{said}</p>}
      {!v && !error && <p className="text-sm">Loading…</p>}
      {v && (
        <Card id="records-title" title="Your broker records">
          {account && c ? (
            <>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat label="Account">{v.accounts.length > 1 ? (
                  <select aria-label="Account" value={account.id} onChange={(e) => setAsked({ account: e.target.value })} className="min-h-[44px] w-full max-w-full rounded-lg border border-edge bg-field px-2 text-sm">
                    {v.accounts.map((a) => <option key={a.id} value={a.id}>{PROVIDER[a.provider] ?? a.provider} {a.mask}</option>)}
                  </select>
                ) : <>{PROVIDER[account.provider] ?? account.provider} {account.mask}</>}</Stat>
                <Stat label="Covered">{c.from ? `${day(c.from)} to ${day(c.to)}` : 'No full day yet'}</Stat>
                <Stat label="Last read from the broker">{clock(c.lastRead)}</Stat>
                <Stat label="Last statement">{clock(c.lastStatement)}</Stat>
              </dl>
              {c.missingWeekdays > 0 && (
                <p className="text-warn">
                  {count(c.missingWeekdays, 'market day')} without a full record: {c.missing.slice(0, 4).map((g) => (g.from === g.to ? day(g.from) : `${day(g.from)} to ${day(g.to)}`)).join(', ')}{c.missing.length > 4 && ` and ${c.missing.length - 4} more`}.
                </p>
              )}
              {c.unreadableRows > 0 && <p className="text-warn">{count(c.unreadableRows, 'row')} of the last reading could not be read, so that day does not count as covered.</p>}
            </>
          ) : <p>No broker trades are here yet. Read today’s trades, or add a statement for the time before.</p>}
          {mayRead ? (
            <>
              <div className="flex flex-wrap gap-3">
                <button type="button" disabled={Boolean(busy)} onClick={() => act('read', async () => taken(await pieApi.readMyTrades()))} className={MAIN}>{busy === 'read' ? 'Reading…' : 'Read today’s trades'}</button>
                <button type="button" disabled={Boolean(busy)} onClick={() => file.current?.click()} className={BUTTON}>{busy === 'file' ? 'Adding…' : 'Add a statement'}</button>
                <input ref={file} type="file" accept=".xlsx" aria-label="Broker statement" className="hidden" onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  e.target.value = '';
                  if (chosen && chosen.size > 5_000_000) setError('This file is larger than 5 MB. Choose a shorter period at your broker.');
                  else if (chosen) void act('file', async () => taken(await pieApi.addStatement(chosen)));
                }} />
                {account && <button type="button" disabled={Boolean(busy)} onClick={() => setDeleting(true)} className={`${BUTTON} text-down`}>Delete this history</button>}
              </div>
              <p className="text-xs text-soft">Angel One gives its trades only on the same day. PIE Trader reads them after 3:45 pm while your connection is open. For earlier days, download the Excel file “Trades and charges” at Angel One, or “Trade history” at Mirae Asset, and add it here. The file itself is not kept.</p>
            </>
          ) : <p className="text-soft">Broker accounts are open to chosen testers only for now. Ask the owner to allow you.</p>}
        </Card>
      )}

      {v && account && (
        <div className="flex flex-wrap gap-3 text-xs text-soft">
          <label>Index or share<select value={asked.underlying ?? ''} onChange={(e) => ask('underlying', e.target.value)} className={FIELD}><option value="">All</option>{v.underlyings.map((u) => <option key={u}>{u}</option>)}</select></label>
          <label>Placed by<select value={asked.by ?? ''} onChange={(e) => ask('by', e.target.value)} className={FIELD}><option value="">All</option><option value="PIE_TRADER">PIE Trader</option><option value="EXTERNAL">Elsewhere</option></select></label>
          <label>Closed from<input type="date" value={asked.from ?? ''} onChange={(e) => ask('from', e.target.value)} className={FIELD} /></label>
          <label>Closed until<input type="date" value={asked.to ?? ''} onChange={(e) => ask('to', e.target.value)} className={FIELD} /></label>
        </div>
      )}

      {v && account && v.parts.length === 0 && <p className="card p-4 text-sm">No closed trade with known charges in this selection.</p>}
      {v?.parts.map((p) => (
        <Card key={p.by} id={`part-${p.by}`} title={p.by === 'PIE_TRADER' ? 'Placed by PIE Trader' : 'Placed elsewhere (external)'} aside={p.figures.trades < 30 ? <Chip tone="warn">{count(p.figures.trades, 'trade')}: proves nothing yet</Chip> : undefined}>
          <p className="text-xs text-soft">
            {day(p.figures.from)} to {day(p.figures.to)}, live at your broker.{' '}
            {p.by === 'PIE_TRADER' ? 'Matched by the broker’s order number.' : 'Not attributed to PIE Trader: no order number of PIE Trader matches. These are not its results.'}
          </p>
          <Numbers f={p.figures} show={rupees}>
            <Stat label="Average in R" note={p.averageR === null ? 'your broker does not know the first stop' : `${count(p.tradesWithR, 'trade')}, net`}>{p.averageR === null ? 'Not known' : inR(p.averageR)}</Stat>
          </Numbers>
        </Card>
      ))}

      {v && v.curve.length > 0 && (
        <Card id="course-title" title="Your account over time, after charges">
          <div className="h-56" role="img" aria-label={`Total after ${v.curve.length} trades: ${rupees(v.curve[v.curve.length - 1])}`}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={v.curve.map((total, i) => ({ n: i + 1, total, on: v.curveDays[i] }))} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <XAxis dataKey="on" minTickGap={50} tickFormatter={spanName.daily} {...AXIS} />
                <YAxis width={64} tickFormatter={(x: number) => x.toLocaleString('en-IN')} {...AXIS} />
                <ReferenceLine y={0} stroke="var(--pie-edge)" />
                <Tooltip contentStyle={HINT} labelFormatter={(d) => day(String(d))} formatter={(x) => [rupees(Number(x)), 'Total after charges']} />
                <Area dataKey="total" stroke="var(--pie-accent)" fill="var(--pie-accent)" fillOpacity={0.14} strokeWidth={2} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <Tabs label="Period" active={span} onSelect={setSpan} tabs={(Object.keys(SPANS) as (keyof typeof SPANS)[]).map((id) => ({ id, name: SPANS[id] }))}>
            <PeriodBars rows={v[span]} show={rupees} label={spanName[span]} />
          </Tabs>
        </Card>
      )}

      {v && v.open.positions.length > 0 && (
        <Card id="open-title" title="Open at your broker" aside={<span className="text-xs text-soft">Read {clock(v.open.readAt)}; not live</span>}>
          <div className="overflow-x-auto"><table className="w-full min-w-[520px] text-left tabular-nums">
            <thead className="text-xs text-soft"><tr>{['Contract', 'Quantity', 'Average', 'Last price', 'Unrealised'].map((h) => <th key={h} className="py-2 pr-4 font-medium">{h}</th>)}</tr></thead>
            <tbody>{v.open.positions.map((p) => <tr key={`${p.contract}${p.product}`} className="border-t border-line"><td className="py-2.5 pr-4">{p.contract}</td><td className="pr-4">{p.qty}</td><td className="pr-4">{p.average.toFixed(2)}</td><td className="pr-4">{p.lastPrice?.toFixed(2) ?? '–'}</td><td className={tone(p.unrealised)}>{p.unrealised === null ? 'not known' : rupees(p.unrealised)}</td></tr>)}</tbody>
          </table></div>
        </Card>
      )}

      {left.length > 0 && <Card id="left-title" title="Not in the figures above"><ul className="list-disc space-y-1 pl-5">{left.map((x) => <li key={x}>{x}</li>)}</ul></Card>}

      {v && v.liveOrders.length > 0 && (
        <Card id="match-title" title="PIE Trader’s live orders against your broker">
          <ul className="divide-y divide-line">{v.liveOrders.map((o, i) => <li key={i} className="flex flex-wrap justify-between gap-3 py-2"><span>{day(o.day)}, {o.option}</span><span className={o.state === 'MATCHED' ? 'text-up' : 'text-warn'}>{LIVE[o.state]}{o.why && `. ${o.why}`}</span></li>)}</ul>
        </Card>
      )}

      {v && v.list.length > 0 && (
        <Card id="trades-title" title="Closed trades" aside={<span className="text-xs text-soft">{count(v.trades, 'trade')}, newest first</span>}>
          <div className="overflow-x-auto"><table className="w-full min-w-[820px] text-left tabular-nums">
            <thead className="text-xs text-soft"><tr>{['Closed', 'Contract', 'Quantity', 'Bought for', 'Sold for', 'Gross', 'Charges', 'Net', 'Placed by'].map((h) => <th key={h} className="py-2 pr-4 font-medium">{h}</th>)}</tr></thead>
            <tbody>{v.list.map((t, i) => (
              <tr key={`${t.closed}${t.contract}${i}`} className="border-t border-line">
                <td className="py-2.5 pr-4 whitespace-nowrap">{day(t.closed)}{t.opened !== t.closed && <span className="block text-xs text-soft">since {day(t.opened)}</span>}</td>
                <td className="pr-4">{t.contract}{t.sold && <span className="block text-xs text-soft">sold first</span>}</td><td className="pr-4">{t.qty}{t.fills > 2 && <span className="block text-xs text-soft">{t.fills} executions</span>}</td>
                <td className="pr-4">{whole(t.bought)}</td><td className="pr-4">{whole(t.soldFor)}</td><td className={`pr-4 ${tone(t.gross)}`}>{rupees(t.gross)}</td>
                <td className="pr-4">{t.charges === null ? 'not known' : `₹${t.charges.toFixed(0)}`}{t.chargesFrom === 'ESTIMATE' && <span className="block text-xs text-soft">estimate</span>}</td>
                <td className={`pr-4 font-semibold ${tone(t.net)}`}>{t.net === null ? '–' : rupees(t.net)}</td><td>{t.by === 'PIE_TRADER' ? `PIE Trader${t.r === null ? '' : `, ${inR(t.r)}`}` : 'Elsewhere'}</td>
              </tr>
            ))}</tbody>
          </table></div>
          {v.pages > 1 && (
            <div className="flex items-center gap-3">
              <button type="button" disabled={v.page <= 1} onClick={() => setAsked({ ...asked, page: String(v.page - 1) })} className={BUTTON}>Newer</button><span>Page {v.page} of {v.pages}</span>
              <button type="button" disabled={v.page >= v.pages} onClick={() => setAsked({ ...asked, page: String(v.page + 1) })} className={BUTTON}>Older</button>
            </div>
          )}
          <p className="text-xs text-soft">
            Days are Indian market days. {v.partlyFilledOrders > 0 && `${count(v.partlyFilledOrders, 'order was', 'orders were')} filled only in part; only what was filled counts. `}
            {v.charges ? `For ${count(v.charges.trades, 'option trade')} the broker’s own charges are known: ${whole(v.charges.broker)}. Our estimate for the same trades is ${whole(v.charges.estimate)}.` : 'Charges are estimates until a statement with the broker’s own charges is added.'}
          </p>
        </Card>
      )}

      {v && !owner && (
        <Card id="consent-title" title="Help a study, if you like">
          <label className="flex items-start gap-3">
            <input type="checkbox" checked={v.consent} disabled={Boolean(busy)} onChange={(e) => { const given = e.target.checked; void act('consent', async () => { await pieApi.setStudyConsent(given); return given ? 'Thank you. You can take this back at any time.' : 'Taken back. Your results are in no study.'; }); }} className="mt-0.5 h-5 w-5 accent-[var(--pie-accent)]" />
            <span>PIE Trader may count my results in a study of many people, without my name, account or single trades.</span>
          </label>
          <p className="text-xs text-soft">Off unless you turn it on. Nothing is worked out below ten people. Only the owner sees the study, and it is not on the public page.</p>
        </Card>
      )}

      {deleting && account && (
        <Dialog title="Delete this history?" onClose={() => setDeleting(false)}>
          <p className="text-sm">All trades of {PROVIDER[account.provider] ?? account.provider} {account.mask} are deleted from PIE Trader. Nothing changes at your broker. You can add a statement again later.</p>
          <div className="mt-4 flex gap-3">
            <button type="button" onClick={() => { setDeleting(false); void act('delete', async () => { await pieApi.deleteMyHistory(account.id); setAsked({}); return 'Deleted.'; }); }} className={`${BUTTON} text-down`}>Delete</button>
            <button type="button" onClick={() => setDeleting(false)} className={BUTTON}>Keep it</button>
          </div>
        </Dialog>
      )}
    </>
  );
};

// ---------- PIE Trader's own results ----------

const LEVEL: Record<ResultSection['level'], { title: string; tone: Tone; means: string }> = {
  BACKTESTED: { title: 'Backtested', tone: 'warn', means: 'Today’s rules on past prices. Nobody traded it.' },
  PAPER_VERIFIED: { title: 'Paper verified', tone: 'accent', means: 'Recorded at the time, at live prices, with no real money.' },
  BROKER_RECONCILED: { title: 'Broker reconciled', tone: 'up', means: 'Real orders of PIE Trader that agree with the broker’s own record.' },
};

const Groups: React.FC<{ title: string; rows: ResultGroup[] }> = ({ title, rows }) => (rows.length === 0 || (rows.length === 1 && rows[0].name === 'Not recorded') ? null : (
  <div className="min-w-0 overflow-x-auto"><table className="w-full text-left tabular-nums">
    <thead className="text-xs text-soft"><tr>{[title, 'Trades', 'Average net', 'Profit factor', 'Win rate'].map((h) => <th key={h} className="py-2 pr-3 font-medium">{h}</th>)}</tr></thead>
    <tbody>{rows.map((g) => <tr key={g.name} className="border-t border-line"><td className="py-2 pr-3">{g.name}</td><td className="pr-3">{g.trades}</td><td className={`pr-3 ${tone(g.averageNetR)}`}>{g.averageNetR === null ? '–' : inR(g.averageNetR)}</td><td className="pr-3">{g.profitFactor?.toFixed(2) ?? '–'}</td><td>{g.winRate === null ? '–' : `${g.winRate.toFixed(0)}%`}</td></tr>)}</tbody>
  </table></div>
));

const Section: React.FC<{ s: ResultSection }> = ({ s }) => {
  const l = LEVEL[s.level], f = s.figures;
  const verdict = !f || !s.enough ? null : f.low !== null && f.low > 0 ? null : f.high !== null && f.high < 0 ? 'The rules lost money here, by more than chance explains.' : 'No proven profit: the likely range of the average includes a loss.';
  return (
    <Card id={`level-${s.level}`} title={l.title} aside={<Chip tone={f && s.state === 'READY' ? l.tone : 'soft'}>{s.level.replace('_', ' ')}</Chip>}>
      <p>{l.means}</p>
      {f && s.state === 'READY' ? (
        <>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
            {([['Period', `${day(s.from)} to ${day(s.to)}`], ['Sample', count(f.trades, 'trade')], ['Orders', s.execution], ['Charges', 'Brokerage and taxes included in net'], ['Source', s.source], ['Independent audit', 'None']] as const).map(([k, x]) => <div key={k}><dt className="text-xs text-soft">{k}</dt><dd>{x}</dd></div>)}
          </dl>
          {!s.enough && <p className="text-warn">Only {count(f.trades, 'trade')}. Below 30 nothing is proven, good or bad.</p>}
          {verdict && <p className="font-semibold text-warn">{verdict}</p>}
          <Numbers f={f} show={inR} />
          <div><h3 className="mb-2 text-sm font-semibold">By month, net</h3><PeriodBars rows={s.monthly} show={inR} label={monthName} /></div>
          <div className="grid gap-5 lg:grid-cols-3"><Groups title="Instrument" rows={s.instruments} /><Groups title="Entry" rows={s.strategies} /><Groups title="Exit plan" rows={s.plans} /></div>
          {s.coverage && <p>Option prices are stored for {s.coverage.daysWithPrices.toLocaleString('en-IN')} of the {s.coverage.days.toLocaleString('en-IN')} days with a setup.</p>}
          {s.leftOut > 0 && <p>{count(s.leftOut, 'trade is', 'trades are')} not in the figures.</p>}
        </>
      ) : <p className="font-semibold">{s.state === 'NONE' ? 'No results yet.' : 'Not available right now.'}</p>}
      <ul className="list-disc space-y-1 pl-5 text-soft">{s.notes.map((n) => <li key={n}>{n}</li>)}</ul>
    </Card>
  );
};

const Results: React.FC<{ v: PublicResults }> = ({ v }) => (
  <>
    <p className="text-sm">
      All figures are in R, the amount risked in a trade. Past, paper and live results are never added together. Past results do not promise future ones, and most people who trade options lose money.
    </p>
    {v.sections?.map((s) => <Section key={s.level} s={s} />)}
    <Card id="audit-title" title="Independently audited" aside={<Chip tone="soft">NONE</Chip>}><p>No outside auditor has checked any result here. Nothing on this page has been verified by SEBI’s verification agency (PaRRVA) either.</p></Card>
    <p className="text-xs text-soft">Last update {clock(v.updatedAt)}. Educational demo. Not investment advice, and not an offer.</p>
  </>
);

/** For the owner: what the public page would show, and the switch. */
const PublicSwitch: React.FC = () => {
  const [v, setV] = useState<PublicResults | null>(null);
  const [study, setStudy] = useState<ResultStudy | null>(null);
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    pieApi.previewPublicResults().then(setV, (err) => setError(err instanceof Error ? err.message : 'The results could not be loaded.'));
    pieApi.getResultStudy().then(setStudy, () => undefined);
  }, []);
  const set = (open: boolean) => {
    setAsking(false);
    pieApi.openPublicResults(open).then((next) => { setV(next); setError(''); }, (err) => setError(err instanceof Error ? err.message : 'That did not work.'));
  };
  return (
    <>
      {error && <p role="alert" className="text-sm text-down">{error}</p>}
      {!v && !error && <p className="text-sm">Loading…</p>}
      {v && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warn/50 bg-warn/10 px-4 py-3 text-sm">
            <span>{v.open ? <>Open to everybody at <a className="font-semibold text-accent underline" href="/performance" target="_blank" rel="noreferrer">/performance</a>.</> : 'Only you see this. The public page is closed.'}</span>
            <button type="button" onClick={() => (v.open ? set(false) : setAsking(true))} className={v.open ? BUTTON : MAIN}>{v.open ? 'Close the public page' : 'Open the public page'}</button>
          </div>
          <Results v={v} />
        </>
      )}
      {study && <Card id="study-title" title="Study of people who agreed" aside={<Chip tone="soft">Only for you</Chip>}>
        <p>{study.ready ? `About ${study.people} people. In the middle: ${study.medianWinRate?.toFixed(0)}% of trades won, profit factor ${study.medianProfitFactor?.toFixed(1) ?? 'not known'}.` : `Nothing is shown until at least ${study.needed} people have agreed and have ${study.needed} closed trades each.`}</p>
      </Card>}
      {asking && (
        <Dialog title="Open the results to everybody?" onClose={() => setAsking(false)}>
          <div className="space-y-3 text-sm">
            <p><strong>Ask a SEBI lawyer first.</strong> Since 4 May 2026, SEBI lets advisers, analysts and algo providers show past performance only when its agency PaRRVA has verified it. No result here has been verified.</p>
            <p>If you open the page, anybody can read it without a login. You can close it at any time.</p>
          </div>
          <div className="mt-4 flex flex-wrap gap-3"><button type="button" onClick={() => setAsking(false)} className={MAIN}>Keep it closed</button><button type="button" onClick={() => set(true)} className={BUTTON}>I have checked, open it</button></div>
        </Dialog>
      )}
    </>
  );
};

/** For everybody, with or without a login. */
const OpenResults: React.FC = () => {
  const [v, setV] = useState<PublicResults | null>(null);
  const [error, setError] = useState('');
  useEffect(() => void pieApi.getPublicResults().then(setV, (err) => setError(err instanceof Error ? err.message : 'The results could not be loaded.')), []);
  if (error) return <p role="alert" className="text-sm text-down">{error}</p>;
  if (!v) return <p className="text-sm">Loading…</p>;
  return v.open ? <Results v={v} /> : <p className="card p-4 text-sm">PIE Trader’s own results are not published.</p>;
};

export const PerformancePage: React.FC<{ owner: boolean; mayRead: boolean }> = ({ owner, mayRead }) => {
  const [tab, setTab] = useState<'mine' | 'pie' | 'test'>('mine');
  return (
    <Page title="Performance">
      <Tabs label="Whose results" active={tab} onSelect={setTab} tabs={[{ id: 'mine', name: 'My broker account' }, { id: 'pie', name: 'PIE Trader’s results' }, ...(owner ? [{ id: 'test' as const, name: 'Paper test' }] : [])]}>
        {tab === 'mine' ? <Mine owner={owner} mayRead={mayRead} /> : tab === 'test' ? <PaperTest /> : owner ? <PublicSwitch /> : <OpenResults />}
      </Tabs>
    </Page>
  );
};

export const PublicResultsPage: React.FC<{ dark: boolean }> = ({ dark }) => {
  useEffect(() => void document.documentElement.classList.toggle('dark', dark), [dark]);
  return (
    <div className="min-h-screen bg-page text-ink">
      <header className="border-b border-line bg-rail"><div className="mx-auto flex max-w-[1100px] items-center justify-between gap-4 px-4 py-3 sm:px-6"><a href="/" className="flex min-h-[44px] items-center gap-3 font-bold"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-white">π</span>PIE Trader</a><a href="/" className="flex min-h-[44px] items-center font-semibold text-accent">Sign in</a></div></header>
      <main className="mx-auto max-w-[1100px] p-4 sm:p-6"><Page title="Results of PIE Trader"><OpenResults /></Page></main>
    </div>
  );
};

/** On the login page, only while the results are open. */
export const ResultsLink: React.FC = () => {
  const [open, setOpen] = useState(false);
  useEffect(() => void pieApi.getPublicResults().then((v) => setOpen(v.open), () => undefined), []);
  return open ? <a href="/performance" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-accent underline">See PIE Trader’s past results, with their limits</a> : null;
};
