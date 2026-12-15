/**
 * SAMPLE DATA - NOT MARKET DATA. Do not trade on anything in this file.
 *
 * Starting values so the UI can run before the Java gateway and the broker
 * feed are connected. The original file was never committed (the root
 * .gitignore matched data/), so this one was rebuilt from types/pie.ts and
 * the tests. Prices are invented. Lot sizes follow the gateway and tests;
 * check them against the current NSE/BSE contract before real use.
 *
 * Trades, journal, news and success stories start empty on purpose:
 * invented ones would look like a real track record.
 */
import type {
  ActivePosition,
  AuditLogEntry,
  BacktestStrategySummary,
  BasketLeg,
  BrokerConnection,
  CandlePoint,
  CapitalDeploymentConfig,
  CapitalLedger,
  CapitalReservation,
  DailyPnlSessionPoint,
  FundamentalMetric,
  IndexMasterSpec,
  IndexSymbol,
  JournalEntry,
  NewsEvent,
  ProductFeedbackItem,
  PsychologyLog,
  RiskLimits,
  SectorMetric,
  StrategyAllocation,
  SuccessStory,
  TradeOpportunity,
} from '../types/pie';

const SAMPLE_EXPIRIES = ['Sample 1', 'Sample 2', 'Sample 3'];

/** A repeatable 5-minute wave ending at spot. */
function sampleCandles(spot: number, atr: number): CandlePoint[] {
  const count = 30;
  const level = (i: number) => spot + atr * 0.3 * Math.sin((i - count) / 4);
  return Array.from({ length: count }, (_, i) => {
    const open = level(i);
    const close = level(i + 1);
    const minutes = 9 * 60 + 15 + i * 5;
    const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
    const mm = String(minutes % 60).padStart(2, '0');
    const r = (n: number) => Number(n.toFixed(2));
    return {
      time: `${hh}:${mm}`,
      open: r(open),
      high: r(Math.max(open, close) + atr * 0.04),
      low: r(Math.min(open, close) - atr * 0.04),
      close: r(close),
      vwap: r(spot - atr * 0.05),
      volume: 100000 + ((i * 7919) % 50000),
    };
  });
}

function sampleIndex(p: {
  symbol: IndexSymbol;
  exchange: 'NSE' | 'BSE';
  token: string;
  spot: number;
  atr: number;
  lotSize: number;
  strikeInterval: number;
}): IndexMasterSpec {
  const { symbol, exchange, token, spot, atr, lotSize, strikeInterval } = p;
  const atm = Math.round(spot / strikeInterval) * strikeInterval;
  return {
    symbol,
    exchange,
    instrumentToken: token,
    spot,
    prevClose: spot,
    dayChange: 0,
    dayChangePct: 0,
    pdh: spot + atr * 0.5,
    pdl: spot - atr * 0.5,
    pwh: spot + atr,
    pwl: spot - atr,
    vwap: spot,
    atr14: atr,
    indiaVix: 14,
    pcr: 1,
    maxPain: atm,
    lotSize,
    tickSize: 0.05,
    strikeInterval,
    expiries: [...SAMPLE_EXPIRIES],
    tradingSession: 'SAMPLE DATA - not live',
    regime: 'Range-Bound Compression',
    fiiNetCr: 0,
    diiNetCr: 0,
    advances: 0,
    declines: 0,
    smcStructure: {
      daily: 'Neutral',
      h4: 'Neutral',
      h1: 'Neutral',
      m15: 'Neutral',
      m5: 'Neutral',
      m3: 'Neutral',
      activeSignal: 'Sample data - no live signal',
      fvgZone: [spot - atr * 0.2, spot - atr * 0.1],
      orderBlockZone: [spot - atr * 0.4, spot - atr * 0.3],
      liquidityTarget: spot + atr * 0.5,
    },
    candles: sampleCandles(spot, atr),
  };
}

// NSE tokens match backend/pietrader-gateway's angel.spot.token.* settings.
export const INDICES_MASTER: Record<IndexSymbol, IndexMasterSpec> = {
  'NIFTY 50': sampleIndex({ symbol: 'NIFTY 50', exchange: 'NSE', token: '26000', spot: 24400, atr: 200, lotSize: 75, strikeInterval: 50 }),
  BANKNIFTY: sampleIndex({ symbol: 'BANKNIFTY', exchange: 'NSE', token: '26009', spot: 52000, atr: 500, lotSize: 35, strikeInterval: 100 }),
  FINNIFTY: sampleIndex({ symbol: 'FINNIFTY', exchange: 'NSE', token: '26037', spot: 24000, atr: 220, lotSize: 65, strikeInterval: 50 }),
  MIDCPNIFTY: sampleIndex({ symbol: 'MIDCPNIFTY', exchange: 'NSE', token: '26074', spot: 12500, atr: 150, lotSize: 140, strikeInterval: 25 }),
  SENSEX: sampleIndex({ symbol: 'SENSEX', exchange: 'BSE', token: 'SAMPLE', spot: 80000, atr: 650, lotSize: 20, strikeInterval: 100 }),
};

