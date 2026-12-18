import { useEffect, useRef } from 'react';

const CHECK = 'pie:check-session';
const EVERY_MS = 20_000;
const TIMEOUT_MS = 8_000;
/** A short break in the connection must not sign anyone out: it has to fail this often in a row. */
const TRIES = 3;
const PAUSE_MS = 2_000;

export type SignedOut = 'ended' | 'down';

/** Any request that was refused or not answered asks for a check; the check decides what it means. */
export const checkSessionSoon = () => void window.dispatchEvent(new Event(CHECK));

/** A server that runs always answers in JSON. An error page comes from whatever stands in front of it. */
export const isServerDown = (resp: Response) => resp.status >= 500 && !resp.headers.get('content-type')?.includes('json');

async function ask(): Promise<'ok' | SignedOut> {
  try {
    const resp = await fetch('/api/auth/session', { signal: AbortSignal.timeout(TIMEOUT_MS) });
    return resp.status === 401 ? 'ended' : isServerDown(resp) ? 'down' : 'ok';
  } catch {
    return 'down';
  }
}

/** While someone is signed in: notices an ended session or a stopped server on every page, also when nothing is clicked. */
export function useSessionWatch(signedIn: boolean, onSignedOut: (why: SignedOut) => void): void {
  const leave = useRef(onSignedOut);
  leave.current = onSignedOut;
  useEffect(() => {
    if (!signedIn) return undefined;
    let active = true;
    let busy = false;
    const check = async () => {
      if (busy || document.visibilityState === 'hidden') return;
      busy = true;
      try {
        for (let attempt = 1; active; attempt++) {
          const state = await ask();
          if (!active || state === 'ok') return;
          if (state === 'ended' || attempt === TRIES) return leave.current(state);
          await new Promise((done) => setTimeout(done, PAUSE_MS));
        }
      } finally {
        busy = false;
      }
    };
    const now = () => void check();
    const timer = window.setInterval(now, EVERY_MS);
    window.addEventListener(CHECK, now);
    document.addEventListener('visibilitychange', now);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener(CHECK, now);
      document.removeEventListener('visibilitychange', now);
    };
  }, [signedIn]);
}
