import React, { useState } from 'react';
import { pieApi, type Market, type Modes } from '../services/pieApiClient';
import { Dialog } from './Dialog';
import { Chip, type Tone } from './Look';
import { usePolling } from './TradingDesk';

const WORDS: Record<Market['state'], [string, Tone]> = {
  LIVE: ['Prices live', 'up'], STALE: ['Prices old', 'warn'], OPTIONS_ONLY: ['Index closed, options until 3:45', 'warn'], CLOSED: ['Market closed', 'warn'], DISCONNECTED: ['Broker not connected', 'down'],
};

/** Whether prices are of this moment (Java decides), and that no order is real. On every page of the owner. */
export const OwnerStatus: React.FC<{ short?: boolean }> = ({ short = false }) => {
  const { value, error } = usePolling(pieApi.getDesk, true);
  const [modes, setModes] = useState(false);
  const market = value?.market;
  const at = market?.lastPriceAt ? new Date(market.lastPriceAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' }) : '';
  const [words, tone]: [string, Tone] = error ? ['Server not reachable', 'down'] : market ? WORDS[market.state] : ['Checking prices', 'soft'];
  const why = [market?.note, at && `Last NIFTY price: ${at}.`].filter(Boolean).join(' ');
  return (
    <>
      <span role="status"><Chip tone={tone} title={why || undefined}>{words}{!short && at && market?.state !== 'LIVE' && <span className="font-normal">last price {at}</span>}</Chip></span>
      <button type="button" onClick={() => setModes(true)} aria-label="Paper or live: show the modes" title="Paper or live" className="min-h-[40px] cursor-pointer"><Chip tone="accent">Paper{!short && <span aria-hidden="true">▾</span>}</Chip></button>
      {!short && value?.liveOrders !== undefined && <Chip tone={value.liveOrders ? 'down' : 'warn'}>Live orders: {value.liveOrders ? 'on' : 'off'}</Chip>}
      {modes && <ModeDialog onClose={() => setModes(false)} />}
    </>
  );
};

/** People who are not the owner see an older day, or their own broker's prices. */
export const MemberStatus: React.FC<{ ownPrices: boolean; short?: boolean }> = ({ ownPrices, short = false }) => (
  <>
    {!short && <Chip tone="warn">{ownPrices ? 'Your broker connected' : 'Historical day'}</Chip>}
    <Chip tone="accent">Paper</Chip>
  </>
);

const SESSION: Record<Modes['broker'], [string, Tone]> = { CONNECTED: ['Connected', 'up'], ENDED: ['Ended, connect again', 'warn'], NOT_CONNECTED: ['Not connected', 'warn'] };
const NEED: Record<Modes['needs'][number]['state'], [string, Tone]> = { YES: ['Yes', 'up'], NO: ['No', 'down'], NOT_VERIFIED: ['Not verified', 'warn'] };

/** Shows both modes. Live cannot be chosen here: Java holds the lock, and this only tells what is missing. */
const ModeDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { value: m, error } = usePolling(pieApi.getModes, true, 10_000);
  return (
    <Dialog title="Paper or live" onClose={onClose}>
      {error && <p role="alert" className="mb-3 text-sm text-down">{error}</p>}
      {!m && !error && <p className="text-sm">Loading…</p>}
      {m && (
        <div className="space-y-4 text-sm">
          <div role="radiogroup" aria-label="Trading mode" className="grid grid-cols-2 gap-3">
            <div role="radio" aria-checked="true" tabIndex={0} className="rounded-lg border-2 border-accent p-3"><p className="font-bold">Paper</p><p className="text-up">{m.active === 'MANUAL' ? 'By hand only' : 'Active'}</p><p className="mt-1 text-xs text-soft">Real prices, no real order.</p></div>
            <div role="radio" aria-checked="false" aria-disabled="true" className="rounded-lg border border-line p-3"><p className="font-bold">Live</p><p className="text-warn">{m.liveLocked ? 'Locked' : 'Not ready'}</p><p className="mt-1 text-xs text-soft">Not yet verified for real money.</p></div>
          </div>
          <dl className="divide-y divide-line border-y border-line">
            <div className="flex justify-between gap-4 py-2"><dt>Broker login</dt><dd><Chip tone={SESSION[m.broker][1]}>{SESSION[m.broker][0]}</Chip></dd></div>
            <div className="flex justify-between gap-4 py-2"><dt>Risk Engine</dt><dd><Chip tone={m.riskEngine ? 'up' : 'down'}>{m.riskEngine ? 'Answers' : 'Does not answer'}</Chip></dd></div>
          </dl>
          <div>
            <h3 className="font-semibold">What live trading needs</h3>
            <ul className="mt-1 max-h-72 divide-y divide-line overflow-y-auto" tabIndex={0} aria-label="What live trading needs">
              {m.needs.map((n) => <li key={n.name} className="flex items-start justify-between gap-3 py-2"><span>{n.name}<span className="block text-xs text-soft">{n.note}</span></span><Chip tone={NEED[n.state][1]}>{NEED[n.state][0]}</Chip></li>)}
            </ul>
          </div>
        </div>
      )}
    </Dialog>
  );
};