function sampleOpportunity(p: {
  id: string;
  index: IndexSymbol;
  prefix: string;
  strike: number;
  ltp: number;
  stopLoss: number;
  targets: [number, number, number];
}): TradeOpportunity {
  const { id, index, prefix, strike, ltp, stopLoss, targets } = p;
  return {
    id,
    index,
    direction: 'Bullish CE',
    regime: 'Range-Bound Compression',
    decision: 'WAIT FOR CONFIRMATION',
    setupName: 'SAMPLE setup - not a signal',
    signalTimestamp: 'Sample',
    validUntil: 'Sample',
    evidenceScore: 0,
    suitabilityRank: 0,
    contract: {
      strike,
      optionType: 'CE',
      expiry: SAMPLE_EXPIRIES[0],
      tradingSymbol: `${prefix}SAMPLE1${strike}CE`,
      instrumentToken: 'SAMPLE',
      lotSize: INDICES_MASTER[index].lotSize,
      recommendedLots: 1,
      bid: ltp - 0.3,
      ask: ltp + 0.3,
      ltp,
      iv: 14,
      delta: 0.5,
      gamma: 0.001,
      theta: -8,
      vega: 10,
      liquidityScore: 80,
      spreadValid: true,
    },
    tradePlan: {
      entryRange: [ltp - 1, ltp + 1],
      entryTrigger: 'Sample only',
      initialLots: 1,
      initialStopLoss: stopLoss,
      target1: targets[0],
      target2: targets[1],
      target3: targets[2],
      trailingMethod: 'Sample only',
      invalidationCondition: 'Sample only',
      expectedHoldingTime: 'Sample only',
    },
    probability: {
      probTarget1: 0,
      probTarget2: 0,
      probStopFirst: 0,
      expectedHoldingMins: 0,
      expectedNetRewardInr: 0,
      expectedLossInr: 0,
      expectedValueInr: 0,
      expectedSharpe: 0,
      sampleSize: 0,
      lookbackPeriod: 'None - sample data',
      regimeConditioned: 'Range-Bound Compression',
      uncertaintyBandPct: 100,
      sufficientEvidence: false,
    },
    positiveEvidence: [],
    negativeEvidence: [],
    missingEvidence: ['Live market data is not connected'],
    dimensionScores: {
      fundamental: 0,
      technical: 0,
      globalNews: 0,
      sentiment: 0,
      probability: 0,
      riskFit: 0,
      disciplineFit: 0,
    },
  };
}

export const INITIAL_OPPORTUNITIES: TradeOpportunity[] = [
  sampleOpportunity({ id: 'opp-nifty-24400ce', index: 'NIFTY 50', prefix: 'NIFTY', strike: 24400, ltp: 148.8, stopLoss: 130, targets: [175, 200, 225] }),
  sampleOpportunity({ id: 'opp-banknifty-52000ce', index: 'BANKNIFTY', prefix: 'BANKNIFTY', strike: 52000, ltp: 280, stopLoss: 245, targets: [330, 380, 430] }),
];

export const SECTOR_ROTATION_DATA: SectorMetric[] = ['Bank', 'IT', 'Auto', 'Pharma', 'FMCG', 'Metal'].map(
  (name) => ({
    sector: `${name} (sample)`,
    changePct: 0,
    relStrengthVsNifty: 0,
    fiiFlowBias: 'Balanced',
    breadthPct: 50,
    quadrant: 'Improving',
  })
);

export const INITIAL_DEPLOYMENT_CONFIG: CapitalDeploymentConfig = {
  totalDeclaredCapitalInr: 1000000,
  authorizedAllocationInr: 200000,
  maxCapitalPerStrategyInr: 80000,
  maxCapitalPerIndexInr: 100000,
  maxCapitalPerBasketInr: 80000,
  maxCapitalPerTradeInr: 80000,
  maxRiskPerTradeInr: 4000,
  dailyLossLimitInr: 10000,
  maxDailyExposureInr: 200000,
  maxOpenPositions: 3,
  automationMode: 'Paper Automation',
  automationPaused: false,
  liveAutomationConsent: false,
  reinvestUnrealizedProfits: false,
};

function sampleStrategy(id: string, name: string, index: StrategyAllocation['index'], allocatedInr: number): StrategyAllocation {
  return {
    id,
    name,
    index,
    allocatedInr,
    deployedInr: 0,
    reservedInr: 0,
    maxCapitalPerTradeInr: allocatedInr,
    maxRiskPerTradeInr: 4000,
    enabled: true,
    allowAddOns: false,
    explicitReallocationAllowed: false,
  };
}

