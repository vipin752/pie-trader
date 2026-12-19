import { useCallback, useEffect, useState } from 'react';
import type { PrimaryWorkspaceTab, UserSession } from './types/pie';
import { pieApi, type SessionInfo } from './services/pieApiClient';
import { checkSessionSoon, useSessionWatch, type SignedOut } from './services/sessionWatch';
import { AngelOnePanel } from './components/AngelOnePanel';
import { BrokerConnections } from './components/BrokerConnections';
import { CardBoard } from './components/CardBoard';
import { GlobalTooltip } from './components/GlobalTooltip';
import { Home } from './components/Home';
import { Intelligence } from './components/Intelligence';
import { LoginView, rememberAccount } from './components/LoginView';
import { MemberDashboard, MemberIntel, MemberOptionChain } from './components/MemberPages';
import { OptionChain } from './components/OptionChain';
import { CapitalAndRisk, MarketIntel, Research } from './components/OwnerPages';
import { People } from './components/People';
import { Roadmap, Settings } from './components/Settings';
import { SystemHealthPage } from './components/SystemHealth';
import { PerformancePage, PublicResultsPage } from './components/Performance';
import { Page } from './components/Look';
import { MemberStatus, OwnerStatus } from './components/StatusChips';
import { TradeManagement, TradingDesk } from './components/TradingDesk';
import { TradingSetupDialog } from './components/TradingSetup';
import { NAV, WorkspaceShell } from './components/WorkspaceShell';
import { ZoneStructure } from './components/Zones';
import { OnboardingShell } from './components/views/OnboardingShell';
import { PlansView } from './components/views/PlansView';

/** The page is in the address (#zones), so that reload, Back and a bookmark lead to it. */
const tabInAddress = (): PrimaryWorkspaceTab | null => NAV.find((n) => n.id === window.location.hash.slice(1))?.id ?? null;

const UI_PREFS_KEY = 'pie_ui_preferences_v2';

function prefersDark(): boolean {
  try {
    return (JSON.parse(localStorage.getItem(UI_PREFS_KEY) ?? '{}') as { isDark?: unknown }).isDark !== false;
  } catch {
    return true;
  }
}

/** The public results have their own address and need no login. */
export default function App() {
  return window.location.pathname.replace(/\/$/, '') === '/performance' ? <PublicResultsPage dark={prefersDark()} /> : <Workspace />;
}

