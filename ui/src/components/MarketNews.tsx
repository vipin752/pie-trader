import React, { useEffect, useState } from 'react';
import { pieApi, type MarketNews as News } from '../services/pieApiClient';

const REFRESH_MS = 5 * 60 * 1000;
const crore = (n: number) => `${n < 0 ? 'sold' : 'bought'} ₹${Math.abs(Math.round(n)).toLocaleString('en-IN')} crore`;
const tone = (n: number) => (n < 0 ? 'text-rose-700 dark:text-rose-300' : 'text-emerald-700 dark:text-emerald-300');
const day = (iso: string) => new Date(`${iso}T00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

/** FII and DII activity, and headlines that mention the big NIFTY stocks or the whole market. */
export const MarketNews: React.FC<{ given?: News }> = ({ given }) => {
  const [news, setNews] = useState<News | null>(given ?? null);
  const [error, setError] = useState('');
  const [all, setAll] = useState(false);

  useEffect(() => {
    if (given) return undefined;
    let active = true;
    const load = () =>
      pieApi.getMarketNews().then(
        (next) => {
          if (!active) return;
          setNews(next);
          setError('');
        },
        (err: Error) => active && setError(err.message)
      );
    void load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [given]);

  const shown = news?.headlines.filter((h) => all || h.about.length > 0).slice(0, 12) ?? [];
  const held = news?.positions[0];
  return (
    <section aria-labelledby="news-title" className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 space-y-4 text-sm">
      <div>
        <h2 id="news-title" className="font-display text-lg font-bold">News, FII and DII</h2>
        <p className="text-slate-600 dark:text-slate-300">FII and DII change a setup’s score. Headlines are only shown for now.</p>
      </div>
      {error && <p role="alert" className="text-rose-700 dark:text-rose-300">{error}</p>}
      {!error && !news && <p>Loading…</p>}
      {news && news.flows.length > 0 && (
        <table className="w-full max-w-lg text-left">
          <thead><tr><th className="py-1 font-medium">Day</th><th className="font-medium">FII</th><th className="font-medium">DII</th></tr></thead>
          <tbody>
            {news.flows.map((f) => (
              <tr key={f.day} className="border-t border-slate-200 dark:border-slate-800">
                <td className="py-1.5">{day(f.day)}</td><td className={tone(f.fii_cr)}>{crore(f.fii_cr)}</td><td className={tone(f.dii_cr)}>{crore(f.dii_cr)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {held && held.usual_pct != null && (
        <p>
          Of the index futures FII hold, {Math.round(held.long_pct)}% are bought ({day(held.day)}). Their usual share is {Math.round(held.usual_pct)}%, so they lean{' '}
          <strong>{held.long_pct > held.usual_pct ? 'up' : 'down'}</strong>.
        </p>
      )}
      {news && (
        <>
          <ul className="space-y-2">
            {shown.map((h) => (
              <li key={h.url}>
                <a href={h.url} target="_blank" rel="noopener noreferrer" className="font-medium underline">{h.title}</a>
                <span className="block text-xs text-slate-600 dark:text-slate-300">
                  {h.source}, {new Date(h.published_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                  {h.about.length > 0 && ` · about ${h.about.join(', ')}`}
                </span>
              </li>
            ))}
            {shown.length === 0 && <li>{news.headlines.length ? 'No headline about the big stocks or the whole market.' : 'No headlines yet. They are read every ten minutes.'}</li>}
          </ul>
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show every headline
          </label>
        </>
      )}
    </section>
  );
};
