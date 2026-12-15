import type { UserDeskState } from '../types/pie';

export const MIN_APPROVED_INR = 1_000;
export const MAX_APPROVED_INR = 100_000_000;

/** PIE Trader's daily loss rule, worked out only on the amount the client
 * approved, never on the broker balance. Trading stops for the day at this loss. */
export function dailyLossLimitInr(approvedInr: number): number {
  return Math.floor((approvedInr * (approvedInr < 100_000 ? 10 : 2)) / 100);
}

const AMOUNT_CAPS = [
  'authorizedAllocationInr',
  'maxCapitalPerStrategyInr',
  'maxCapitalPerIndexInr',
  'maxCapitalPerBasketInr',
  'maxCapitalPerTradeInr',
  'maxDailyExposureInr',
] as const;

const within = (value: unknown, cap: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(value, 0), cap) : cap;

/** Runs on every desk change, so no screen or API call can go past what the
 * client approved. It only ever lowers a value. */
export function keepWithinApproval(desk: UserDeskState, approvedInr: number): UserDeskState {
  const dailyLoss = dailyLossLimitInr(approvedInr);
  const config = { ...desk.deploymentConfig };
  for (const key of AMOUNT_CAPS) config[key] = within(config[key], approvedInr);
  config.dailyLossLimitInr = within(config.dailyLossLimitInr, dailyLoss);
  config.maxRiskPerTradeInr = within(config.maxRiskPerTradeInr, dailyLoss);

  const allocated = desk.strategies.reduce((sum, s) => sum + s.allocatedInr, 0);
  const share = allocated > config.authorizedAllocationInr ? config.authorizedAllocationInr / allocated : 1;
  return {
    ...desk,
    deploymentConfig: config,
    limits: { ...desk.limits, dailyLossLimitInr: within(desk.limits.dailyLossLimitInr, dailyLoss) },
    strategies: desk.strategies.map((s) => {
      const allocatedInr = share === 1 ? s.allocatedInr : Math.floor(s.allocatedInr * share);
      return {
        ...s,
        allocatedInr,
        maxCapitalPerTradeInr: within(s.maxCapitalPerTradeInr, allocatedInr),
        maxRiskPerTradeInr: within(s.maxRiskPerTradeInr, dailyLoss),
      };
    }),
  };
}
