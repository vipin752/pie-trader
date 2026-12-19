import React, { useState } from 'react';
import { pieApi } from '../services/pieApiClient';
import { LiquidityMap } from './Charts';
import { Performance } from './Journal';
import { Card, Page, Stat } from './Look';
import { MarketAround, OpeningOutlook } from './Market';
import { MarketNews } from './MarketNews';
import { PastDay } from './PastDay';
import { PastSetups } from './PlayCards';
import { Money, noCandles, Side, usePolling } from './TradingDesk';
import { TradeHistory } from './TradeHistory';
import { TradingSetupDialog } from './TradingSetup';

const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** The larger picture: which side, FII and DII, and the news. */
export const MarketIntel: React.FC = () => {
  const desk = usePolling(pieApi.getDesk, true);
  const plays = usePolling(pieApi.getTodaysPlays, true);
  return (
    <Page title="Market intelligence">
      {plays.error && <p role="alert" className="text-sm text-down">{plays.error}</p>}
      <Side today={plays.value} waiting={noCandles(desk.value)} />
      <OpeningOutlook />
      <LiquidityMap />
      <MarketAround />
      <MarketNews />
    </Page>
  );
};

/** What PIE Trader may use, what is left to lose today, and what is in the broker account. */
export const CapitalAndRisk: React.FC<{ onSetupSaved: () => Promise<void> | void }> = ({ onSetupSaved }) => {
  const desk = usePolling(pieApi.getDesk, true);
  const funds = usePolling(pieApi.getFunds, desk.value?.brokerConnected === true, 30_000);
  const [setup, setSetup] = useState(false);
  return (
    <Page title="Risk and capital">
      {desk.error && <p role="alert" className="text-sm text-down">{desk.error}</p>}
      {!desk.value && !desk.error && <p className="text-sm">Loading…</p>}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        {desk.value && <Money desk={desk.value} onSetup={() => setSetup(true)} title="Approved for paper trading" />}
        <Card id="funds-title" title="Your Angel One account">
          {desk.value && !desk.value.brokerConnected && <p>Connect Angel One on the trading desk to see it.</p>}
          {funds.error && <p role="alert">{funds.error}</p>}
          {funds.value && (
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Stat label="Available to trade">{rupees(funds.value.net)}</Stat><Stat label="Cash">{rupees(funds.value.cash)}</Stat><Stat label="In use">{rupees(funds.value.used)}</Stat>
            </dl>
          )}
          <p className="text-soft">This is your broker’s money, not the approved paper amount. Paper trades never touch it.</p>
        </Card>
      </div>
      <Performance />
      {setup && <TradingSetupDialog onClose={() => setSetup(false)} onSaved={async () => { setSetup(false); await Promise.all([desk.again(), onSetupSaved()]); }} />}
    </Page>
  );
};

/** Past days under the same rules. Nothing here is today's market. */
export const Research: React.FC = () => {
  const plays = usePolling(pieApi.getTodaysPlays, true, 60_000);
  return (
    <Page title="Research and replay">
      <TradeHistory />
      <PastDay />
      <PastSetups today={plays.value} error={plays.error} />
    </Page>
  );
};
