import React, { useEffect, useState } from 'react';
import { Activity, BarChart3, ChartCandlestick, House, Map, SlidersHorizontal, WalletCards, BrainCircuit, LayoutDashboard, Layers, Globe2, History, ListChecks, PanelLeftClose, PanelLeftOpen, ShieldAlert, Link2, Users, Sun, Moon, LogOut, Menu, X } from 'lucide-react';
import type { PrimaryWorkspaceTab, UserSession } from '../types/pie';

interface WorkspaceShellProps {
  session: UserSession;
  onLogout: () => void;
  isDark: boolean;
  onToggleTheme: () => void;
  activeTab: PrimaryWorkspaceTab;
  onSelectTab: (tab: PrimaryWorkspaceTab) => void;
  isOwner: boolean;
  seesHealth: boolean;
  /** Where a click on the logo leads. */
  homeTab: PrimaryWorkspaceTab;
  /** Market, paper and order state; `short` for the phone's narrow bar. */
  status: (short: boolean) => React.ReactNode;
  children: React.ReactNode;
}

/** Owner and members share the list; `ownerOnly` pages are refused by the server as well. */
export const NAV: { id: PrimaryWorkspaceTab; label: string; mobileLabel: string; ownerOnly?: boolean; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'home', label: 'Home', mobileLabel: 'Home', ownerOnly: true, icon: House },
  { id: 'dashboard', label: 'Trading Desk', mobileLabel: 'Desk', icon: LayoutDashboard },
  { id: 'cards', label: 'Trade Cards', mobileLabel: 'Cards', ownerOnly: true, icon: WalletCards },
  { id: 'trades', label: 'Trade Management', mobileLabel: 'Trades', ownerOnly: true, icon: ListChecks },
  { id: 'intelligence', label: 'Market Intelligence', mobileLabel: 'Market', icon: Globe2 },
  { id: 'zones', label: 'Zone & Structure', mobileLabel: 'Zones', ownerOnly: true, icon: ChartCandlestick },
  { id: 'options', label: 'Option Intelligence', mobileLabel: 'Options', icon: Layers },
  { id: 'research', label: 'Research & Replay', mobileLabel: 'Research', ownerOnly: true, icon: History },
  { id: 'performance', label: 'Performance', mobileLabel: 'Results', icon: BarChart3 },
  { id: 'capital', label: 'Risk & Capital', mobileLabel: 'Risk', ownerOnly: true, icon: ShieldAlert },
  { id: 'ai', label: 'PIE Intelligence', mobileLabel: 'PIE AI', ownerOnly: true, icon: BrainCircuit },
  { id: 'brokers', label: 'Brokers', mobileLabel: 'Brokers', icon: Link2 },
  { id: 'settings', label: 'Settings', mobileLabel: 'Settings', icon: SlidersHorizontal },
  { id: 'health', label: 'System health', mobileLabel: 'Health', icon: Activity },
  { id: 'admin', label: 'Admin', mobileLabel: 'Admin', ownerOnly: true, icon: Users },
  { id: 'roadmap', label: 'Modules', mobileLabel: 'Modules', icon: Map },
];

const FOLDED_KEY = 'pie_menu_folded';
function wasFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED_KEY) === '1';
  } catch {
    return false;
  }
}

const Mark: React.FC = () => <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand text-base font-bold text-white">π</span>;

