import React from 'react';

const STEPS = ['Plan', 'Broker'];

/** The frame around the steps between signing in and the workspace. */
export const OnboardingShell: React.FC<{
  step: 0 | 1;
  title: string;
  intro: string;
  onLogout: () => void;
  children: React.ReactNode;
}> = ({ step, title, intro, onLogout, children }) => (
  <div className="min-h-screen bg-page text-ink px-4 sm:px-8 py-8">
    <div className="max-w-4xl mx-auto space-y-8">
      <header className="flex items-center justify-between gap-4">
        <span className="font-display font-bold text-lg">PIE Trader</span>
        <button type="button" onClick={onLogout} className="min-h-[44px] px-3 text-sm text-soft cursor-pointer">
          Sign out
        </button>
      </header>
      <ol className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        {STEPS.map((name, i) => (
          <li
            key={name}
            aria-current={i === step ? 'step' : undefined}
            className={i === step ? 'font-semibold text-accent' : 'text-soft'}
          >
            {i + 1}. {name}
            {i < step && ' ✓'}
          </li>
        ))}
      </ol>
      <div className="space-y-2">
        <h1 className="font-display text-2xl sm:text-3xl font-bold">{title}</h1>
        <p className="text-sm text-soft">{intro}</p>
      </div>
      {children}
    </div>
  </div>
);
