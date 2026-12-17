import React, { useEffect, useState } from 'react';
import { Dialog } from './Dialog';
import { inputClass } from './RegisterForm';

/** The one pop-up for every 6-digit code: the broker's authenticator code and codes sent by email. */
export const OtpDialog: React.FC<{
  title: string;
  label: string;
  action: string;
  /** Seconds the code works for; left out when the code comes from an authenticator app. */
  expiresIn?: number;
  /** Throws to show its message and ask again. */
  onSubmit: (code: string) => Promise<void>;
  onClose: () => void;
  children?: React.ReactNode;
}> = ({ title, label, action, expiresIn, onSubmit, onClose, children }) => {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(expiresIn ?? 0);

  useEffect(() => {
    if (expiresIn === undefined) return undefined;
    const end = Date.now() + expiresIn * 1000;
    const timer = window.setInterval(() => setLeft(Math.max(0, Math.round((end - Date.now()) / 1000))), 500);
    return () => window.clearInterval(timer);
  }, [expiresIn]);
  const late = expiresIn !== undefined && left === 0;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSubmit(code);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That code did not work.');
      setCode('');
      setBusy(false);
    }
  };

  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4 text-sm">
        {children}
        <label className="block space-y-1.5">
          <span>{label}</span>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            required
            placeholder="6 digits"
            className={`${inputClass} tracking-[0.4em] text-lg`}
          />
        </label>
        {expiresIn !== undefined && (
          <p role="timer" className="text-xs">
            {late ? 'This code no longer works. Close this and start again.' : `This code works for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}.`}
          </p>
        )}
        {error && <p role="alert" className="text-rose-700 dark:text-rose-300">{error}</p>}
        <button
          type="submit"
          disabled={busy || late || code.length !== 6}
          className="w-full min-h-[48px] rounded-xl bg-sky-700 hover:bg-sky-600 text-white font-semibold cursor-pointer disabled:opacity-60 disabled:cursor-default"
        >
          {busy ? 'Checking…' : action}
        </button>
      </form>
    </Dialog>
  );
};
