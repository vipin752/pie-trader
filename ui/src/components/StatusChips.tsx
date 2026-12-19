import React from 'react';
import { pieApi, type Market } from '../services/pieApiClient';
import { Chip, type Tone } from './Look';
import { usePolling } from './TradingDesk';

const WORDS: Record<Market['state'], [string, Tone]> = {
  LIVE: ['Prices live', 'up'], STALE: ['Prices old', 'warn'], OPTIONS_ONLY: ['Index closed, options until 3:45', 'warn'], CLOSED: ['Market closed', 'warn'], DISCONNECTED: ['Broker not connected', 'down'],
};

/** Whether prices are of this moment (Java decides), and that no order is real. On every page of the owner. */
export const OwnerStatus: React.FC<{ short?: boolean }> = ({ short = false }) => {
  const { value, error } = usePolling(pieApi.getDesk, true);
  const market = value?.market;
  const at = market?.lastPriceAt ? new Date(market.lastPriceAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' }) : '';
  const [words, tone]: [string, Tone] = error ? ['Server not reachable', 'down'] : market ? WORDS[market.state] : ['Checking prices', 'soft'];
  const why = [market?.note, at && `Last NIFTY price: ${at}.`].filter(Boolean).join(' ');
  return (
    <>
      <span role="status"><Chip tone={tone} title={why || undefined}>{words}{!short && at && market?.state !== 'LIVE' && <span className="font-normal">last price {at}</span>}</Chip></span>
      <Chip tone="accent">{value?.mode === 'LIVE' ? 'Live mode' : 'Paper'}</Chip>
      {!short && value?.liveOrders !== undefined && <Chip tone={value.liveOrders ? 'down' : 'warn'}>Live orders: {value.liveOrders ? 'on' : 'off'}</Chip>}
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
