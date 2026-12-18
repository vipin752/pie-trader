import React, { useRef } from 'react';

/** The parts every page is built from, so that they all look the same. */

export const Page: React.FC<{ title: string; aside?: React.ReactNode; children: React.ReactNode }> = ({ title, aside, children }) => (
  <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
      <h1 className="text-xl font-bold">{title}</h1>
      {aside && <div className="text-sm text-soft">{aside}</div>}
    </div>
    {children}
  </div>
);

export const Card: React.FC<{ id: string; title: string; aside?: React.ReactNode; className?: string; children: React.ReactNode }> = ({ id, title, aside, className = '', children }) => (
  <section aria-labelledby={id} className={`card space-y-4 p-4 text-sm sm:p-5 ${className}`}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id={id} className="text-base font-bold">{title}</h2>
      {aside}
    </div>
    {children}
  </section>
);

export type Tone = 'up' | 'down' | 'warn' | 'accent' | 'soft';
const TEXT: Record<Tone, string> = { up: 'text-up', down: 'text-down', warn: 'text-warn', accent: 'text-accent', soft: 'text-soft' };

/** A state in words. The colour only repeats it. */
export const Chip: React.FC<{ tone: Tone; title?: string; children: React.ReactNode }> = ({ tone, title, children }) => (
  <span className={`chip ${TEXT[tone]}`} title={title}>{children}</span>
);

/** One figure with its name. */
export const Stat: React.FC<{ label: string; tone?: string; note?: React.ReactNode; boxed?: boolean; children: React.ReactNode }> = ({ label, tone = '', note, boxed = false, children }) => (
  <div className={`min-w-0 ${boxed ? 'card px-4 py-3' : ''}`}>
    <dt className="text-xs text-soft">{label}</dt>
    <dd className={`${typeof children === 'string' && !/\d/.test(children) ? '' : 'num'} mt-0.5 text-base font-semibold ${tone}`}>{children}</dd>
    {note && <dd className="text-xs text-soft">{note}</dd>}
  </div>
);

/** Tabs inside a page. Arrow keys move between them. */
export function Tabs<T extends string>({ label, tabs, active, onSelect, children }: {
  label: string; tabs: { id: T; name: string; count?: number }[]; active: T; onSelect: (id: T) => void; children: React.ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const move = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (tabs.findIndex((t) => t.id === active) + step + tabs.length) % tabs.length;
    onSelect(tabs[next].id);
    (list.current?.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="space-y-4">
      <div ref={list} role="tablist" aria-label={label} onKeyDown={move} className="flex flex-wrap gap-2">
        {tabs.map(({ id, name, count }) => (
          <button key={id} id={`tab-${id}`} type="button" role="tab" aria-selected={active === id} aria-controls={`panel-${id}`} tabIndex={active === id ? 0 : -1} onClick={() => onSelect(id)}
            className={`min-h-[44px] rounded-lg border px-4 text-sm font-semibold cursor-pointer ${active === id ? 'border-accent bg-brand text-white' : 'border-line bg-panel text-soft hover:bg-raised hover:text-ink'}`}>
            {name}{count !== undefined && ` (${count})`}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${active}`} aria-labelledby={`tab-${active}`} className="space-y-5">{children}</div>
    </div>
  );
}
