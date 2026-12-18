import React, { useState } from 'react';
import { LayoutDashboard, Layers, Globe2, ShieldAlert, Link2, Users, Sun, Moon, LogOut, Menu, X } from 'lucide-react';
import type { PrimaryWorkspaceTab, UserSession } from '../types/pie';

interface WorkspaceShellProps {
  session: UserSession;
  onLogout: () => void;
  isDark: boolean;
  onToggleTheme: () => void;
  activeTab: PrimaryWorkspaceTab;
  onSelectTab: (tab: PrimaryWorkspaceTab) => void;
  isOwner: boolean;
  /** Where a click on the logo leads. */
  homeTab: PrimaryWorkspaceTab;
  children: React.ReactNode;
}

const NAV: { id: PrimaryWorkspaceTab; label: string; mobileLabel: string; ownerOnly?: boolean; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'dashboard', label: 'Dashboard', mobileLabel: 'Dashboard', icon: LayoutDashboard },
  { id: 'options', label: 'Option Chain', mobileLabel: 'Options', icon: Layers },
  { id: 'intelligence', label: 'Market Intel', mobileLabel: 'Intel', icon: Globe2 },
  { id: 'capital', label: 'Capital & Risk', mobileLabel: 'Risk', ownerOnly: true, icon: ShieldAlert },
  { id: 'brokers', label: 'Brokers', mobileLabel: 'Brokers', icon: Link2 },
  { id: 'admin', label: 'Admin', mobileLabel: 'Admin', ownerOnly: true, icon: Users },
];

export const WorkspaceShell: React.FC<WorkspaceShellProps> = ({ session, onLogout, isDark, onToggleTheme, activeTab, onSelectTab, isOwner, homeTab, children }) => {
  const nav = NAV.filter((item) => isOwner || !item.ownerOnly);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const title = nav.find((item) => item.id === activeTab)?.label;

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 lg:sticky lg:top-0 lg:h-screen border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
        <button
          type="button"
          onClick={() => onSelectTab(homeTab)}
          aria-label="PIE Trader, go to your start page"
          className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3 text-left cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800/60"
        >
          <div className="w-8 h-8 rounded-lg bg-sky-600 dark:bg-sky-500 text-white font-display font-bold flex items-center justify-center text-sm">
            π
          </div>
          <span className="font-display font-bold text-base tracking-tight whitespace-nowrap">
            PIE Trader
          </span>
        </button>

        {/* Workspace Navigation */}
        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {nav.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`w-full min-h-[42px] px-3 py-2 rounded-lg flex items-center gap-3 text-sm transition-colors cursor-pointer ${
                  active
                    ? 'bg-slate-900 dark:bg-sky-500/15 text-white dark:text-sky-300 font-medium'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Account & Session Footer */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <div className="min-w-0">
              <div className="font-semibold text-slate-900 dark:text-white truncate">
                {session.displayName}
              </div>
              <div className="text-slate-500 dark:text-slate-400 truncate">
                {isOwner ? 'Owner' : 'Member'} · Paper trading
              </div>
            </div>
            <button
              type="button"
              onClick={onLogout}
              aria-label="Sign out"
              data-tip-title="Sign Out"
              data-tip="Sign out on this device."
              className="p-2 rounded-lg text-slate-500 hover:text-rose-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        <div role="status" className="bg-slate-200 px-4 py-2 text-center text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-200 sm:text-sm">
          Educational demo with paper trading. Not investment advice.
        </div>
        {/* Desktop Top Bar */}
        <header className="hidden lg:flex items-center justify-between gap-6 px-6 py-3 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur-md sticky top-0 z-30">
          <span className="font-display font-semibold text-sm">{title}</span>
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle color theme"
              data-tip-title="Theme Switch"
              data-tip="Dark or light."
              className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        {/* Mobile Compact Sticky Top Bar (52px height — respects 15% mobile sticky cap) */}
        <header className="lg:hidden sticky top-0 z-30 h-[52px] px-3.5 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur-md flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => onSelectTab(homeTab)}
              aria-label="PIE Trader, go to your start page"
              className="min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center shrink-0 cursor-pointer"
            >
              <span className="w-7 h-7 rounded-md bg-sky-600 text-white font-display font-bold flex items-center justify-center text-xs">π</span>
            </button>
            <span className="font-display font-semibold text-sm truncate">{title}</span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle theme"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => setMobileSheetOpen(true)}
              aria-label="Open workspace menu"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-700 dark:text-slate-200"
            >
              <Menu className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 pb-24 lg:pb-8 max-w-[1380px] w-full mx-auto">
          {children}
        </main>
      </div>

      {/* Mobile Fixed Bottom Tab Bar (56px height, ergonomic thumb-zone) */}
      <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-40 h-14 pb-safe bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-5">
        {nav.slice(0, 4).map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] transition-colors ${
                active
                  ? 'text-sky-600 dark:text-sky-400 font-semibold'
                  : 'text-slate-500 dark:text-slate-400'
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
            !nav.slice(0, 4).some((item) => item.id === activeTab)
              ? 'text-sky-600 dark:text-sky-400 font-semibold'
              : 'text-slate-500 dark:text-slate-400'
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
            className="w-full rounded-t-3xl bg-white dark:bg-[#111827] border-t border-slate-200 dark:border-slate-800 p-5 pb-8 space-y-4 max-h-[85vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto" />
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display font-bold text-base text-slate-900 dark:text-white">
                  {session.displayName}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Paper trading
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMobileSheetOpen(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* All Workspaces */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Pages</div>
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
                          ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300 font-semibold'
                          : 'bg-slate-50 dark:bg-[#0B1120] text-slate-700 dark:text-slate-300'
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
              <button
                type="button"
                onClick={onLogout}
                data-tip="Sign out of your active trading desk session."
                className="min-h-[46px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold flex items-center justify-center gap-2 text-slate-700 dark:text-slate-300"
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