export const WorkspaceShell: React.FC<WorkspaceShellProps> = ({ session, onLogout, isDark, onToggleTheme, activeTab, onSelectTab, isOwner, seesHealth, homeTab, status, children }) => {
  const nav = NAV.filter((item) => (isOwner || !item.ownerOnly) && (item.id !== 'health' || seesHealth));
  // Four places in the phone's bar; the rest is under More.
  const bar = nav.slice(0, 4);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [folded, setFolded] = useState(wasFolded);
  useEffect(() => {
    try {
      localStorage.setItem(FOLDED_KEY, folded ? '1' : '0');
    } catch {
      // Only the choice is lost.
    }
  }, [folded]);
  const title = nav.find((item) => item.id === activeTab)?.label;

  return (
    <div className="flex min-h-screen flex-col bg-page text-ink lg:flex-row">
      {/* The menu has its own scroll, so it stays in view beside a long page. */}
      <aside className={`hidden border-r border-line bg-rail lg:sticky lg:top-0 lg:flex lg:h-screen lg:shrink-0 lg:flex-col ${folded ? 'lg:w-[72px]' : 'lg:w-60'}`}>
        <button
          type="button"
          onClick={() => onSelectTab(homeTab)}
          aria-label="PIE Trader, go to your start page"
          className={`flex h-[60px] shrink-0 items-center gap-3 border-b border-line text-left cursor-pointer hover:bg-raised ${folded ? 'justify-center' : 'px-4'}`}
        >
          <Mark />
          {!folded && <span className="whitespace-nowrap text-base font-bold">PIE Trader</span>}
        </button>

        <nav aria-label="Pages" className="flex-1 space-y-1 overflow-y-auto p-3">
          {nav.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              aria-current={activeTab === id ? 'page' : undefined}
              aria-label={label}
              title={folded ? label : undefined}
              className={`flex min-h-[40px] w-full items-center gap-3 rounded-lg px-3 text-sm cursor-pointer ${folded ? 'justify-center' : ''} ${
                activeTab === id ? 'bg-raised font-semibold text-accent shadow-[inset_3px_0_0_var(--pie-accent)]' : 'text-soft hover:bg-raised hover:text-ink'
              }`}
            >
              <Icon className="h-[18px] w-[18px] shrink-0" />
              {!folded && <span className="truncate">{label}</span>}
            </button>
          ))}
        </nav>

        <div className={`flex shrink-0 items-center gap-2 border-t border-line p-3 text-xs ${folded ? 'flex-col' : ''}`}>
          {!folded && (
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">{session.displayName}</div>
              <div className="truncate text-soft">{isOwner ? 'Owner' : 'Member'}</div>
            </div>
          )}
          <button type="button" onClick={() => setFolded((f) => !f)} aria-label={folded ? 'Open the menu' : 'Fold the menu'} title={folded ? 'Open the menu' : 'Fold the menu'} className="rounded-lg p-2.5 text-soft cursor-pointer hover:bg-raised hover:text-ink">
            {folded ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </button>
          <button type="button" onClick={onLogout} aria-label="Sign out" title="Sign out" className="rounded-lg p-2.5 text-soft cursor-pointer hover:bg-raised hover:text-down">
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 hidden h-[60px] items-center justify-between gap-6 border-b border-line bg-rail px-6 lg:flex">
          <span className="text-base font-semibold">{title}</span>
          <div className="flex shrink-0 items-center gap-2">
            {status(false)}
            <button type="button" onClick={onToggleTheme} aria-label={isDark ? 'Use light colours' : 'Use dark colours'} title={isDark ? 'Light colours' : 'Dark colours'} className="ml-2 rounded-lg border border-line p-2.5 text-soft cursor-pointer hover:bg-raised hover:text-ink">
              {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </header>

        {/* Mobile Compact Sticky Top Bar (52px height — respects 15% mobile sticky cap) */}
        <header className="lg:hidden sticky top-0 z-30 h-[52px] px-3.5 border-b border-line bg-rail/95 backdrop-blur-md flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => onSelectTab(homeTab)}
              aria-label="PIE Trader, go to your start page"
              className="min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center shrink-0 cursor-pointer"
            >
              <span className="w-7 h-7 rounded-md bg-brand text-white font-display font-bold flex items-center justify-center text-xs">π</span>
            </button>
            <span className="hidden truncate text-sm font-semibold sm:inline">{title}</span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {status(true)}
            <button
              type="button"
              onClick={() => setMobileSheetOpen(true)}
              aria-label="Open workspace menu"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-soft"
            >
              <Menu className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="mx-auto w-full max-w-[1440px] flex-1 p-4 sm:p-6">{children}</main>
        <footer className="px-4 pb-24 pt-2 text-center text-xs text-soft lg:pb-5">Educational demo with paper trading. Not investment advice. Neelkanth Trading, pietrader.in</footer>
      </div>

      {/* Mobile Fixed Bottom Tab Bar (56px height, ergonomic thumb-zone) */}
      <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-40 h-14 pb-safe bg-rail/95 backdrop-blur-md border-t border-line grid grid-cols-5">
        {bar.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] transition-colors ${
                active
                  ? 'text-accent font-semibold'
                  : 'text-soft'
              }`}
            >
              <Icon className="w-[18px] h-[18px]" />
              <span className="text-[10px] leading-none">{item.mobileLabel}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setMobileSheetOpen(true)}
          className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] transition-colors ${
            !bar.some((item) => item.id === activeTab)
              ? 'text-accent font-semibold'
              : 'text-soft'
          }`}
        >
          <Menu className="w-[18px] h-[18px]" />
          <span className="text-[10px] leading-none">More</span>
        </button>
      </nav>

      {mobileSheetOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end"
          onClick={() => setMobileSheetOpen(false)}
        >
          <div
            className="w-full rounded-t-3xl bg-panel border-t border-line p-5 pb-8 space-y-4 max-h-[85vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 bg-edge rounded-full mx-auto" />
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display font-bold text-base text-ink">
                  {session.displayName}
                </h3>
                <p className="text-xs text-soft">
                  Paper trading
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMobileSheetOpen(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-soft"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* All Workspaces */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-soft">Pages</div>
              <div className="grid grid-cols-1 gap-1.5">
                {nav.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onSelectTab(item.id);
                        setMobileSheetOpen(false);
                      }}
                      className={`min-h-[46px] px-3.5 rounded-xl flex items-center gap-3 text-sm text-left ${
                        activeTab === item.id
                          ? 'bg-accent/15 text-accent font-semibold'
                          : 'bg-page text-soft'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-2">
              <button type="button" onClick={onToggleTheme} className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-line px-3 text-xs font-semibold text-soft">
                {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                <span>{isDark ? 'Light colours' : 'Dark colours'}</span>
              </button>
              <button
                type="button"
                onClick={onLogout}
                data-tip="Sign out of your active trading desk session."
                className="min-h-[46px] px-3 well text-xs font-semibold flex items-center justify-center gap-2 text-soft"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
