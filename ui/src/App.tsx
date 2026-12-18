import { useCallback, useEffect, useState } from 'react';
import type { PrimaryWorkspaceTab, UserSession } from './types/pie';
import { pieApi, type SessionInfo } from './services/pieApiClient';
import { AngelOnePanel } from './components/AngelOnePanel';
import { BrokerConnections } from './components/BrokerConnections';
import { GlobalTooltip } from './components/GlobalTooltip';
import { LoginView, rememberAccount } from './components/LoginView';
import { MemberDashboard, MemberIntel, MemberOptionChain } from './components/MemberPages';
import { OptionChain } from './components/OptionChain';
import { CapitalAndRisk, MarketIntel } from './components/OwnerPages';
import { People } from './components/People';
import { TradingDesk } from './components/TradingDesk';
import { TradingSetupDialog } from './components/TradingSetup';
import { WorkspaceShell } from './components/WorkspaceShell';
import { OnboardingShell } from './components/views/OnboardingShell';
import { PlansView } from './components/views/PlansView';

const UI_PREFS_KEY = 'pie_ui_preferences_v2';

function prefersDark(): boolean {
  try {
    return (JSON.parse(localStorage.getItem(UI_PREFS_KEY) ?? '{}') as { isDark?: unknown }).isDark !== false;
  } catch {
    return true;
  }
}

export default function App() {
  const [isDark, setIsDark] = useState(prefersDark);
  const [session, setSession] = useState<UserSession | null>(null);
  const [access, setAccess] = useState<Omit<SessionInfo, 'session'> | null>(null);
  const [askSetup, setAskSetup] = useState(false);
  const [serverProblem, setServerProblem] = useState('');
  const [problem, setProblem] = useState('');
  const [restoringSession, setRestoringSession] = useState(true);
  const [activeTab, setActiveTab] = useState<PrimaryWorkspaceTab>(() =>
    // Coming back from a broker's login page: show the result where it belongs.
    new URLSearchParams(window.location.search).has('broker') ? 'brokers' : 'dashboard'
  );

  /** Who is signed in, and which step of getting started they have reached. */
  const loadAccess = useCallback(async () => {
    try {
      const info = await pieApi.getSession();
      setSession(info.session);
      setAccess(info);
      // The owner's desk asks by itself, because only it knows that their broker is connected.
      setAskSetup(!info.isOwner && info.hasFullAccess && !info.hasProfile && info.brokerStepDone);
      setServerProblem('');
      rememberAccount();
    } catch (err) {
      const status = (err as Error & { status?: number })?.status;
      setServerProblem(status === 401 ? '' : err instanceof Error ? err.message : 'PIE Trader is not reachable.');
      setSession(null);
      setAccess(null);
    }
  }, []);

  // Each step is a new page to the user, so start it at the top.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [access?.hasWorkspace, access?.brokerStepDone, activeTab]);

  useEffect(() => {
    void loadAccess().finally(() => setRestoringSession(false));
  }, [loadAccess]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem(UI_PREFS_KEY, JSON.stringify({ isDark }));
    } catch {
      // Only the colour choice is lost.
    }
  }, [isDark]);

  const handleLogout = async () => {
    try {
      await pieApi.logout();
    } catch (err) {
      setProblem(err instanceof Error ? `Sign-out failed: ${err.message}` : 'Sign-out failed. Please try again.');
      return;
    }
    setProblem('');
    setActiveTab('dashboard');
    setSession(null);
    setAccess(null);
  };

  if (restoringSession) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0B1120] text-slate-600 dark:text-slate-300 text-xs font-mono">
        Opening PIE Trader...
      </div>
    );
  }

  if (serverProblem) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-slate-50 dark:bg-[#0B1120] text-slate-700 dark:text-slate-200 p-6 text-center">
        <p role="alert">{serverProblem}</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="min-h-[44px] px-5 rounded-lg bg-sky-600 text-white font-semibold cursor-pointer"
        >
          Try again
        </button>
      </div>
    );
  }

  if (!session || !access) {
    return (
      <>
        <GlobalTooltip />
        <LoginView
          isDark={isDark}
          onToggleTheme={() => setIsDark((d) => !d)}
        />
      </>
    );
  }

  if (!access.hasWorkspace) {
    return <PlansView name={session.displayName} email={session.email} onActivated={loadAccess} onLogout={handleLogout} />;
  }
  if (!access.brokerStepDone) {
    return (
      <OnboardingShell
        step={1}
        title="Connect your broker"
        intro={access.isOwner ? 'Save your Angel One details once. The 6-digit code is asked each time. Paper trading stays on.' : 'You sign in at the broker, not here. PIE Trader reads prices only, and paper trading stays on.'}
        onLogout={handleLogout}
      >
        {access.isOwner ? <AngelOnePanel /> : <BrokerConnections allowed={access.mayConnectBroker} />}
        <button
          type="button"
          onClick={async () => {
            try {
              await pieApi.finishBrokerStep();
              setActiveTab('dashboard');
              await loadAccess();
            } catch (err) {
              setProblem(err instanceof Error ? err.message : 'Please try again.');
            }
          }}
          className="min-h-[48px] px-6 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold text-sm cursor-pointer"
        >
          Open my workspace
        </button>
        {problem && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{problem}</p>}
      </OnboardingShell>
    );
  }

  const owner = access.isOwner;
  return (
    <>
      <GlobalTooltip />
      <div role="status" className="bg-slate-200 px-4 py-2 text-center text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-200 sm:text-sm">
        Educational demo with paper trading. Not investment advice.
      </div>
      {askSetup && <TradingSetupDialog onClose={() => setAskSetup(false)} onSaved={async () => { setAskSetup(false); await loadAccess(); }} />}
      <WorkspaceShell
        session={session}
        onLogout={handleLogout}
        isOwner={owner}
        isDark={isDark}
        onToggleTheme={() => setIsDark((d) => !d)}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        homeTab={owner ? 'admin' : access.hasFullAccess ? 'dashboard' : 'brokers'}
      >
        {problem && <p role="alert" className="mb-4 text-sm text-rose-700 dark:text-rose-300">{problem}</p>}
        {!access.hasFullAccess && (
          <div role="note" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/40 bg-sky-500/10 px-4 py-3 text-sm">
            <span>{access.mayConnectBroker ? 'Connect your own broker account to see live prices.' : 'PIE Trader is in testing: the owner chooses who may connect a broker account.'}</span>
            {access.mayConnectBroker && activeTab !== 'brokers' && (
              <button type="button" onClick={() => setActiveTab('brokers')} className="min-h-[44px] rounded-lg bg-sky-700 px-4 font-semibold text-white cursor-pointer">
                Connect a broker
              </button>
            )}
          </div>
        )}

        {activeTab === 'dashboard' && (owner ? <TradingDesk onSetupSaved={loadAccess} /> : <MemberDashboard live={access.hasFullAccess} />)}
        {activeTab === 'options' && (owner ? <OptionChain /> : <MemberOptionChain />)}
        {activeTab === 'intelligence' && (owner ? <MarketIntel /> : <MemberIntel />)}
        {activeTab === 'capital' && owner && <CapitalAndRisk onSetupSaved={loadAccess} />}
        {activeTab === 'brokers' && (
          <div className="space-y-5">
            <h1 className="font-display text-xl font-bold">Brokers</h1>
            {owner ? <AngelOnePanel onConnected={() => setActiveTab('dashboard')} /> : <BrokerConnections allowed={access.mayConnectBroker} />}
          </div>
        )}
        {activeTab === 'admin' && owner && <People ownerEmail={session.email} />}
      </WorkspaceShell>
    </>
  );
}
