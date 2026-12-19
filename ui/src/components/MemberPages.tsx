import React from 'react';
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { pieApi, type DelayedDay, type LivePrices } from '../services/pieApiClient';
import { Page } from './Look';
import { MarketNews } from './MarketNews';
import { Table, Writers } from './OptionChain';
import { Result } from './PastDay';
import { Prices, usePolling } from './TradingDesk';

/** This person's own broker, in the form the price cards take. */
const ownPrices = async (): Promise<LivePrices> => {
  const { prices } = await pieApi.getMarketPrices();
  return { prices: prices.map(({ index, price }) => ({ index, price, close: null })), fetchedAt: Math.max(...prices.map((p) => p.fetchedAt ?? 0)) || Date.now() };
};

const HOUR = 60 * 60 * 1000;
const CARD = 'card p-4 sm:p-5 text-sm';
const long = (iso: string) => new Date(`${iso}T00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
type Ready = DelayedDay & Required<Pick<DelayedDay, 'checked' | 'prices' | 'news'>> & { day: string };

/** Every page for people without a live feed: a real market day that is at least 30 days old, with its date in plain sight. */
const Delayed: React.FC<{ title: string; children: (d: Ready) => React.ReactNode }> = ({ title, children }) => {
  const { value, error } = usePolling(pieApi.getDelayedDay, true, HOUR);
  return (
    <Page title={title}>
      {error && <p role="alert" className="text-sm text-down">{error}</p>}
      {!value && !error && <p className="text-sm">Loading the market day. This takes a few seconds…</p>}
      {value?.error && <p className={CARD}>{value.error}</p>}
      {value?.day && value.checked && (
        <>
          <p className="rounded-xl border border-warn/50 bg-warn/10 px-4 py-3 text-sm">
            <strong>NIFTY on {long(value.day)}.</strong> Real prices, shown at least 30 days later for learning. Not today’s market.
          </p>
          {children(value as Ready)}
        </>
      )}
    </Page>
  );
};

/** `live`: this person connected their own broker, so its prices come first. */
export const MemberDashboard: React.FC<{ live: boolean }> = ({ live }) => {
  const prices = usePolling(ownPrices, live, 10_000);
  return (
    <div className="space-y-8">
      {live && <section aria-label="Your live prices" className="space-y-3"><h2 className="font-display text-xl font-bold">Live now</h2><Prices live={prices.value} error={prices.error} source="your own broker account" /></section>}
      <Delayed title="How PIE Trader reads a day">
        {(d) => (
          <>
            <section aria-labelledby="chart-title" className={`${CARD} space-y-3`}>
              <h2 id="chart-title" className="text-base font-bold">NIFTY that day</h2>
              <div className="h-64" role="img" aria-label={`NIFTY opened at ${d.checked.open} and closed at ${d.checked.close}`}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={d.prices.map(([at, p]) => ({ at: at.slice(11, 16), p }))} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                    <XAxis dataKey="at" minTickGap={50} tick={{ fontSize: 11, fill: 'var(--pie-soft)' }} stroke="var(--pie-line)" />
                    <YAxis domain={['auto', 'auto']} width={56} tick={{ fontSize: 11, fill: 'var(--pie-soft)' }} stroke="var(--pie-line)" />
                    <Tooltip contentStyle={{ background: 'var(--pie-panel)', border: '1px solid var(--pie-line)', borderRadius: 8 }} formatter={(v) => [Number(v).toLocaleString('en-IN'), 'NIFTY']} />
                    <Line dataKey="p" dot={false} stroke="var(--pie-accent)" strokeWidth={2} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </section>
            <section aria-labelledby="trades-title" className={`${CARD} space-y-4`}>
              <h2 id="trades-title" className="text-base font-bold">Trade cards of that day</h2>
              <Result d={d.checked} />
            </section>
          </>
        )}
      </Delayed>
    </div>
  );
};

export const MemberOptionChain: React.FC = () => (
  <Delayed title="Option intelligence">
    {(d) => d.chain
      ? <><Writers chain={d.chain} /><Table chain={d.chain} /></>
      : <p className={CARD}>No option chain is stored for this day. PIE Trader stores one every trading day, so this page fills 30 days after the first one.</p>}
  </Delayed>
);

export const MemberIntel: React.FC = () => <Delayed title="Market intelligence">{(d) => <MarketNews given={d.news} />}</Delayed>;
