import React, { useCallback, useEffect, useState } from 'react';
import { pieApi, type BrokerStatus, type LivePrices, type SavedBrokerLogin } from '../services/pieApiClient';
import { OtpDialog } from './OtpDialog';
import { inputClass } from './RegisterForm';

const REFRESH_MS = 5_000;

/** The owner's own Angel One connection. Prices only, no orders. */
export const AngelOnePanel: React.FC<{ onConnected?: () => Promise<void> | void }> = ({ onConnected }) => {
  const [status, setStatus] = useState<BrokerStatus | null>(null);
  const [live, setLive] = useState<LivePrices | null>(null);
  const [login, setLogin] = useState<SavedBrokerLogin | null>(null);
  const [editing, setEditing] = useState(false);
  const [askCode, setAskCode] = useState(false);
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
  // Asked again, because Angel One can end the login at any time.
  useEffect(() => {
    void loadStatus();
    const timer = window.setInterval(() => void loadStatus(), 30_000);
    return () => window.clearInterval(timer);
  }, [loadStatus]);
  useEffect(() => void pieApi.getSavedLogin().then(setLogin).catch(() => undefined), []);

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

  return (
    <section className="card p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-base font-bold text-ink">Your Angel One account</h2>
        <span
          className={`text-xs font-semibold ${connected ? 'text-up' : 'text-soft'}`}
        >
          {connected ? `Connected${status?.clientId ? ` · ${status.clientId}` : ''}` : 'Not connected'}
        </span>
      </div>
      {error && (
        <p role="alert" className="text-xs text-down">
          {error}{' '}
          {!status && (
            <button type="button" onClick={() => void loadStatus()} className="underline cursor-pointer">
              Check again
            </button>
          )}
        </p>
      )}
      {login && (editing || !login.saved) && (
        <LoginDetails
          saved={login}
          onSaved={(next) => {
            setLogin(next);
            setEditing(false);
          }}
        />
      )}
      {login?.saved && !editing && (
        <p className="text-sm">
          Saved: client code {login.clientCode}, PIN ••••{login.hasApiKey ? ', API key ••••' : ', API key from the server settings'}{' '}
          <button type="button" onClick={() => setEditing(true)} className="min-h-[44px] px-2 underline cursor-pointer">Change</button>
          <button type="button" onClick={() => void pieApi.forgetBrokerLogin().then(setLogin).catch((err: Error) => setError(err.message))} className="min-h-[44px] px-2 underline cursor-pointer">Delete</button>
        </p>
      )}
      {status && !connected && status.endedAt !== null && (
        <p role="alert" className="text-sm text-warn">Angel One ended your login at {new Date(status.endedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}. Connect again with a new code.</p>
      )}
      {status && (
        <button type="button" onClick={() => setAskCode(true)} className={`min-h-[44px] px-5 rounded-lg text-sm font-semibold cursor-pointer ${connected ? 'border border-edge hover:bg-raised' : 'bg-brand hover:bg-brand-strong text-white'}`}>
          {connected ? 'Connect again' : 'Connect Angel One'}
        </button>
      )}
      {askCode && (
        <OtpDialog
          title="Connect Angel One"
          label="6-digit code from your authenticator app"
          action="Connect"
          onClose={() => setAskCode(false)}
          onSubmit={async (code) => {
            await pieApi.connectBroker(code);
            setAskCode(false);
            await loadStatus();
            await onConnected?.();
          }}
        />
      )}
      {live && (
        <>
          <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {live.prices.map(({ index, price }) => (
              <div key={index} className="rounded-lg border border-line p-3">
                <dt className="text-xs text-soft">{index}</dt>
                <dd className="font-mono text-lg font-semibold tabular-nums text-ink">
                  {price === null ? 'No price' : price.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-soft">
            Last traded price from Angel One, checked at {new Date(live.fetchedAt).toLocaleTimeString('en-IN')}. After
            15:30 this is the closing price. Only you can see it.
          </p>
        </>
      )}
    </section>
  );
};

const LoginDetails: React.FC<{ saved: SavedBrokerLogin; onSaved: (next: SavedBrokerLogin) => void }> = ({ saved, onSaved }) => {
  const [form, setForm] = useState({ clientCode: '', pin: '', apiKey: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      onSaved(await pieApi.saveBrokerLogin(form));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The details could not be saved.');
      setBusy(false);
    }
  };
  const field = (key: keyof typeof form, label: string, props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <label className="block text-sm space-y-1.5">
      <span>{label}</span>
      <input {...props} value={form[key]} onChange={(e) => setForm((prev) => ({ ...prev, [key]: e.target.value }))} className={inputClass} />
    </label>
  );

  return (
    <form onSubmit={submit} className="space-y-3">
      <p className="text-sm">Encrypted in your browser and stored encrypted. The 6-digit code is asked each time and never stored.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {field('clientCode', 'Client code', { required: true, autoComplete: 'off', placeholder: saved.clientCode || 'A123456' })}
        {field('pin', 'PIN', { required: true, type: 'password', inputMode: 'numeric', autoComplete: 'off', maxLength: 6 })}
        {field('apiKey', saved.hasApiKey ? 'SmartAPI key (empty keeps the saved one)' : 'SmartAPI key (optional)', { type: 'password', autoComplete: 'off' })}
      </div>
      {error && <p role="alert" className="text-sm text-down">{error}</p>}
      <button type="submit" disabled={busy} className="min-h-[44px] px-5 rounded-lg border border-edge text-sm font-semibold cursor-pointer disabled:opacity-60">
        {busy ? 'Saving…' : 'Save securely'}
      </button>
    </form>
  );
};
