import React from 'react';

const STEPS = ['Plan', 'Trader profile', 'Broker'];

/** The frame around the three steps between signing in and the workspace. */
export const OnboardingShell: React.FC<{
  step: 0 | 1 | 2;
  title: string;
  intro: string;
  onLogout: () => void;
  children: React.ReactNode;
}> = ({ step, title, intro, onLogout, children }) => (
  <div className="min-h-screen bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 px-4 sm:px-8 py-8">
    <div className="max-w-4xl mx-auto space-y-8">
      <header className="flex items-center justify-between gap-4">
        <span className="font-display font-bold text-lg">PIE Trader</span>
        <button type="button" onClick={onLogout} className="min-h-[44px] px-3 text-sm text-slate-600 dark:text-slate-300 cursor-pointer">
          Sign out
        </button>
      </header>
      <ol className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        {STEPS.map((name, i) => (
          <li
            key={name}
            aria-current={i === step ? 'step' : undefined}
            className={i === step ? 'font-semibold text-sky-600 dark:text-sky-400' : 'text-slate-500 dark:text-slate-400'}
          >
            {i + 1}. {name}
            {i < step && ' ✓'}
          </li>
        ))}
      </ol>
      <div className="space-y-2">
        <h1 className="font-display text-2xl sm:text-3xl font-bold">{title}</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">{intro}</p>
      </div>
      {children}
    </div>
  </div>
);
