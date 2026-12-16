import React, { useEffect, useState } from 'react';
import { pieApi, type VerificationState } from '../services/pieApiClient';
import { inputClass } from './RegisterForm';

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** Asks for the 6-digit code that was emailed. Without it nobody reaches the dashboard. */
export const VerifyEmail: React.FC<{ initial: VerificationState; onVerified: () => void; onStartAgain: () => void }> = ({
  initial,
  onVerified,
  onStartAgain,
}) => {
  const [state, setState] = useState({ ...initial, at: Date.now() });
  const [now, setNow] = useState(Date.now());
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const passed = Math.max(0, Math.floor((now - state.at) / 1000));
  const expiresIn = Math.max(0, state.codeExpiresIn - passed);
  const resendIn = Math.max(0, state.resendIn - passed);

  const run = async (action: () => Promise<void>) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
      setCode('');
      if ((err as { needsNewCode?: boolean }).needsNewCode) setState((prev) => ({ ...prev, codeExpiresIn: 0 }));
    } finally {
      setBusy(false);
    }
  };

  const verify = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await pieApi.verifyEmail(code);
      onVerified();
    });
  };

  const resend = () =>
    void run(async () => {
      const next = await pieApi.resendCode();
      setState({ ...next, at: Date.now() });
      setNow(Date.now());
      setCode('');
      setNotice('A new code is on its way. Earlier codes no longer work.');
    });

  return (
    <form onSubmit={verify} className="space-y-4 text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
      <p>
        We sent a 6-digit code to <strong className="break-all">{state.email}</strong>. If you do not see it, look in your spam folder.
      </p>
      <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 space-y-1.5">
        <span>Code from the email</span>
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          required
          pattern="\d{6}"
          placeholder="6 digits"
          className={`${inputClass} tracking-[0.4em] text-lg`}
        />
      </label>
      <p role="timer" className="text-xs">
        {expiresIn > 0 ? `This code works for ${clock(expiresIn)}.` : 'This code no longer works. Ask for a new one.'}
      </p>
      {error && (
        <p role="alert" className="text-xs text-rose-600 dark:text-rose-400 font-medium">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
          {notice}
        </p>
      )}
      <button
        type="submit"
        disabled={busy || code.length !== 6 || expiresIn === 0}
        className="w-full min-h-[48px] rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold text-sm cursor-pointer disabled:opacity-60 disabled:cursor-default"
      >
        Verify email
      </button>
      <button
        type="button"
        onClick={resend}
        disabled={busy || resendIn > 0}
        className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer disabled:opacity-60 disabled:cursor-default"
      >
        {resendIn > 0 ? `Resend code in ${resendIn}s` : 'Resend code'}
      </button>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        Three wrong codes cancel the code. An account that is not verified within 24 hours is suspended.
      </p>
      <button type="button" onClick={onStartAgain} className="min-h-[44px] text-xs underline cursor-pointer">
        Use a different email
      </button>
    </form>
  );
};
