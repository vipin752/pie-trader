import React, { useEffect, useState } from 'react';
import { pieApi, type AuditEvent, type PaperTestView } from '../services/pieApiClient';
import { Dialog } from './Dialog';
import { Card, Chip, Stat, type Tone } from './Look';

const rupees = (n: number) => `${Math.round(n) < 0 ? '−' : Math.round(n) > 0 ? '+' : ''}₹${Math.round(Math.abs(n)).toLocaleString('en-IN')}`;
const inR = (n: number | null) => (n === null ? '–' : `${n < 0 ? '−' : n > 0 ? '+' : ''}${Math.abs(n).toFixed(2)} R`);
const tone = (n: number) => (n === 0 ? '' : n > 0 ? 'text-up' : 'text-down');
const day = (iso: string) => new Date(`${iso}T00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
const at = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const money = (n: number | null) => (n === null ? 'Not known yet' : `₹${n.toFixed(2)}`);
const BUTTON = 'min-h-[44px] rounded-lg border border-edge px-4 font-semibold cursor-pointer';
const VERDICT: Record<PaperTestView['verdict'], [string, Tone]> = {
  NOT_STARTED: ['Not started', 'soft'], RUNNING: ['Running', 'accent'], EXTEND: ['Must go on', 'warn'], READY_FOR_REVIEW: ['Ready for review', 'up'],
};
const END: Record<string, string> = { STOP: 'stop', TARGET: 'target', TRAILED: 'chart turned', BREAKEVEN: 'buying price', DAY_END: 'end of day' };

const Table: React.FC<{ head: string[]; rows: React.ReactNode[][]; wide?: boolean }> = ({ head, rows, wide }) => (
  <div className="overflow-x-auto">
    <table className={`w-full ${wide ? 'min-w-[820px]' : 'min-w-[520px]'} text-left tabular-nums`}>
      <thead className="text-xs text-soft"><tr>{head.map((h) => <th key={h} className="py-2 pr-4 font-medium">{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-line align-top">{r.map((c, j) => <td key={j} className="py-2.5 pr-4">{c}</td>)}</tr>)}</tbody>
    </table>
  </div>
);

/** The same report as a text file, to send or to keep. */
function report(v: PaperTestView): string {
  const s = v.signals, f = v.result, table = (head: string[], rows: (string | number)[][]) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
  return [
    '# PIE Trader paper test', `Made ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}. Paper trades only; no real order.`,
    `**${VERDICT[v.verdict][0]}.** ${v.says}`,
    '## Sessions', table(['Day', 'Minutes with live prices', 'Feed gaps', 'Longest gap (s)', 'Counts', 'Setups', 'Plans', 'Trades'], v.sessions.map((d) => [d.day, `${d.liveMinutes} of 375`, d.gaps, d.longestGap, d.counts ? 'yes' : 'no', d.setups, d.plans, d.trades])),
    '## Signals', s?.ready ? `Found ${s.found}. Waited because of a rule: ${s.refusedByRules}. Plans sent: ${s.sent}. Bought: ${s.bought}. Refused afterwards: ${s.refusedAfterwards}. Missed: ${s.missed}. Not confirmed by the final candles: ${s.notConfirmed}.` : 'Not known now.',
    ...(s ? [table(['Reason', 'Times'], Object.entries(s.reasons))] : []),
    '## Result', f ? `Trades ${f.trades}: ${f.won} won, ${f.lost} lost, ${f.even} even. Net ${rupees(f.net)}, charges ${rupees(f.costs).replace('+', '')}, largest fall ${rupees(f.largestFall).replace('+', '')}, average ${inR(v.averageR)}.` : 'No closed trade.',
    table(['Plan', 'Trades', 'Won', 'Lost', 'Net', 'Average'], v.plans.map((p) => [`1:${p.play}`, p.rupees.trades, p.rupees.won, p.rupees.lost, rupees(p.rupees.net), inR(p.averageR)])),
    '## Trades', table(['Day', 'Option', 'Plan', 'Lots', 'Net', 'R', 'Calculated R', 'End'], v.trades.map((t) => [t.day, t.option, t.byHand ? 'by hand' : `1:${t.play}`, t.lots, rupees(t.net), inR(t.r), inR(t.expectedR), t.reason ?? ''])),
    '## Spread and slippage', v.costs ? `Average spread ${v.costs.averageSpreadPercent ?? '–'}%. Paid above the last price: ${money(v.costs.averageEntrySlip)}. Sold below the level: ${money(v.costs.averageExitSlip)}, worst ${money(v.costs.worstExitSlip)}.` : '–',
    '## Checks', table(['Check', 'Result', 'Detail'], v.checks.map((c) => [c.name, c.ok === null ? 'nothing to check yet' : c.ok ? 'passed' : 'FAILED', c.detail])),
    '## Warnings and failures', table(['Time', 'What'], v.problems.map((e) => [at(e.at), e.message])),
  ].join('\n\n');
}

export const PaperTest: React.FC = () => {
  const [v, setV] = useState<PaperTestView | null>(null);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(false);
  const failed = (err: unknown) => setError(err instanceof Error ? err.message : 'The paper test could not be loaded.');
  useEffect(() => {
    pieApi.getPaperTest().then(setV, failed);
    pieApi.getEvents().then(setEvents, failed);
  }, []);
  const again = () => {
    setAsking(false);
    pieApi.startPaperTest().then((next) => { setV(next); setError(''); }, failed);
  };
  const save = (view: PaperTestView) => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([report(view)], { type: 'text/markdown' }));
    link.download = `pie-trader-paper-test-${view.to}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  if (!v) return error ? <p role="alert" className="text-sm text-down">{error}</p> : <p className="text-sm">Loading…</p>;
  const s = v.signals, f = v.result, c = v.costs;
  return (
    <>
      {error && <p role="alert" className="text-sm text-down">{error}</p>}
      <Card id="test-title" title="Two weeks on paper" aside={<Chip tone={VERDICT[v.verdict][1]}>{VERDICT[v.verdict][0]}</Chip>}>
        <p>{v.says}</p>
        <p className="text-soft">A session counts when live prices came for at least 356 of its 375 minutes. Real orders stay locked whatever the result is.</p>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Sessions">{v.sessionsCounted} of {v.sessionsNeeded}</Stat>
          <Stat label="Counted from">{v.from ? day(v.from) : 'The first live day'}</Stat>
          <Stat label="Net, after charges" tone={f ? tone(f.net) : ''}>{f ? rupees(f.net) : 'No trade yet'}</Stat>
          <Stat label="Checks failed" tone={v.checks.some((x) => x.ok === false) ? 'text-down' : ''}>{v.checks.filter((x) => x.ok === false).length} of {v.checks.filter((x) => x.ok !== null).length}</Stat>
        </dl>
        {v.from && <div className="flex flex-wrap gap-3"><button type="button" onClick={() => save(v)} className={BUTTON}>Save the report</button><button type="button" onClick={() => setAsking(true)} className={BUTTON}>Count again from today</button></div>}
      </Card>
      {v.checks.length > 0 && (
        <Card id="checks-title" title="What must never happen">
          <ul className="space-y-3">
            {v.checks.map((x) => <li key={x.name} className="flex items-start gap-3"><Chip tone={x.ok === null ? 'soft' : x.ok ? 'up' : 'down'}>{x.ok === null ? 'Not yet' : x.ok ? 'Passed' : 'Failed'}</Chip><span className="min-w-0 flex-1"><strong>{x.name}</strong><span className="block break-words text-soft">{x.detail}</span></span></li>)}
          </ul>
        </Card>
      )}
      {v.sessions.length > 0 && (
        <Card id="sessions-title" title="Sessions">
          <Table head={['Day', 'Minutes with live prices', 'Feed gaps', 'Setups', 'Plans', 'Trades', 'Counts']} rows={v.sessions.map((d) => [day(d.day), `${d.liveMinutes} of 375`, d.gaps ? `${d.gaps}, longest ${Math.ceil(d.longestGap / 60)} min` : 'None', d.setups, d.plans, d.trades, d.counts ? 'Yes' : 'No'])} />
        </Card>
      )}
      {s && (
        <Card id="signals-title" title="Signals">
          {!s.ready ? <p>The intelligence service does not answer, so signals are not known now.</p> : (
            <>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat label="Setups found">{s.found}</Stat><Stat label="Waited because of a rule">{s.refusedByRules}</Stat><Stat label="Bought on paper">{s.bought}</Stat><Stat label="Refused before buying">{s.refusedAfterwards}</Stat>
                <Stat label="Missed" note="in the final candles, not found live">{s.missed}</Stat><Stat label="Not confirmed" note="found live, not in the final candles">{s.notConfirmed}</Stat>
              </dl>
              {Object.keys(s.reasons).length > 0 && <Table head={['Why not', 'Times']} rows={Object.entries(s.reasons).sort((a, b) => b[1] - a[1])} />}
            </>
          )}
        </Card>
      )}
      {f && (
        <Card id="result-title" title="Result of the paper trades">
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="Trades" note={`${f.won} won, ${f.lost} lost, ${f.even} even`}>{f.trades}</Stat><Stat label="Charges">{rupees(f.costs).replace('+', '')}</Stat>
            <Stat label="Largest fall" note="from the best total, net">{rupees(f.largestFall).replace('+', '')}</Stat><Stat label="Average trade">{inR(v.averageR)}</Stat>
            {c && <><Stat label="Average spread">{c.averageSpreadPercent === null ? 'Not known yet' : `${c.averageSpreadPercent}%`}</Stat><Stat label="Paid above the last price" note="average a unit">{money(c.averageEntrySlip)}</Stat>
              <Stat label="Sold below the level" note={c.worstExitSlip === null ? 'average a unit' : `average a unit, worst ${money(c.worstExitSlip)}`}>{money(c.averageExitSlip)}</Stat></>}
          </dl>
          <Table head={['Plan', 'Trades', 'Won', 'Lost', 'Net', 'Average']} rows={v.plans.map((p) => [`1:${p.play}`, p.rupees.trades, p.rupees.won, p.rupees.lost, <span className={tone(p.rupees.net)}>{rupees(p.rupees.net)}</span>, inR(p.averageR)])} />
        </Card>
      )}
      {v.trades.length > 0 && (
        <Card id="papertrades-title" title="Each trade, against its calculation">
          <p className="text-soft">Calculated: the same plan on the broker’s finished option candles. It is there after the next connection.</p>
          <Table wide head={['Day', 'Option', 'Plan', 'Lots', 'Net', 'Result', 'Calculated']} rows={v.trades.map((t) => [day(t.day), t.option, t.byHand ? 'By hand' : `1:${t.play}`, t.lots, <span className={tone(t.net)}>{rupees(t.net)}</span>, inR(t.r), t.expectedR === null ? 'Not yet' : `${inR(t.expectedR)}${t.expectedEnd ? `, ${END[t.expectedEnd] ?? t.expectedEnd.toLowerCase()}` : ''}`])} />
        </Card>
      )}
      <Card id="record-title" title="Record" aside={<Chip tone="soft">Cannot be changed</Chip>}>
        {!events.length ? <p>Nothing yet.</p> : (
          <ul className="max-h-[480px] space-y-2 overflow-y-auto" tabIndex={0} aria-label="Events, newest first">
            {events.map((e) => <li key={e.id} className="flex gap-3 border-t border-line pt-2 first:border-0"><time className="w-28 shrink-0 text-xs text-soft">{at(e.at)}</time><span className={`min-w-0 break-words ${e.severity === 'CRITICAL' ? 'font-semibold text-down' : e.severity === 'WARN' ? 'text-warn' : ''}`}>{e.message}</span></li>)}
          </ul>
        )}
      </Card>
      {asking && (
        <Dialog title="Count again from today?" onClose={() => setAsking(false)}>
          <p className="text-sm">Do this after a trading rule has changed, because results of two rules must not be mixed. The record of the days before stays.</p>
          <div className="mt-4 flex flex-wrap gap-3"><button type="button" onClick={again} className="min-h-[44px] rounded-lg bg-brand px-4 font-semibold text-white cursor-pointer">Count from today</button><button type="button" onClick={() => setAsking(false)} className={BUTTON}>Keep counting</button></div>
        </Dialog>
      )}
    </>
  );
};
