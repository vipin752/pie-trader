import React, { useCallback, useEffect, useState } from 'react';
import { pieApi, type LivePrices } from '../services/pieApiClient';

const REFRESH_MS = 5_000;

/** The owner's own Angel One connection. Prices only, no orders. */
export const AngelOnePanel: React.FC = () => {
  const [status, setStatus] = useState<{ connected: boolean; clientId: string } | null>(null);
  const [live, setLive] = useState<LivePrices | null>(null);
  const [totp, setTotp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await pieApi.getBrokerStatus());
      setError('');
    } catch (err) {
      setStatus(null);
      setError(err instanceof Error ? err.message : 'The broker status is not available.');
    }
  }, []);
  useEffect(() => void loadStatus(), [loadStatus]);

  const connected = status?.connected === true;
  useEffect(() => {
    if (!connected) {
      setLive(null);
      return undefined;
    }
    let active = true;
    let timer = 0;
    // The next request waits for the last one, so slow answers cannot pile up.
    const tick = async () => {
      try {
        const next = await pieApi.getLivePrices();
        if (active) {
          setLive(next);
          setError('');
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Live prices are not available.');
      }
      if (active) timer = window.setTimeout(tick, REFRESH_MS);
    };
    void tick();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [connected]);

  const connect = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await pieApi.connectBroker(totp);
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Angel One did not accept the code.');
    } finally {
      setTotp('');
      setBusy(false);
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">Your Angel One account</h2>
        <span
          className={`text-xs font-semibold ${connected ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'}`}
        >
          {connected ? `Connected${status?.clientId ? ` · ${status.clientId}` : ''}` : 'Not connected'}
        </span>
      </div>
      {error && (
        <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">
          {error}{' '}
          {!status && (
            <button type="button" onClick={() => void loadStatus()} className="underline cursor-pointer">
              Check again
            </button>
          )}
        </p>
      )}
      {status && !connected && (
        <form onSubmit={connect} className="flex flex-wrap items-end gap-3">
          <label className="text-xs font-medium text-slate-600 dark:text-slate-300 space-y-1.5">
            <span className="block">6-digit code from your authenticator app</span>
            <input
              value={totp}
              onChange={(e) => setTotp(e.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              className="min-h-[44px] w-40 px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] text-sm font-mono text-slate-900 dark:text-white"
            />
          </label>
          <button
            type="submit"
            disabled={busy || totp.length !== 6}
            className="min-h-[44px] px-5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
          >
            {busy ? 'Connecting...' : 'Connect'}
          </button>
        </form>
      )}
      {live && (
        <>
          <dl className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {live.prices.map(({ index, price }) => (
              <div key={index} className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                <dt className="text-xs text-slate-500 dark:text-slate-400">{index}</dt>
                <dd className="font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
                  {price === null ? 'No price' : price.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Last traded price from Angel One, checked at {new Date(live.fetchedAt).toLocaleTimeString('en-IN')}. After
            15:30 this is the closing price. Only you can see it, and no orders can be placed here.
          </p>
        </>
      )}
    </section>
  );
};
