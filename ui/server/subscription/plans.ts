export interface Plan {
  id: string;
  name: string;
  summary: string;
  features: string[];
  /** 0 = free. null = not on sale yet. */
  priceInr: number | null;
  days: number;
}

export const PLANS: Plan[] = [
  {
    id: 'demo',
    name: 'Demo',
    summary: 'Educational demo. No real orders.',
    features: ['All analysis screens', 'Risk and position-sizing tools', 'Trade journal', 'AI Experience Chat'],
    priceInr: 0,
    days: 30,
  },
  {
    // Set a price and PIE_PAYMENTS_ENABLED=true to put this on sale.
    id: 'pro',
    name: 'Pro',
    summary: 'For launch after partner and licence agreements.',
    features: ['Everything in Demo', 'Licensed live market data', 'Connect your own broker'],
    priceInr: null,
    days: 30,
  },
];

export function findPlan(id: unknown): Plan | undefined {
  return PLANS.find((plan) => plan.id === id);
}
