import React, { useEffect, useState } from 'react';
import { CheckCircle2, Moon, ShieldCheck, Sun } from 'lucide-react';
import { pieApi, type VerificationState } from '../services/pieApiClient';
import type { SignedOut } from '../services/sessionWatch';
import { RegisterForm } from './RegisterForm';
import { Dialog } from './Dialog';
import { VerifyEmail } from './VerifyEmail';

interface LoginViewProps {
  isDark: boolean;
  onToggleTheme: () => void;
  /** Why someone who was signed in is here again. */
  signedOut?: SignedOut | null;
  /** The server answers again. A login that survived goes straight back to its page. */
  onServerBack: () => void;
}

const RETRY_MS = 3_000;

/** Set by the server when a sign-in does not finish. */
const SIGN_IN_PROBLEMS: Record<string, string> = {
  cancelled: 'Sign-in was cancelled.',
  expired: 'That sign-in took too long or was opened in another browser. Please try again.',
  unverified: 'Your email is not verified yet, and we could not send a code just now. Please try again later.',
  unavailable: 'The sign-in service is not available right now. Please try again shortly.',
};

const RETURNING_KEY = 'pie_has_account';

/** Only a hint for which form to show first. */
export function rememberAccount(): void {
  try {
    localStorage.setItem(RETURNING_KEY, '1');
  } catch {
    // Storage is blocked: the visitor just sees Register first.
  }
}

function isReturning(): boolean {
  try {
    return localStorage.getItem(RETURNING_KEY) === '1';
  } catch {
    return false;
  }
}

export const LoginView: React.FC<LoginViewProps> = ({ isDark, onToggleTheme, signedOut = null, onServerBack }) => {
  const [problem] = useState(
    () =>
      SIGN_IN_PROBLEMS[new URLSearchParams(window.location.search).get('signin') ?? ''] ??
      (signedOut === 'ended' ? 'Your session has ended. Please sign in again.' : signedOut === 'down' ? 'PIE Trader was restarted. Please sign in again.' : '')
  );
  const [mode, setMode] = useState<'register' | 'signin'>(() => (problem || isReturning() ? 'signin' : 'register'));
  const [options, setOptions] = useState<{ signInReady: boolean; registrationReady: boolean } | null>(null);
  const [offline, setOffline] = useState(false);
  const [verification, setVerification] = useState<VerificationState | null>(null);

  useEffect(() => {
    const search = window.location.search;
    // Keep the address clean, so a reload does not repeat an old message. The
    // code page stays in it: a reload must not lose that.
    if (search && !new URLSearchParams(search).has('verify')) window.history.replaceState(null, '', window.location.pathname);
    let active = true;
    if (new URLSearchParams(search).has('verify')) {
      pieApi
        .getVerification()
        .then((value) => active && setVerification(value))
        .catch(() => undefined); // Nothing to verify: the normal page is right.
    }
    let timer = 0;
    let wasDown = signedOut === 'down';
    const load = () =>
      pieApi.getAuthOptions().then(
        (value) => {
          if (!active) return;
          setOptions(value);
          setOffline(false);
          if (wasDown) onServerBack();
        },
        () => {
          if (!active) return;
          wasDown = true;
          setOffline(true);
          timer = window.setTimeout(load, RETRY_MS);
        }
      );
    void load();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  const leaveVerification = (next: 'register' | 'signin') => {
    window.history.replaceState(null, '', window.location.pathname);
    setVerification(null);
    setMode(next);
  };
  const ready = mode === 'register' ? options?.registrationReady : options?.signInReady;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 transition-colors">
      <header className="w-full border-b border-slate-200 dark:border-slate-800/80 px-5 sm:px-8 py-4 flex items-center justify-between gap-8">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-sky-600 dark:bg-sky-500 text-white font-display font-bold flex items-center justify-center text-sm">
            π
          </div>
          <span className="font-display font-bold text-lg tracking-tight">PIE Trader</span>
        </div>
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label="Toggle color theme"
          className="min-h-[44px] min-w-[44px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-center text-slate-600 dark:text-slate-300 cursor-pointer"
        >
          {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-8 py-8 lg:py-12 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
        <section className="lg:col-span-7 space-y-8 order-2 lg:order-1">
          <div className="space-y-4">
            <h1 className="font-display text-3xl sm:text-4xl lg:text-[42px] font-bold tracking-tight leading-tight text-balance">
              Decision-first index options intelligence built to protect capital.
            </h1>
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 leading-relaxed max-w-2xl">
              Set your own rules, connect your own broker for live prices, and see why a setup passes or fails before you
              risk anything.
            </p>
          </div>
          <ol className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm text-slate-600 dark:text-slate-300">
            {['Register and verify your email', 'Sign in and choose a plan', 'Connect your broker, or skip', 'Set your trading limits'].map((step, i) => (
              <li key={step} className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                <span>
                  {i + 1}. {step}
                </span>
              </li>
            ))}
          </ol>
        </section>

        <section className="lg:col-span-5 order-1 lg:order-2">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6 sm:p-8 shadow-sm space-y-5">
            <h2 className="font-display text-xl font-bold">
              {mode === 'register' ? 'Create your account' : 'Sign in to PIE Trader'}
            </h2>
            {verification && (
              <Dialog title="Verify your email" onClose={() => leaveVerification('signin')}>
                <VerifyEmail
                  initial={verification}
                  onVerified={() => {
                    rememberAccount();
                    window.location.assign('/api/auth/login');
                  }}
                  onStartAgain={() => leaveVerification('register')}
                />
              </Dialog>
            )}
            {problem && !offline && mode === 'signin' && (
              <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">
                {problem}
              </p>
            )}
            {offline && (
              <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">
                PIE Trader is not reachable right now. You can sign in here as soon as it is back; this page checks by itself.
              </p>
            )}
            {options && !ready && !verification && (
              <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">
                {mode === 'register' ? 'Registration' : 'Sign-in'} is not set up on this server yet. If you run it, use{' '}
                <code>bash scripts/setup-keycloak.sh</code> and restart the UI.
              </p>
            )}
            {ready && mode === 'register' && (
              <RegisterForm
                onCodeSent={(state) => {
                  window.history.replaceState(null, '', '/?verify=1');
                  setVerification(state);
                }}
              />
            )}
            {ready && !verification && mode === 'signin' && (
              <a
                href="/api/auth/login"
                className="w-full min-h-[48px] rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold text-sm flex items-center justify-center gap-2"
              >
                <ShieldCheck className="w-4 h-4" />
                Sign in securely
              </a>
            )}
            {!verification && <p className="text-sm text-slate-600 dark:text-slate-300 pt-4 border-t border-slate-200 dark:border-slate-800">
              {mode === 'register' ? 'Already registered?' : 'New to PIE Trader?'}{' '}
              <button
                type="button"
                onClick={() => setMode(mode === 'register' ? 'signin' : 'register')}
                className="min-h-[44px] font-semibold text-sky-600 dark:text-sky-400 underline cursor-pointer"
              >
                {mode === 'register' ? 'Sign in' : 'Create an account'}
              </button>
            </p>}
          </div>
        </section>
      </main>
    </div>
  );
};
