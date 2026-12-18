/** The trader's own choices. Every save adds a version, so a later decision can
 * name the exact rules it was made under. */
import { MAX_APPROVED_INR, MIN_APPROVED_INR } from '../../src/engine/approvedCapital';
import type { IndexSymbol, RiskLimits, RiskProfile } from '../../src/types/pie';

export interface TraderProfileInput {
  /** The most PIE Trader may use, whatever the broker account holds. */
  approvedCapitalInr: number;
  experience: 'beginner' | 'intermediate' | 'advanced';
  instruments: IndexSymbol[];
  timeframe: '5m' | '15m' | '1h' | '1d';
  riskPreference: RiskProfile;
  maxTradesPerDay: number;
  avoidExpiryDay: boolean;
  avoidOvernight: boolean;
  aiStyle: 'brief' | 'detailed' | 'coach';
  /** SCALP: only 1:3 trades. The Risk Engine enforces it. */
  tradingStyle: 'FULL' | 'SCALP';
}

export interface TraderProfile extends TraderProfileInput {
  version: number;
  savedAt: string;
}

const INSTRUMENTS: IndexSymbol[] = ['NIFTY 50', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX'];

/** For what the user was not asked. */
const START: Omit<TraderProfileInput, 'approvedCapitalInr'> = {
  experience: 'beginner',
  instruments: ['NIFTY 50'],
  timeframe: '15m',
  riskPreference: 'Conservative',
  maxTradesPerDay: 2,
  avoidExpiryDay: false,
  avoidOvernight: true,
  aiStyle: 'brief',
  tradingStyle: 'FULL',
};

/** Returns the cleaned input, or the first problem in plain words. What is left
 * out stays as it was. A new or changed amount needs the client's explicit approval. */
export function parseProfile(body: unknown, before?: TraderProfileInput): { ok: true; value: TraderProfileInput } | { ok: false; error: string } {
  const given = Object.fromEntries(Object.entries((body ?? {}) as Record<string, unknown>).filter(([, value]) => value !== undefined));
  const raw: Record<string, unknown> = { ...START, ...before, ...given };
  const approvedBefore = before?.approvedCapitalInr;
  const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | null =>
    allowed.includes(value as T) ? (value as T) : null;
  const experience = oneOf(raw.experience, ['beginner', 'intermediate', 'advanced'] as const);
  const timeframe = oneOf(raw.timeframe, ['5m', '15m', '1h', '1d'] as const);
  const riskPreference = oneOf(raw.riskPreference, ['Conservative', 'Moderate', 'Aggressive'] as const);
  const aiStyle = oneOf(raw.aiStyle, ['brief', 'detailed', 'coach'] as const);
  const tradingStyle = oneOf(raw.tradingStyle, ['FULL', 'SCALP'] as const);
  const chosen = Array.isArray(raw.instruments) ? raw.instruments : [];
  const instruments = INSTRUMENTS.filter((symbol) => chosen.includes(symbol));
  const maxTradesPerDay = raw.maxTradesPerDay;
  const approvedCapitalInr = raw.approvedCapitalInr;
  if (typeof approvedCapitalInr !== 'number' || !Number.isInteger(approvedCapitalInr) || approvedCapitalInr < MIN_APPROVED_INR || approvedCapitalInr > MAX_APPROVED_INR) {
    return { ok: false, error: 'Enter the amount PIE Trader may use, in whole rupees, from ₹1,000 to ₹10 crore.' };
  }
  if (approvedCapitalInr !== approvedBefore && given.approveAmount !== true) {
    return { ok: false, error: 'Tick the box to approve this amount.' };
  }
  if (!experience) return { ok: false, error: 'Choose your experience.' };
  if (!instruments.length) return { ok: false, error: 'Choose at least one index.' };
  if (!timeframe) return { ok: false, error: 'Choose a timeframe.' };
  if (!riskPreference) return { ok: false, error: 'Choose a risk level.' };
  if (!tradingStyle) return { ok: false, error: 'Choose how you want to trade.' };
  if (!aiStyle) return { ok: false, error: 'Choose how the assistant should answer.' };
  if (typeof maxTradesPerDay !== 'number' || !Number.isInteger(maxTradesPerDay) || maxTradesPerDay < 1 || maxTradesPerDay > 20) {
    return { ok: false, error: 'Trades per day must be between 1 and 20.' };
  }
  return {
    ok: true,
    value: {
      approvedCapitalInr,
      experience,
      instruments,
      timeframe,
      riskPreference,
      maxTradesPerDay,
      avoidExpiryDay: raw.avoidExpiryDay === true,
      avoidOvernight: raw.avoidOvernight === true,
      aiStyle,
      tradingStyle,
    },
  };
}

/** The platform's limits for this risk level, made tighter by the profile where
 * the user asked for it. A profile can never loosen them. */
export function applyToLimits(current: RiskLimits, preset: Partial<RiskLimits>, profile: TraderProfileInput): RiskLimits {
  const base = { ...current, ...preset, profile: profile.riskPreference };
  return { ...base, maxTradesPerDay: Math.min(base.maxTradesPerDay, profile.maxTradesPerDay) };
}
