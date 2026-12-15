/** The trader's own choices. Every save adds a version, so a later decision can
 * name the exact rules it was made under. */
import type { IndexSymbol, RiskLimits, RiskProfile } from '../../src/types/pie';

export interface TraderProfileInput {
  experience: 'beginner' | 'intermediate' | 'advanced';
  instruments: IndexSymbol[];
  timeframe: '5m' | '15m' | '1h' | '1d';
  riskPreference: RiskProfile;
  maxTradesPerDay: number;
  avoidExpiryDay: boolean;
  avoidOvernight: boolean;
  aiStyle: 'brief' | 'detailed' | 'coach';
}

export interface TraderProfile extends TraderProfileInput {
  version: number;
  savedAt: string;
}

const INSTRUMENTS: IndexSymbol[] = ['NIFTY 50', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX'];

/** Returns the cleaned input, or the first problem in plain words. */
export function parseProfile(body: unknown): { ok: true; value: TraderProfileInput } | { ok: false; error: string } {
  const raw = (body ?? {}) as Record<string, unknown>;
  const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | null =>
    allowed.includes(value as T) ? (value as T) : null;
  const experience = oneOf(raw.experience, ['beginner', 'intermediate', 'advanced'] as const);
  const timeframe = oneOf(raw.timeframe, ['5m', '15m', '1h', '1d'] as const);
  const riskPreference = oneOf(raw.riskPreference, ['Conservative', 'Moderate', 'Aggressive'] as const);
  const aiStyle = oneOf(raw.aiStyle, ['brief', 'detailed', 'coach'] as const);
  const chosen = Array.isArray(raw.instruments) ? raw.instruments : [];
  const instruments = INSTRUMENTS.filter((symbol) => chosen.includes(symbol));
  const maxTradesPerDay = raw.maxTradesPerDay;
  if (!experience) return { ok: false, error: 'Choose your experience.' };
  if (!instruments.length) return { ok: false, error: 'Choose at least one index.' };
  if (!timeframe) return { ok: false, error: 'Choose a timeframe.' };
  if (!riskPreference) return { ok: false, error: 'Choose a risk level.' };
  if (!aiStyle) return { ok: false, error: 'Choose how the assistant should answer.' };
  if (typeof maxTradesPerDay !== 'number' || !Number.isInteger(maxTradesPerDay) || maxTradesPerDay < 1 || maxTradesPerDay > 20) {
    return { ok: false, error: 'Trades per day must be between 1 and 20.' };
  }
  return {
    ok: true,
    value: {
      experience,
      instruments,
      timeframe,
      riskPreference,
      maxTradesPerDay,
      avoidExpiryDay: raw.avoidExpiryDay === true,
      avoidOvernight: raw.avoidOvernight === true,
      aiStyle,
    },
  };
}

/** The platform's limits for this risk level, made tighter by the profile where
 * the user asked for it. A profile can never loosen them. */
export function applyToLimits(current: RiskLimits, preset: Partial<RiskLimits>, profile: TraderProfileInput): RiskLimits {
  const base = { ...current, ...preset, profile: profile.riskPreference };
  return { ...base, maxTradesPerDay: Math.min(base.maxTradesPerDay, profile.maxTradesPerDay) };
}
