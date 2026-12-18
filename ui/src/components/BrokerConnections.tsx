import React, { useCallback, useEffect, useState } from 'react';
import { pieApi, type BrokerOverview, type MarketPrices } from '../services/pieApiClient';

const REFRESH_MS = 5_000;
const STATUS = { connected: 'Connected', expired: 'Ended, connect again', 'feed-problem': 'Price problem' } as const;
const RETURN_MESSAGES: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Your broker account is connected.' },
  failed: { ok: false, text: 'The broker account was not connected. Try again with a fresh TOTP code, and finish within 10 minutes.' },
  'not-allowed': { ok: false, text: 'Broker accounts are open to chosen testers only for now.' },
  unavailable: { ok: false, text: 'Angel One connections are not set up on this server yet.' },
};

const card = 'rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-900 dark:text-slate-100 p-5';

/** Connect broker accounts, choose which one supplies each index, see prices. */
export const BrokerConnections: React.FC<{ allowed: boolean }> = ({ allowed }) => {
  const [returned] = useState(() => RETURN_MESSAGES[new URLSearchParams(window.location.search).get('broker') ?? ''] ?? null);
  const [overview, setOverview] = useState<BrokerOverview | null>(null);
  const [market, setMarket] = useState<MarketPrices | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      setOverview(await pieApi.getBrokers());
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Broker accounts could not be loaded.');
    }
  }, []);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('broker')) window.history.replaceState(null, '', window.location.pathname);
    void load();
  }, [load]);

  const hasLive = allowed && (overview?.connections.some((c) => c.status !== 'expired') ?? false);
  useEffect(() => {
    if (!hasLive) {
      setMarket(null);
      return undefined;
    }
    let active = true;
    let timer = 0;
    // The next request waits for the last one, so slow answers cannot pile up.
    const tick = async () => {
      try {
        const next = await pieApi.getMarketPrices();
        if (!active) return;
        setMarket(next);
        // A missing price may mean the broker ended the session.
        if (next.prices.some((p) => p.source && p.price === null)) await load();
      } catch {
        if (active) setMarket(null);
      }
      if (active) timer = window.setTimeout(tick, REFRESH_MS);
    };
    void tick();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [hasLive, load]);

  const act = async (id: string, action: () => Promise<BrokerOverview>) => {
    setBusy(id);
    setError('');
    try {
      setOverview(await action());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
    } finally {
      setBusy('');
    }
  };

  if (!overview) return <p className="text-sm text-slate-500">{error || 'Loading broker accounts...'}</p>;

  return (
    <div className="space-y-5">
      {returned && (
        <p role="status" className={`text-sm font-semibold ${returned.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
          {returned.text}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">
          {error}
        </p>
      )}
      {!allowed && (
        <p role="note" className="rounded-xl border border-sky-500/40 bg-sky-500/10 px-4 py-3 text-sm">
          PIE Trader is in testing, so connecting a broker account is open to chosen testers only. Ask the owner to allow you. You can look at everything else meanwhile.
        </p>
      )}
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Any API fee is charged by your broker and paid by you. Fees were checked in December 2026 and can change.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {overview.providers.map((provider) => (
          <section key={provider.id} className={`${card} flex flex-col gap-3`}>
            <h3 className="font-display font-bold">{provider.name}</h3>
            <p className="text-xs text-slate-600 dark:text-slate-300">Broker's API fee: {provider.apiFee}</p>
            {provider.status === 'planned' ? (
              <p className="text-sm text-slate-500 dark:text-slate-400">Planned</p>
            ) : (
              <>
                <ul className="text-sm text-slate-600 dark:text-slate-300 list-disc pl-4 flex-1">
                  {provider.can.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                  <li>PIE Trader does not place orders</li>
                </ul>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">{provider.signIn}</p>
                {!allowed ? null : provider.status === 'ready' ? (
                  <a
                    href={`/api/brokers/${provider.id}/connect`}
                    className="min-h-[44px] px-5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-sm font-semibold inline-flex items-center justify-center"
                  >
                    {overview.connections.some((c) => c.provider === provider.id) ? 'Connect again or add another' : `Sign in at ${provider.name}`}
                  </a>
                ) : (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Not set up on this server yet: it needs ANGEL_PUBLISHER_API_KEY and PIE_VAULT_KEY in ui/.env.
                  </p>
                )}
              </>
            )}
          </section>
        ))}
      </div>
      {overview.connections.length > 0 && (
        <section className={`${card} space-y-3`}>
          <h3 className="font-display font-bold">Connected accounts</h3>
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {overview.connections.map((c) => (
              <li key={c.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-sm">
                <span>
                  <strong>{overview.providers.find((p) => p.id === c.provider)?.name}</strong> {c.accountId}
                  <span className="block text-xs text-slate-500 dark:text-slate-400">
                    {STATUS[c.status]}
                    {c.status !== 'expired' && ` · until ${new Date(c.expiresAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`}
                  </span>
                </span>
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => act(c.id, () => pieApi.disconnectBroker(c.id))}
                  className="min-h-[44px] px-4 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer disabled:opacity-50"
                >
                  {busy === c.id ? 'Disconnecting...' : 'Disconnect'}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {market && (
        <section className={`${card} space-y-3`}>
          <h3 className="font-display font-bold">Live index prices</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="text-xs text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-2 pr-4 font-medium">Index</th>
                  <th className="py-2 pr-4 font-medium">Last price</th>
                  <th className="py-2 pr-4 font-medium">Checked</th>
                  <th className="py-2 font-medium">Source</th>
                </tr>
              </thead>
              <tbody>
                {market.prices.map((row) => (
                  <tr key={row.index} className="border-t border-slate-200 dark:border-slate-800">
                    <td className="py-2 pr-4">{row.index}</td>
                    <td className="py-2 pr-4 font-mono tabular-nums font-semibold">
                      {row.price === null ? 'No price' : row.price.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </td>
                    <td className="py-2 pr-4 font-mono text-xs">
                      {row.fetchedAt === null ? '-' : new Date(row.fetchedAt).toLocaleTimeString('en-IN')}
                    </td>
                    <td className="py-2">
                      <select
                        aria-label={`Price source for ${row.index}`}
                        value={overview.dataSources[row.index] ?? ''}
                        onChange={(e) => act(row.index, () => pieApi.chooseDataSource(row.index, e.target.value))}
                        className="min-h-[44px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
                      >
                        <option value="" disabled>
                          None
                        </option>
                        {overview.connections.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.accountId}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            From your own broker account. After market hours this is the closing price.
          </p>
        </section>
      )}
    </div>
  );
};