function Workspace() {
  const [isDark, setIsDark] = useState(prefersDark);
  const [session, setSession] = useState<UserSession | null>(null);
  const [access, setAccess] = useState<Omit<SessionInfo, 'session'> | null>(null);
  const [askSetup, setAskSetup] = useState(false);
  const [signedOut, setSignedOut] = useState<SignedOut | null>(null);
  const [problem, setProblem] = useState('');
  const [restoringSession, setRestoringSession] = useState(true);
  // Coming back from a broker's login page: show the result where it belongs. Empty: the start page of whoever this is.
  const [chosenTab, setChosenTab] = useState<PrimaryWorkspaceTab | null>(() => (new URLSearchParams(window.location.search).has('broker') ? 'brokers' : tabInAddress()));
  const mayOpen = (tab: PrimaryWorkspaceTab | null) => tab !== null && NAV.some((n) => n.id === tab && (access?.isOwner || !n.ownerOnly) && (n.id !== 'health' || access?.seesHealth));
  const activeTab: PrimaryWorkspaceTab = mayOpen(chosenTab) ? chosenTab! : access?.isOwner ? 'home' : 'dashboard';
  const setActiveTab = useCallback((tab: PrimaryWorkspaceTab) => {
    setChosenTab(tab);
    if (tabInAddress() !== tab) window.history.pushState(null, '', `${window.location.pathname}#${tab}`);
  }, []);
  useEffect(() => {
    const moved = () => setChosenTab(tabInAddress());
    window.addEventListener('popstate', moved);
    window.addEventListener('hashchange', moved);
    return () => {
      window.removeEventListener('popstate', moved);
      window.removeEventListener('hashchange', moved);
    };
  }, []);

  /** Who is signed in, and which step of getting started they have reached. */
  const loadAccess = useCallback(async () => {
    try {
      const info = await pieApi.getSession();
      setSession(info.session);
      setAccess(info);
      // The owner's desk asks by itself, because only it knows that their broker is connected.
      setAskSetup(!info.isOwner && info.hasFullAccess && !info.hasProfile && info.brokerStepDone);
      rememberAccount();
    } catch {
      // Not signed in, or no server: the login page is right for both, and says which.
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

  useSessionWatch(session !== null, (why) => {
    setSignedOut(why);
    setAskSetup(false);
    setSession(null);
    setAccess(null);
  });

  const handleLogout = async () => {
    try {
      await pieApi.logout();
    } catch (err) {
      setProblem(err instanceof Error ? `Sign-out failed: ${err.message}` : 'Sign-out failed. Please try again.');
      return;
    }
    setProblem('');
    setSignedOut(null);
    setActiveTab(access?.isOwner ? 'home' : 'dashboard');
    setSession(null);
    setAccess(null);
  };

  if (restoringSession) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-page text-soft text-xs font-mono">
        Opening PIE Trader...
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
          signedOut={signedOut}
          onServerBack={loadAccess}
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
        intro={access.isOwner ? 'Save your Angel One details once. The 6-digit code is asked each time. Paper trading stays on.' : 'You sign in at the broker, not here. PIE Trader reads prices and your own trades of the day, places no orders, and paper trading stays on.'}
        onLogout={handleLogout}
      >
        {access.isOwner ? <AngelOnePanel /> : <BrokerConnections allowed={access.mayConnectBroker} />}
        <button
          type="button"
          onClick={async () => {
            try {
              await pieApi.finishBrokerStep();
              setActiveTab(access?.isOwner ? 'home' : 'dashboard');
              await loadAccess();
            } catch (err) {
              setProblem(err instanceof Error ? err.message : 'Please try again.');
            }
          }}
          className="min-h-[48px] px-6 rounded-xl bg-brand hover:bg-brand-strong text-white font-semibold text-sm cursor-pointer"
        >
          Open my workspace
        </button>
        {problem && <p role="alert" className="text-sm text-down">{problem}</p>}
      </OnboardingShell>
    );
  }

  const owner = access.isOwner;
  return (
    <>
      <GlobalTooltip />
      {askSetup && <TradingSetupDialog onClose={() => setAskSetup(false)} onSaved={async () => { setAskSetup(false); await loadAccess(); }} />}
      <WorkspaceShell
        session={session}
        onLogout={handleLogout}
        isOwner={owner}
        seesHealth={access.seesHealth}
        isDark={isDark}
        onToggleTheme={() => setIsDark((d) => !d)}
        activeTab={activeTab}
        onSelectTab={(tab) => { setActiveTab(tab); checkSessionSoon(); }}
        status={(short) => (owner ? <OwnerStatus short={short} /> : <MemberStatus ownPrices={access.hasFullAccess} short={short} />)}
        homeTab={owner ? 'home' : access.hasFullAccess ? 'dashboard' : 'brokers'}
      >
        {problem && <p role="alert" className="mb-4 text-sm text-down">{problem}</p>}
        {!access.hasFullAccess && (
          <div role="note" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/40 bg-accent/10 px-4 py-3 text-sm">
            <span>{access.mayConnectBroker ? 'Connect your own broker account to see live prices.' : 'PIE Trader is in testing: the owner chooses who may connect a broker account.'}</span>
            {access.mayConnectBroker && activeTab !== 'brokers' && (
              <button type="button" onClick={() => setActiveTab('brokers')} className="min-h-[44px] rounded-lg bg-brand px-4 font-semibold text-white cursor-pointer">
                Connect a broker
              </button>
            )}
          </div>
        )}

        {activeTab === 'home' && owner && <Home go={setActiveTab} />}
        {activeTab === 'zones' && owner && <ZoneStructure />}
        {activeTab === 'cards' && owner && <CardBoard />}
        {activeTab === 'settings' && <Settings isDark={isDark} onToggleTheme={() => setIsDark((d) => !d)} go={setActiveTab} onSetupSaved={loadAccess} owner={owner} />}
        {activeTab === 'roadmap' && <Roadmap />}
        {activeTab === 'dashboard' && (owner ? <TradingDesk onSetupSaved={loadAccess} /> : <MemberDashboard live={access.hasFullAccess} />)}
        {activeTab === 'options' && (owner ? <OptionChain /> : <MemberOptionChain />)}
        {activeTab === 'intelligence' && (owner ? <MarketIntel /> : <MemberIntel />)}
        {activeTab === 'ai' && owner && <Intelligence />}
        {activeTab === 'trades' && owner && <TradeManagement />}
        {activeTab === 'research' && owner && <Research />}
        {activeTab === 'capital' && owner && <CapitalAndRisk onSetupSaved={loadAccess} />}
        {activeTab === 'brokers' && (
          <Page title="Brokers">
            {owner ? <AngelOnePanel onConnected={() => setActiveTab('dashboard')} /> : <BrokerConnections allowed={access.mayConnectBroker} />}
          </Page>
        )}
        {activeTab === 'performance' && <PerformancePage owner={owner} mayRead={access.mayConnectBroker} />}
        {activeTab === 'health' && access.seesHealth && <SystemHealthPage />}
        {activeTab === 'admin' && owner && <Page title="Admin"><People ownerEmail={session.email} /></Page>}
      </WorkspaceShell>
    </>
  );
}
