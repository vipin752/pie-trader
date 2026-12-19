import React, { useState } from 'react';
import { pieApi } from '../services/pieApiClient';
import type { PrimaryWorkspaceTab } from '../types/pie';
import { Card, Chip, Page, Stat, type Tone } from './Look';
import { usePolling } from './TradingDesk';
import { TradingSetupDialog } from './TradingSetup';

const BUTTON = 'min-h-[44px] rounded-lg border border-edge px-4 text-sm font-semibold cursor-pointer hover:bg-raised';
const FIXED: [string, string][] = [
  ['Sessions', '9:20 to 10:30, 11:30 to 1:00, 1:30 to 2:45 for a setup; everything is sold at 3:10'], ['Direction', 'Four of the five charts: 1, 3, 5, 15 and 30 minutes'], ['Stop', '6 to 10% of the option price, from the chart'],
  ['Plans', '1:3; 1:10 on an expiry day; a bigger plan only when past trades prove it'], ['Most in a day', '3 trades, 2 losses in a row, 15 minutes of pause after a loss'], ['Most to lose', '10% a day below ₹1 lakh, otherwise 5%; 5% a week'],
];

/** What can be changed, and what is fixed. Every change goes to the part that owns it. */
export const Settings: React.FC<{ isDark: boolean; onToggleTheme: () => void; go: (tab: PrimaryWorkspaceTab) => void; onSetupSaved: () => Promise<void> | void; owner: boolean }> = ({ isDark, onToggleTheme, go, onSetupSaved, owner }) => {
  const desk = usePolling(pieApi.getDesk, owner);
  const [setup, setSetup] = useState(false);
  const m = desk.value?.money;
  return (
    <Page title="Settings">
      {owner && (
        <Card id="set-limits" title="Your trading limits">
          {m ? <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4"><Stat label="Approved amount">{`₹${Math.round(m.approved).toLocaleString('en-IN')}`}</Stat><Stat label="Style">{m.scalping ? 'Scalping' : 'Full plan'}</Stat><Stat label="Trades a day">{m.maxTrades}</Stat><Stat label="Lots a trade">{m.lots}</Stat></dl> : <p>{desk.error || (desk.value ? 'Not set yet, so no trade is possible.' : 'Loading…')}</p>}
          <button type="button" onClick={() => setSetup(true)} className={BUTTON}>Change limits</button>
        </Card>
      )}
      {owner && (
        <Card id="set-rules" title="Trading rules" aside={<Chip tone="soft">Fixed</Chip>}>
          <dl className="divide-y divide-line">{FIXED.map(([k, x]) => <div key={k} className="grid gap-1 py-2 sm:grid-cols-[10rem_1fr]"><dt className="text-soft">{k}</dt><dd>{x}</dd></div>)}</dl>
          <p className="text-xs text-soft">These are the tested rules. They change only in the code, after a test on past days and your yes.</p>
        </Card>
      )}
      <Card id="set-look" title="Colours"><button type="button" onClick={onToggleTheme} className={BUTTON}>{isDark ? 'Use light colours' : 'Use dark colours'}</button></Card>
      <Card id="set-more" title="Elsewhere"><div className="flex flex-wrap gap-3"><button type="button" onClick={() => go('brokers')} className={BUTTON}>Broker login</button>{owner && <button type="button" onClick={() => go('admin')} className={BUTTON}>People and roles</button>}<button type="button" onClick={() => go('roadmap')} className={BUTTON}>Planned modules</button></div>{owner && <p className="text-xs text-soft">Alerts about the broker, the feed and your trades go to your email address by themselves.</p>}</Card>
      {setup && <TradingSetupDialog onClose={() => setSetup(false)} onSaved={async () => { setSetup(false); await Promise.all([desk.again(), onSetupSaved()]); }} />}
    </Page>
  );
};

type State = 'Working' | 'Partly' | 'Not proven yet' | 'Planned';
const STATE: Record<State, Tone> = { Working: 'up', Partly: 'warn', 'Not proven yet': 'warn', Planned: 'soft' };
const TODAY: [string, State, string][] = [
  ['Login, people and roles', 'Working', ''], ['Market intelligence, zones and structure', 'Working', 'On stored and live prices of NIFTY'], ['Option chain of five indices', 'Working', ''],
  ['Trade cards with a week of history', 'Working', ''], ['Research, replay and past days', 'Working', ''], ['Paper trading from setup to exit', 'Not proven yet', 'Built and tested; its first live market day is still to come'],
  ['Three targets and strike comparison', 'Partly', 'Research beside the card; it decides nothing'], ['PIE Intelligence', 'Partly', 'Answers by fixed rules until an AI model runs on the computer'], ['Mirae Asset', 'Not proven yet', 'Login and prices are built; not tried with a real account'],
  ['Live orders', 'Not proven yet', 'Locked'],
];
const LATER: [string, string][] = [
  ['Options Seller', 'Writing options needs margin, unlimited-loss rules and its own risk model'], ['Futures, buying and selling', 'Index chart with the chosen futures contract'], ['Stocks, buying and selling', 'One chart of the share; no option chart'],
  ['Stock Options', 'The share’s chart with the chosen option’s chart'], ['Stock Futures', 'The share’s chart with the chosen futures contract'],
];

/** What works, what is not proven, and what comes later. A later module has no button, because there is nothing behind it. */
export const Roadmap: React.FC = () => (
  <Page title="Modules">
    <Card id="now-title" title="Phase 1: Options Buyer" aside={<Chip tone="up">This product</Chip>}>
      <ul className="divide-y divide-line">{TODAY.map(([name, s, note]) => <li key={name} className="flex items-start justify-between gap-4 py-2.5"><span><span className="font-semibold">{name}</span>{note && <span className="block text-xs text-soft">{note}</span>}</span><Chip tone={STATE[s]}>{s}</Chip></li>)}</ul>
    </Card>
    <Card id="later-title" title="Later phases" aside={<Chip tone="soft">Nothing here works yet</Chip>}>
      <ul className="divide-y divide-line">{LATER.map(([name, note], i) => <li key={name} className="flex items-start justify-between gap-4 py-2.5"><span><span className="font-semibold">Phase {i + 2}: {name}</span><span className="block text-xs text-soft">{note}</span></span><Chip tone="soft">Planned</Chip></li>)}</ul>
    </Card>
  </Page>
);
