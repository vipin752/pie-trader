import React, { useState } from 'react';
import { pieApi } from '../services/pieApiClient';
import { MarketNews } from './MarketNews';
import { Money, noCandles, Side, usePolling } from './TradingDesk';
import { TradingSetupDialog } from './TradingSetup';

const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** The larger picture: which side, FII and DII, and the news. */
export const MarketIntel: React.FC = () => {
  const desk = usePolling(pieApi.getDesk, true);
  const plays = usePolling(pieApi.getTodaysPlays, true);
  return (
    <div className="space-y-5">
      <h1 className="font-display text-xl font-bold">Market intel</h1>
      {plays.error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{plays.error}</p>}
      <Side today={plays.value} waiting={noCandles(desk.value)} />
      <MarketNews />
    </div>
  );
};

/** What PIE Trader may use, what is left to lose today, and what is in the broker account. */
export const CapitalAndRisk: React.FC<{ onSetupSaved: () => Promise<void> | void }> = ({ onSetupSaved }) => {
  const desk = usePolling(pieApi.getDesk, true);
  const funds = usePolling(pieApi.getFunds, desk.value?.brokerConnected === true, 30_000);
  const [setup, setSetup] = useState(false);
  return (
    <div className="space-y-5">
      <h1 className="font-display text-xl font-bold">Capital and risk</h1>
      {desk.error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{desk.error}</p>}
      <div className="grid gap-5 lg:grid-cols-2">
        {desk.value && <Money desk={desk.value} onSetup={() => setSetup(true)} />}
        <section aria-labelledby="funds-title" className="space-y-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 text-sm">
          <h2 id="funds-title" className="font-display text-lg font-bold">Your Angel One account</h2>
          {desk.value && !desk.value.brokerConnected && <p>Connect Angel One on the dashboard to see it.</p>}
          {funds.error && <p role="alert">{funds.error}</p>}
          {funds.value && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 tabular-nums">
              <dt>Available to trade</dt><dd className="font-semibold">{rupees(funds.value.net)}</dd>
              <dt>Cash</dt><dd>{rupees(funds.value.cash)}</dd>
              <dt>In use</dt><dd>{rupees(funds.value.used)}</dd>
            </dl>
          )}
          <p className="text-slate-600 dark:text-slate-300">Paper trades never touch this money.</p>
        </section>
      </div>
      {setup && <TradingSetupDialog onClose={() => setSetup(false)} onSaved={async () => { setSetup(false); await Promise.all([desk.again(), onSetupSaved()]); }} />}
    </div>
  );
};
