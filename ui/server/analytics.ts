/** The Python engine. It answers PIE Trader's own services only, by their shared key. */
export const askAnalytics = (path: string, ms: number, init: RequestInit = {}): Promise<Response | null> =>
  fetch(`${process.env.PIE_ANALYTICS_URL?.trim() || 'http://localhost:8000'}${path}`, {
    ...init,
    headers: { 'X-PIE-Key': process.env.PIE_ANALYTICS_KEY?.trim() ?? '' },
    signal: AbortSignal.timeout(ms),
  }).catch(() => null);
