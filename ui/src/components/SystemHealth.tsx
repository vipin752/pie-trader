import React from 'react';
import { pieApi, type SystemHealth } from '../services/pieApiClient';
import { Card, Chip, Page, Stat, type Tone } from './Look';
import { usePolling } from './TradingDesk';

const at = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const NAME: Record<string, string> = { postgres: 'Database', redis: 'Short memory (Redis)', kafka: 'Messages (Kafka)', python: 'Python engine', riskEngine: 'Risk Engine', broker: 'Price feed of the broker' };
const MARKET: Record<NonNullable<SystemHealth['gateway']>['market'], [string, Tone]> = {
  LIVE: ['Live prices', 'up'], STALE: ['Prices old', 'warn'], OPTIONS_ONLY: ['Index closed, options until 3:45', 'warn'], CLOSED: ['Market closed', 'soft'], DISCONNECTED: ['Broker not connected', 'warn'],
};

/** For the owner, Developer and QA. No money, no positions and no prices: the server does not send any. */
export const SystemHealthPage: React.FC = () => {
  const { value: v, error } = usePolling(pieApi.getSystemHealth, true, 15_000);
  const g = v?.gateway;
  const parts: [string, boolean, string | null][] = v ? [['Website', true, `since ${at(v.websiteSince)}`], ['Emails', v.email, v.email ? null : 'No mail server is set, so alerts reach nobody'], ['Java gateway', Boolean(g), g ? `since ${at(g.since)}` : 'Does not answer. Stops are not watched now'],
    ...Object.entries(g?.parts ?? {}).map(([k, p]): [string, boolean, string | null] => [NAME[k] ?? k, p.up, p.note])] : [];
  const down = parts.filter(([, up]) => !up).length;
  return (
    <Page title="System health">
      {error && <p role="alert" className="text-sm text-down">{error}</p>}
      {!v && !error && <p className="text-sm">Loading…</p>}
      {v && (
        <Card id="parts-title" title="Parts" aside={<Chip tone={down ? 'down' : 'up'}>{down ? `${down} not working` : 'All working'}</Chip>}>
          <ul className="divide-y divide-line">
            {parts.map(([name, up, note]) => <li key={name} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5"><span><strong>{name}</strong>{note && <span className="block text-xs text-soft">{note}</span>}</span><Chip tone={up ? 'up' : 'down'}>{up ? 'Works' : 'Down'}</Chip></li>)}
          </ul>
        </Card>
      )}
      {g && (
        <Card id="market-title" title="Market data today" aside={<Chip tone={MARKET[g.market][1]}>{MARKET[g.market][0]}</Chip>}>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="Market day">{g.tradingDay ? 'Yes' : 'No, weekend or holiday'}</Stat>
            <Stat label="Minutes with live prices">{g.today?.liveMinutes ?? 0} of 375</Stat>
            <Stat label="Feed gaps" note={g.today?.gaps ? `longest ${Math.ceil(g.today.longestGap / 60)} min` : undefined}>{g.today?.gaps ?? 0}</Stat>
            <Stat label="Real orders" tone={g.liveOrders ? 'text-down' : ''}>{g.liveOrders ? 'On' : 'Locked'}</Stat>
          </dl>
        </Card>
      )}
      {g && (
        <Card id="warnings-title" title="Warnings of the last 7 days">
          {!g.warnings.length ? <p>None.</p> : (
            <ul className="divide-y divide-line">
              {g.warnings.map((w) => <li key={w.kind} className="flex flex-wrap items-center justify-between gap-x-4 py-2.5"><span className={w.severity === 'CRITICAL' ? 'font-semibold text-down' : 'text-warn'}>{w.kind.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())}</span><span className="text-soft">{w.times} {w.times === 1 ? 'time' : 'times'}, last {at(w.last)}</span></li>)}
            </ul>
          )}
        </Card>
      )}
    </Page>
  );
};
