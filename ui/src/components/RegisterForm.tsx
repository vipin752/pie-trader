import React, { useState } from 'react';
import { pieApi } from '../services/pieApiClient';

const inputClass =
  'w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500';

/** Creates a PIE Trader account. The emailed link then verifies the address. */
export const RegisterForm: React.FC<{ onSignIn: () => void }> = ({ onSignIn }) => {
  const [form, setForm] = useState({ name: '', email: '', mobile: '', password: '', acceptTerms: false });
  const [error, setError] = useState('');
  const [sentMessage, setSentMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  if (sentMessage) {
    return (
      <div role="status" className="space-y-4 text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
        <p className="font-semibold">Almost done, {form.name.trim().split(' ')[0]}.</p>
        <p>{sentMessage}</p>
        <button
          type="button"
          onClick={onSignIn}
          className="w-full min-h-[44px] rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold cursor-pointer"
        >
          Back to sign in
        </button>
      </div>
    );
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      setSentMessage((await pieApi.createAccount(form)).message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const field = (key: 'name' | 'email' | 'mobile' | 'password', label: string, props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 space-y-1.5">
      <span>{label}</span>
      <input
        {...props}
        required
        value={form[key]}
        onChange={(e) => setForm((prev) => ({ ...prev, [key]: e.target.value }))}
        className={inputClass}
      />
    </label>
  );

  return (
    <form onSubmit={submit} className="space-y-4">
      {field('name', 'Full name', { autoComplete: 'name', maxLength: 80 })}
      {field('email', 'Email', { type: 'email', autoComplete: 'email' })}
      {field('mobile', 'Mobile number', { type: 'tel', autoComplete: 'tel-national', placeholder: '10-digit number' })}
      {field('password', 'Password', {
        type: showPassword ? 'text' : 'password',
        autoComplete: 'new-password',
        minLength: 12,
        maxLength: 128,
        placeholder: 'At least 12 characters',
      })}
      <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
        <input type="checkbox" checked={showPassword} onChange={(e) => setShowPassword(e.target.checked)} />
        <span>Show password</span>
      </label>
      <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed cursor-pointer">
        <input
          type="checkbox"
          required
          checked={form.acceptTerms}
          onChange={(e) => setForm((prev) => ({ ...prev, acceptTerms: e.target.checked }))}
          className="mt-0.5"
        />
        <span>
          I accept the terms and the privacy notice. PIE Trader is an educational demo: it is not investment advice and
          places no real orders.
        </span>
      </label>
      <details className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
        <summary className="cursor-pointer font-medium">Read the terms and privacy notice</summary>
        <p className="pt-2">
          We store your name, email and mobile number to run your account, along with your profile and activity in PIE
          Trader. If you connect a broker, its access token is stored encrypted and used only to read prices and your
          client ID. We do not see your broker PIN. Use PIE Trader for learning; trading options can lose all the money
          you put in.
        </p>
      </details>
      {error && (
        <p role="alert" className="text-xs text-rose-600 dark:text-rose-400 font-medium">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={busy}
        className="w-full min-h-[48px] rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold text-sm cursor-pointer disabled:opacity-60"
      >
        {busy ? 'Creating your account...' : 'Create account'}
      </button>
    </form>
  );
};