export const INITIAL_STRATEGY_ALLOCATIONS: StrategyAllocation[] = [
  sampleStrategy('strat-nifty', 'NIFTY Intraday (sample)', 'NIFTY 50', 80000),
  sampleStrategy('strat-banknifty', 'BANKNIFTY Intraday (sample)', 'BANKNIFTY', 60000),
  sampleStrategy('strat-all', 'All Indices (sample)', 'ALL', 60000),
];

export const INITIAL_CAPITAL_LEDGER: CapitalLedger = {
  depositsInr: 1000000,
  withdrawalsInr: 0,
  availableCapitalInr: 1000000,
  reservedCapitalInr: 0,
  deployedCapitalInr: 0,
  realizedPnlInr: 0,
  brokerageAndTaxesInr: 0,
  peakEquityInr: 1000000,
  dailyTradesCount: 0,
  consecutiveLosses: 0,
  weeklyPnlInr: 0,
  monthlyReturnPct: 0,
};

export const INITIAL_RISK_LIMITS: RiskLimits = {
  profile: 'Conservative',
  maxRiskPerTradePct: 1,
  maxRiskPerBasketPct: 2,
  dailyLossLimitInr: 10000,
  weeklyLossLimitInr: 25000,
  maxDrawdownPct: 10,
  maxTradesPerDay: 3,
  consecutiveLossLimit: 2,
  maxSpreadPct: 1.5,
  minLiquidityScore: 60,
  maxIndexExposurePct: 50,
  eventRiskLock: false,
  behaviouralCooldownActive: false,
  killSwitchEngaged: false,
};

export const INITIAL_PSYCHOLOGY_LOG: PsychologyLog = {
  behaviouralRiskScore: 0,
  ruleAdherencePct: 100,
  plannedVsActualSlippagePts: 0,
  overtradingCount: 0,
  revengeTradeFlags: 0,
  earlyExitCount: 0,
  stopLossViolations: 0,
  selfAssessmentMood: 'Calm & Objective',
  dailyReportText: 'No trades recorded yet.',
  cooldownMinutesRemaining: 0,
};

const BROKER_NAMES: [BrokerConnection['id'], string][] = [
  ['angel', 'Angel One SmartAPI'],
  ['zerodha', 'Zerodha Kite Connect'],
  ['upstox', 'Upstox API'],
  ['dhan', 'DhanHQ'],
  ['fyers', 'FYERS API'],
];

export const INITIAL_BROKERS: BrokerConnection[] = BROKER_NAMES.map(([id, name], i) => ({
  id,
  name,
  priority: i + 1,
  authStatus: 'Disconnected',
  marketDataPerm: false,
  portfolioPerm: false,
  orderPlacementPerm: false,
  liveExecutionEnabled: false,
  staticIpVerified: false,
  twoFactorVerified: false,
  lastHeartbeat: 'Never',
  rateLimitHeadroomPct: 100,
}));

export const INITIAL_ACTIVE_POSITIONS: ActivePosition[] = [];
export const INITIAL_BASKET_LEGS: BasketLeg[] = [];
export const INITIAL_CAPITAL_RESERVATIONS: CapitalReservation[] = [];
export const INITIAL_JOURNAL: JournalEntry[] = [];
export const INITIAL_AUDIT_LOGS: AuditLogEntry[] = [];
export const INITIAL_NEWS_EVENTS: NewsEvent[] = [];
export const INITIAL_SUCCESS_STORIES: SuccessStory[] = [];
export const INITIAL_PRODUCT_FEEDBACK: ProductFeedbackItem[] = [];

// The backtest tab charts exactly these three splits. No backtest has been
// loaded, so every result is zero and the curves are flat.
export const BACKTEST_SUMMARIES: BacktestStrategySummary[] = (
  ['In-Sample', 'Validation', 'Out-of-Sample'] as const
).map((split) => ({
  id: `sample-${split.toLowerCase()}`,
  name: 'No backtest loaded (placeholder)',
  index: 'NIFTY 50',
  regime: 'Range-Bound Compression',
  split,
  period: 'None',
  trades: 0,
  winRatePct: 0,
  profitFactor: 0,
  expectedValueInr: 0,
  maxDrawdownPct: 0,
  sharpe: 0,
  sortino: 0,
  avgWinInr: 0,
  avgLossInr: 0,
  recoveryFactor: 0,
  equityCurve: [100, 100, 100],
}));

export const FUNDAMENTAL_METRICS: FundamentalMetric[] = [];

// One zero session: the P&L chart and CSV export replace the last entry with
// today's live figure, so they need one to exist.
export const DAILY_PNL_30_SESSIONS: DailyPnlSessionPoint[] = [
  {
    sessionIndex: 1,
    dateLabel: 'Today',
    dailyNetPnlInr: 0,
    cumulativePnlInr: 0,
    drawdownFromPeakInr: 0,
    tradesCount: 0,
  },
];
