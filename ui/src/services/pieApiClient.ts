import { sealForm } from './sealForm';
import {
  IndexSymbol,
  AgentTaskRecord,
  BrokerConnection,
  CapitalDeploymentConfig,
  LlmBenchmarkStats,
  ProductFeedbackItem,
  PsychologyLog,
  RiskLimits,
  RiskProfile,
  StrategyAllocation,
  SuccessStory,
  ToolExecutionRecord,
  TradeOpportunity,
  UserDeskState,
  UserSession,
} from '../types/pie';

import { checkSessionSoon, isServerDown } from './sessionWatch';

export interface AiTelemetrySnapshot {
  storageEngine: string;
  multiUserTenantCount: number;
  conversationsCount: number;
  agentTasks: AgentTaskRecord[];
  toolExecutions: ToolExecutionRecord[];
  llmBenchmarks: LlmBenchmarkStats[];
}

async function apiRequest<T>(url: string, options: RequestInit = {}): Promise<T> {
  // The session is an HttpOnly cookie, which the browser adds by itself.
  const headers = { 'Content-Type': 'application/json', ...(options.headers as Record<string, string> | undefined) };
  let resp: Response;
  try {
    resp = await fetch(url, { ...options, headers });
  } catch {
    checkSessionSoon();
    throw new Error('PIE Trader is not reachable right now.');
  }
  if (resp.status === 401 || isServerDown(resp)) checkSessionSoon();
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data.error || `Request failed (${resp.status})`) as Error & {
      desk?: UserDeskState;
      status?: number;
      needsNewCode?: boolean;
    };
    err.desk = data.desk;
    err.status = resp.status;
    err.needsNewCode = data.needsNewCode === true;
    throw err;
  }
  return data as T;
}

export interface SubscriptionInfo {
  plans: {
    id: string;
    name: string;
    summary: string;
    features: string[];
    priceInr: number | null;
    days: number;
    available: boolean;
  }[];
  current: { planId: string; expiresAt: number; active: boolean } | null;
}

export interface LivePrices {
  prices: { index: string; price: number | null; close: number | null }[];
  fetchedAt: number;
}

export interface SessionInfo {
  session: UserSession;
  hasWorkspace: boolean;
  isOwner: boolean;
  hasProfile: boolean;
  brokerStepDone: boolean;
  /** False while testing, until the owner allows this user. */
  mayConnectBroker: boolean;
  /** The owner, Developer and QA. */
  seesHealth: boolean;
  /** False until a broker account is connected: the user can look, not trade. */
  hasFullAccess: boolean;
}

/** One piece of evidence, from Setup.items in pie_trader/live/finder.py. */
export interface EvidenceItem { name: string; state: 'AVAILABLE' | 'MISSING' | 'STALE' | 'CONFLICTING' | 'NOT APPLICABLE' | 'INVALID'; for: boolean | null; source: string; timeframe: string; at: string | null }
/** Earlier trades that reached the last target in the minutes that are left, from pie_trader/live/evidence.py. */
export interface PlanTime { state: 'READY' | 'NOT_ENOUGH_DATA'; trades: number; minutes_left?: number; in_time?: number; stop_first?: number }
/** Which exit plan fits, from pie_trader/live/selector.py. It recommends; the Risk Engine decides. */
export interface Selector {
  plan: 3 | 6 | 10 | 'WAIT'; why: string; minutes_left: number;
  plans: Record<string, { fits: boolean; for: string[]; against: string[]; time?: PlanTime; eligibility?: { lots: number; cost: number | null; needs: number } }>;
  /** Missing on cards stored before 19 December 2026. */
  evidence?: { trades: number; from: string | null; to: string | null; left_out: Record<string, number> };
  contract?: { underlying: string; opt: 'CE' | 'PE'; strike: number; expiry: string; lot: number; entry: number; stop: number } | null;
  supports: string[]; missing: string[]; stale: string[]; conflicting: string[]; invalid_if: string[];
}
/** A card in lots and rupees with the Risk Engine's answer, from CardService in Java. */
export interface CardInRupees {
  live: boolean; price: number; stop: number; target: number; play: number; lots: number; lotSize: number; quantity: number; cost: number; risk: number; stopPercent: number;
  spreadCost: number | null; chargesAtStop: number; chargesAtTarget: number; reward: number; netRatio: number; allowed: boolean; reasons: string[];
}
/** One past decision, from pie_trader/live/history.py. The second half is there only when it was traded. */
export interface PastDecision {
  at: string; side: 'CE' | 'PE'; score: number; option: string | null; expiry: string | null; expiry_day: boolean; session: number; mood: string | null; pace: 'quiet' | 'normal'; charts: number;
  prices: boolean; reason: string | null; selector: 3 | 6 | 10 | 'WAIT'; result: 'WIN' | 'LOSS' | 'BREAK EVEN' | 'REJECTED';
  plan?: number; lots?: number; units?: number; entry?: number; stop?: number; ended?: string; gross?: number; charges?: number; net?: number; r?: number; exits?: number;
  mfe?: number; mae?: number; minutes_to?: Record<string, number>;
}
export interface TradeHistory {
  state: 'WORKING' | 'READY' | 'FAILED'; from?: string; days_with_setups?: number; days_with_prices?: number; trades?: PastDecision[];
  /** What the Risk Engine's limits would have left, for three approved amounts. */
  limits?: { approved: number; taken: number; refused: Record<string, number>; net: number; fall: number; wins: number; lots: number }[];
  sum?: { taken: number; rejected: number; wins: number; losses: number; even: number; average_r: number | null; range_r: number | null; net: number; fall_r: number };
}
export interface Replay {
  day: string; card: PastDecision; index: Bar[]; option: Bar[] | null; missing: string | null;
  plan: { entry: number; stop: number; targets: Record<string, number>; note: string };
  steps: { at: string; what: string; price: number; index: number }[];
  events: { at: string; known: string; kind: string; side: 'CE' | 'PE'; level: number }[];
  levels: Level[]; zones: Charts['zones']; breaks: string[];
  pat: { marks: { at: string; known: string; kind: string; side: 'CE' | 'PE'; level: number }[]; blocks: { side: 'CE' | 'PE'; top: number; bottom: number; since: string }[] };
  decision: { charts: Record<string, 'CE' | 'PE' | null>; confidence: Confidence; score: number; coverage: number; items: EvidenceItem[]; writers: number | null; pcr: number | null; selector: Selector };
}
/** From com.pietrader.audit.TeamHealth in Java; null while it does not answer. */
export interface SystemHealth {
  websiteSince: string;
  email: boolean;
  gateway: {
    since: string; parts: Record<string, { up: boolean; note: string | null }>;
    market: Market['state']; tradingDay: boolean; liveOrders: boolean;
    today: { liveMinutes: number; gaps: number; longestGap: number } | null;
    warnings: { kind: string; severity: 'WARN' | 'CRITICAL'; times: number; last: string }[];
  } | null;
}

export interface AuditEvent { id: number; at: string; kind: string; severity: 'INFO' | 'WARN' | 'CRITICAL'; symbol: string | null; planId: string | null; message: string }
/** From com.pietrader.audit.PaperTest in Java. */
export interface PaperTestView {
  verdict: 'NOT_STARTED' | 'RUNNING' | 'EXTEND' | 'READY_FOR_REVIEW';
  says: string;
  from: string | null;
  to: string | null;
  sessionsNeeded: number;
  sessionsCounted: number;
  sessions: { day: string; liveMinutes: number; gaps: number; longestGap: number; counts: boolean; setups: number; plans: number; trades: number }[];
  signals: { ready: boolean; found: number; refusedByRules: number; sent: number; bought: number; refusedAfterwards: number; reasons: Record<string, number>; missed: number; notConfirmed: number } | null;
  result: Figures | null;
  averageR: number | null;
  plans: { play: number; rupees: Figures; averageR: number | null }[];
  trades: { day: string; option: string; play: number; lots: number; net: number; r: number | null; reason: string | null; byHand: boolean; expectedR: number | null; expectedEnd: string | null }[];
  costs: { averageSpreadPercent: number | null; averageEntrySlip: number | null; averageExitSlip: number | null; worstExitSlip: number | null } | null;
  checks: { name: string; ok: boolean | null; detail: string }[];
  problems: AuditEvent[];
}

export interface PlayCard {
  id: string;
  /** What Java did with the plan; not there while it has not answered, or when it cannot be asked. */
  answer?: { state: 'OPENED' | 'REFUSED' | 'UNREADABLE'; message: string };
  side: 'CE' | 'PE';
  found_at: string;
  score: number;
  detail: { plays: number[]; evidence: Record<string, boolean | null>; items?: EvidenceItem[]; coverage?: number;
    context?: { bias: Record<'day' | 'week' | 'month', 'CE' | 'PE' | null>; confidence?: Confidence; session: number | null; vix: number | null; mood: string | null } | null;
  };
  card: {
    traded: boolean;
    reason: string;
    valid_until: string;
    option?: string;
    expiry?: string;
    entry?: number;
    stop?: number;
    play?: number;
    expiry_day?: boolean;
    option_detail?: { delta?: number; gamma?: number; theta_hour?: number; iv?: number; pcr?: number | null; writers?: number | null };
    targets?: Record<string, number>;
    selector?: Selector;
    probability: {
      history: number;
      basis: string;
      plays: Record<string, { probability: number; low: number; high: number; average_r: number; trades?: number } | null>;
    };
  };
  outcome: Record<string, { r: number; hit: boolean }> | null;
}
/** What speaks for a side: counted, not a chance of winning. */
export interface Confidence { charts: number; of: number; larger: number; larger_against: number; opening: boolean | null }
/** The side now and its reasons, from pie_trader/live/dayplan.py. */
export interface MarketView {
  day: string | null;
  side: 'CE' | 'PE' | null;
  bias: Record<'day' | 'week' | 'month', 'CE' | 'PE' | null>;
  opening: 'CE' | 'PE' | null;
  /** Missing while an older Python runs. */
  charts?: { minutes: number; behind?: boolean; way: 'CE' | 'PE' | null; up_above: number | null; down_below: number | null }[];
  confidence?: Confidence | null;
  candles?: Partial<Record<'day' | 'week' | 'month', { open: number; high: number; low: number; close: number; first: 'low' | 'high' | null }>>;
  level: number | null;
  yesterday: { high: number; low: number } | null;
  today: { open: number; high: number; low: number } | null;
  session: number | null;
  vix: number | null;
  mood: string | null;
}
/** From MarketStatus in Java: are the prices of this moment? */
export interface Market { state: 'LIVE' | 'STALE' | 'OPTIONS_ONLY' | 'CLOSED' | 'DISCONNECTED'; lastPriceAt: number | null; note: string | null }
export type CardStatus = 'AVAILABLE' | 'EXECUTED_PAPER' | 'EXECUTED_LIVE' | 'SKIPPED' | 'MISSED' | 'REFUSED' | 'INVALIDATED' | 'EXPIRED';
/** A stored card with what became of it, from com.pietrader.desk.CardBoard. */
export interface BoardCard {
  card: PlayCard & { symbol: string };
  status: CardStatus; why: string; since: string; maySkip: boolean;
  execution: { open: boolean; option: string; entry: number | null; lots: number; quantity: number; sold: number; exit: number | null; gross: number | null; charges: number | null; net: number | null } | null;
  steps: { at: string; what: string; note: string }[];
}
export interface CardWeek { monday: string; today: string; selected: string | null; days: { day: string; trading: boolean; cards: BoardCard[] }[]; earlier: string | null; later: string | null }
export interface Tier {
  tier: string; available: boolean; reason: string; price?: number; names?: string[]; points?: number; r?: number;
  past?: { days: number; reached: number; share: number | null; minutes: number | null };
  premium?: number; gross?: number; net?: number; net_r?: number; book?: number; left?: number;
}
export interface StrikeRow {
  option: string; where: string; chosen: boolean; verdict: string; price?: number; oi?: number | null; oi_change_pct?: number | null;
  delta?: number; gamma?: number; theta_hour?: number; vega?: number; iv?: number; stop?: number; risk_pct?: number; at_target?: number; reward?: number | null;
}
/** Research for one card, from pie_trader/live/tiers.py. It changes no plan and no order. */
export interface CardPlan {
  error?: string; minutes_left: number; rows: Tier[]; in_the_way: { price: number; names: string[] }[]; beyond: { price: number; names: string[]; r: number } | null;
  option: { name: string; lots: number; lot: number; iv: number | null } | null; approved_plan: number | null; warning: string | null;
  pullback: { kind: string; why: string[] }; vwap: { price: number; source: string } | null;
  strikes: { rows: StrikeRow[]; expiry?: string; note: string };
}
export interface ZoneView {
  frame: string; kind: string; side: 'CE' | 'PE'; top: number; bottom: number; state: string; created: string; known: string; madeBy: string; touches: number;
  firstTouch: string | null; lastTouch: string | null; depthPct: number; reaction: number; turned: string | null; reclaimed: string | null; inParent?: string | null;
}
export interface LongLevel { name: string; price: number; side: 'BSL' | 'SSL'; state: 'OPEN' | 'SWEPT' | 'BROKEN'; at: string | null; confirmed: string | null; frame: string; from: string; to: string; whole: boolean }
/** One chart with everything on it, from pie_trader/live/zones.py. */
export interface StructureView {
  error?: string; frame: string; parent: string | null; at: string; price: number; candles: Bar[]; zones: ZoneView[]; parentZones: ZoneView[];
  swings: { at: string; price: number; name: string; top: boolean; taken: boolean }[];
  events: { at: string; kind: string; side: 'CE' | 'PE'; level: number; displacement: boolean }[];
  inducement: { side: 'CE' | 'PE'; price: number; at: string; block: [number, number] }[];
  trend: 'CE' | 'PE' | null; parentTrend: 'CE' | 'PE' | null; long: LongLevel[]; side: 'CE' | 'PE' | null; bias: Record<'day' | 'week' | 'month', 'CE' | 'PE' | null>;
  sequence: Record<'15' | '5', string>;
  story: { lean: 'CE' | 'PE' | null; sentences: string[]; scenarios: { side: 'CE' | 'PE'; if: string; then: string; not: string; trap: string | null }[] };
}
export interface BrokerStatus { connected: boolean; clientId: string; endedAt: number | null }
/** Paper or live, and what live still needs, from com.pietrader.desk.LiveGate. Nothing on a screen can open the lock. */
export interface Modes {
  active: string; liveLocked: boolean; broker: 'CONNECTED' | 'ENDED' | 'NOT_CONNECTED'; riskEngine: boolean;
  needs: { name: string; state: 'YES' | 'NO' | 'NOT_VERIFIED'; note: string }[];
}
/** The owner's trading day, from com.pietrader.desk in Java. */
export interface Desk {
  /** Both missing while an older gateway runs. */
  market?: Market;
  liveOrders?: boolean;
  brokerConnected: boolean;
  mode: string;
  moneyState: 'READY' | 'NOT_APPROVED' | 'UNKNOWN';
  money: {
    approved: number; booked: number; open: number; lossLimit: number; canStillLose: number;
    trades: number; maxTrades: number; lots: number; weekLossLimit?: number; week?: number; inUse?: number; scalping: boolean; coolingDownMinutes: Record<string, number>;
  } | null;
  positions: { symbol: string; option: string; quantity: number; bought: number; entry: number; price: number; stop: number; target: number; play: number; pnl: number; since: number; priceAt?: number | null }[];
  /** How far the past prices are on their way to the intelligence engine; null before the first login. */
  pastPrices?: { state: 'LOADING' | 'SENT' | 'FAILED'; candles: number; problem: string | null } | null;
  closedToday: { symbol: string; option: string | null; entry: number | null; exit: number | null; pnl: number | null; reason: string | null; at: number | null }[];
}
/** [minute, open, high, low, close] */
export type Bar = [string, number, number, number, number];
export interface Level { swept_at?: string; name: string; price: number; side: 'BSL' | 'SSL' | null; state: 'OPEN' | 'SWEPT' | 'TESTING' | 'BROKEN' | 'REFERENCE'; at?: string }
/** From pie_trader/live/liquidity.py: both charts of a trade, and the liquidity map. */
export interface Charts {
  error?: string;
  symbol: string; day: string; at: string; price: number;
  levels: Level[];
  pools: { side: 'BSL' | 'SSL'; price: number; touches: number; equal: boolean; since: string }[];
  zones: { kind: string; side: 'CE' | 'PE'; top: number; bottom: number; state: string; since: string }[];
  events: { at: string; kind: string; side: 'CE' | 'PE'; level: number; displacement: boolean }[];
  range: { low: number; high: number; middle: number; where: 'DISCOUNT' | 'PREMIUM' | 'ABOVE' | 'BELOW'; ote_calls: [number, number]; ote_puts: [number, number] } | null;
  structure: Record<'15' | '5', string>;
  targets: Record<'CE' | 'PE', number[]>;
  index: Bar[];
  option: { name: string; expiry: string; candles: Bar[] } | null;
  options: string[];
  checks: { name: string; state: 'LIVE' | 'PASS' | 'STALE' | 'HISTORICAL' | 'MISSING' | 'FAIL'; note: string | null }[];
  both: boolean;
}
export interface Outlook {
  error?: string;
  day: string; finished: boolean; close: number; change_pct: number; place_pct: number;
  measured: { days: number; period: string; opens_higher: number; rises_after_open: number; closes_higher: number } | null;
}
interface WideValue { name: string; price: number | null; changePct: number | null; note: string | null }
export interface Wide {
  readAt: number; sectors: WideValue[]; cues: WideValue[];
  shares: { up: number; down: number; same: number; counted: number; asked: number; best: WideValue[]; worst: WideValue[] };
}
export interface Journal {
  summary: { trades: number; won: number; lost: number; gross: number; charges: number; net: number; winRate: number | null; average: number | null; averageR: number | null; profitFactor: number | null; largestFall: number };
  curve: { at: number; total: number }[];
  trades: { symbol: string; option: string | null; lots: number | null; play: number | null; byHand: boolean; entry: number | null; stop: number | null; exit: number | null; reason: string | null; openedAt: number; closedAt: number; gross: number; charges: number | null; net: number; r: number | null }[];
}
/** One list of closed results; rupees on a person's own page, R on PIE Trader's page. From com.pietrader.history.Figures. */
export interface Figures {
  from: string | null; to: string | null; trades: number; won: number; lost: number; even: number; winRate: number | null; gross: number; costs: number; net: number;
  average: number | null; low: number | null; high: number | null; profitFactor: number | null; largestFall: number;
}
export interface ResultPeriod { from: string; trades: number; gross: number; net: number }
export type TradeBy = 'PIE_TRADER' | 'EXTERNAL';
export interface BrokerTrade {
  opened: string; closed: string; contract: string; sold: boolean; qty: number; fills: number; bought: number; soldFor: number; gross: number; charges: number | null;
  chargesFrom: 'BROKER' | 'ESTIMATE' | 'NOT_KNOWN'; net: number | null; by: TradeBy; r: number | null;
}
export interface BrokerResults {
  accounts: { id: string; provider: string; mask: string; coverage: { from: string | null; to: string | null; missingWeekdays: number; missing: { from: string; to: string; weekdays: number }[]; lastRead: string | null; lastStatement: string | null; unreadableRows: number } }[];
  consent: boolean; account: string | null; underlyings: string[];
  parts: { by: TradeBy; figures: Figures; averageR: number | null; tradesWithR: number }[];
  curve: number[]; curveDays: string[]; daily: ResultPeriod[]; weekly: ResultPeriod[]; monthly: ResultPeriod[]; yearly: ResultPeriod[];
  open: { positions: { contract: string; product: string; qty: number; average: number; lastPrice: number | null; unrealised: number | null }[]; total: number | null; readAt: string | null };
  notCounted: { expired: number; expiredPaid: number; stillOpen: number; soldWithoutPurchase: number; notSure: number; notSureGross: number; withoutCharges: number; withoutChargesGross: number };
  charges: { trades: number; broker: number; estimate: number } | null; partlyFilledOrders: number;
  liveOrders: { day: string; option: string; state: 'MATCHED' | 'DIFFERENT' | 'NOT_AT_BROKER' | 'DAY_NOT_READ'; why: string | null }[];
  trades: number; page: number; pages: number; list: BrokerTrade[];
}
export interface HistoryTaken { added: number; known: number; changed: number; skipped: number; from?: string; to?: string; withoutId?: number }
export interface ResultGroup { name: string; trades: number; averageNetR: number | null; profitFactor: number | null; winRate: number | null }
export interface ResultSection {
  level: 'BACKTESTED' | 'PAPER_VERIFIED' | 'BROKER_RECONCILED'; state: 'READY' | 'NONE' | 'NOT_AVAILABLE'; execution: string; source: string | null; from: string | null; to: string | null; enough: boolean;
  figures: Figures | null; monthly: ResultPeriod[]; instruments: ResultGroup[]; strategies: ResultGroup[]; plans: ResultGroup[]; leftOut: number; coverage: { days: number; daysWithPrices: number } | null; notes: string[];
}
export interface PublicResults { open: boolean; updatedAt?: string; sections?: ResultSection[] }
export interface ResultStudy { needed: number; ready: boolean; people: number | null; medianWinRate: number | null; medianProfitFactor: number | null }

export interface AiAnswer { text: string; from: 'MODEL' | 'RULES'; model: string | null; facts: string[]; note: string | null }

export interface TodaysPlays {
  view?: MarketView;
  symbol: string;
  history: number;
  last_candle: string | null;
  cards: PlayCard[];
  /** The newest setups in the past candles, and how they ended. */
  past?: { id: string; side: 'CE' | 'PE'; found_at: string; score: number; entry: number; stop: number; plays: number[]; outcome: Record<string, { r: number; hit: boolean }> }[];
}

export interface ChainSide { price: number; close: number; bid: number; ask: number; volume: number; oi: number }
interface ChainReading { oi: number; volume: number; iv: number | null; delta: number | null; change: number | null }
/** From com.pietrader.options in Java; `reading` is Python's, in contracts. */
export interface OptionChain {
  symbol: string;
  lot: number;
  spot: number;
  spotClose: number;
  expiry: string;
  expiries: { date: string; kind: 'WEEKLY' | 'MONTHLY' }[];
  asOf: string | null;
  rows: { strike: number; call: ChainSide | null; put: ChainSide | null }[];
  reading: {
    strikes: Record<string, { CE?: ChainReading; PE?: ChainReading }>;
    put_call_ratio: number | null;
    max_pain: number | null;
    resistance: number | null;
    support: number | null;
    near: { CE: number; PE: number };
    helps: 'CE' | 'PE' | null;
    today_helps: 'CE' | 'PE' | null;
    change_known: boolean;
    gamma?: { total: number; flip: number | null; strikes: Record<string, number> } | null;
  } | null;
}
export interface Funds { net: number; cash: number; used: number }

export interface PastResult {
  play: number; lots: number; units: number; cost: number; risk: number; result: number; r: number; hit: boolean; ended: string;
  steps: { at: string; what: string; price: number }[];
}
export interface PastTrade {
  at: string;
  side: 'CE' | 'PE';
  option?: string;
  reason?: string;
  pcr?: number | null;
  /** Option writers' shift in 30 minutes, % of the open interest: above 0 supports calls. */
  writers?: number | null;
  trade?: PastResult;
  bigger?: PastResult[];
  /** The same entry on the strike the user asked about. */
  yours?: Partial<PastResult> & { reason?: string };
}
/** A setup that expired before it was traded. */
export interface MissedTrade extends PastTrade {
  score: number; index: number; index_stop: number; plays: number[]; expired_at: string; why_missed: string;
  entry?: number; stop?: number; targets?: Record<string, number>; running?: boolean;
}
export interface Missed { day: string | null; side?: 'CE' | 'PE' | null; trades: MissedTrade[]; not_taken?: Record<string, number>; error?: string }
export interface PastDay {
  symbol: string; day: string; expiry_day: boolean; side: 'CE' | 'PE' | null;
  open: number; high: number; low: number; close: number;
  yesterday: [number, number] | null; higher_high: number | null; lower_low: number | null;
  trades: PastTrade[];
  result: number;
  not_taken: Record<string, number>;
  strike?: {
    option: string; error?: string; prices?: [string, number][];
    biggest_rise?: { from_at: string; from: number; to_at: string; to: number } | null;
  };
}

/** A real market day, at least 30 days old, for people without a broker account. */
export interface DelayedDay {
  day: string | null; error?: string; checked?: PastDay; prices?: [string, number][]; chain?: OptionChain | null; news?: MarketNews;
}

export interface SavedBrokerLogin {
  saved: boolean;
  /** Masked, such as A1****56. */
  clientCode: string;
  hasApiKey: boolean;
}

export interface OrderQuote {
  symbol: string; strike: string; price: number; stop: number; target: number; lots: number; cost: number; risk: number;
  usualLots: number; approvedInr: number; dailyLossLimitInr: number; lostTodayInr: number;
}
export interface OrderAnswer {
  status: 'placed' | 'refused' | 'needs-approval';
  message: string;
  approval?: { id: string; email: string; expiresIn: number; quote: OrderQuote };
}
export interface OrderRecord {
  id: string;
  quote: OrderQuote;
  status: 'waiting' | 'approved' | 'placed' | 'refused' | 'cancelled' | 'expired';
  created_at: string;
  result: string;
}

export type Role = 'USER' | 'DEVELOPER' | 'QA';
export interface Person {
  email: string;
  name: string;
  role: Role;
  brokerAllowed: boolean;
  state: 'INVITED' | 'JOINING' | 'ACTIVE' | 'REMOVED';
}

export interface PeopleList {
  openRegistration: boolean;
  brokerForEveryone: boolean;
  people: Person[];
}

export interface MarketNews {
  headlines: { url: string; source: string; title: string; published_at: string; about: string[] }[];
  flows: { day: string; fii_cr: number; dii_cr: number }[];
  positions: { day: string; long_pct: number; usual_pct: number | null }[];
}

export interface TraderProfileInput {
  approvedCapitalInr: number;
  /** Must be true when the amount is new or changed. */
  approveAmount?: boolean;
  experience: 'beginner' | 'intermediate' | 'advanced';
  instruments: IndexSymbol[];
  timeframe: '5m' | '15m' | '1h' | '1d';
  riskPreference: RiskProfile;
  maxTradesPerDay: number;
  avoidExpiryDay: boolean;
  avoidOvernight: boolean;
  aiStyle: 'brief' | 'detailed' | 'coach';
  tradingStyle: 'FULL' | 'SCALP';
}

/** What the user is asked. The rest of the profile stays as it was. */
export type TradingSetupInput = Pick<TraderProfileInput, 'approvedCapitalInr' | 'approveAmount' | 'tradingStyle' | 'maxTradesPerDay'>;

export interface TraderProfile extends TraderProfileInput {
  version: number;
  savedAt: string;
}

export interface BrokerOverview {
  providers: { id: string; name: string; apiFee: string; can: string[]; signIn: string; status: 'ready' | 'needs-setup' | 'planned' }[];
  connections: {
    id: string;
    provider: string;
    accountId: string;
    exchanges: string[];
    connectedAt: number;
    expiresAt: number;
    status: 'connected' | 'expired' | 'feed-problem';
  }[];
  dataSources: Partial<Record<string, string>>;
}

export interface MarketPrices {
  prices: { index: string; price: number | null; source: string | null; fetchedAt: number | null }[];
}

/** Both times are in seconds from now. A code that expires in 0 no longer works. */
export interface VerificationState {
  email: string;
  codeExpiresIn: number;
  resendIn: number;
}

/** For forms with a password, PIN, key or code: encrypted before it leaves the browser. */
const postSealed = async <T>(url: string, fields: Record<string, unknown>) => post<T>(url, await sealForm(fields));
const post = <T>(url: string, body: unknown = {}) =>
  apiRequest<T>(url, { method: 'POST', body: JSON.stringify(body) });

export const pieApi = {
  getSession: () => apiRequest<SessionInfo>('/api/auth/session'),
  createAccount: (body: { name: string; email: string; mobile: string; password: string; acceptTerms: boolean }) =>
    postSealed<VerificationState>('/api/account/register', body),
  getVerification: () => apiRequest<VerificationState>('/api/account/verification'),
  resendCode: () => post<VerificationState>('/api/account/resend'),
  verifyEmail: (code: string) => postSealed<{ ok: true }>('/api/account/verify', { code }),
  getSubscription: () => apiRequest<SubscriptionInfo>('/api/subscription'),
  activatePlan: (planId: string) => post<{ ok: true }>('/api/subscription/activate', { planId }),
  startCheckout: (planId: string) =>
    post<{ orderId: string; amountPaise: number; planName: string; keyId: string }>('/api/subscription/checkout', { planId }),
  confirmCheckout: (body: { orderId: string; paymentId: string; signature: string }) =>
    post<{ ok: true }>('/api/subscription/confirm', body),
  getBrokerStatus: () => apiRequest<BrokerStatus>('/api/broker/status'),
  connectBroker: (totp: string) => postSealed<{ ok: true }>('/api/broker/login', { totp }),
  getSavedLogin: () => apiRequest<SavedBrokerLogin>('/api/broker/saved-login'),
  saveBrokerLogin: (body: { clientCode: string; pin: string; apiKey: string }) => postSealed<SavedBrokerLogin>('/api/broker/saved-login', body),
  forgetBrokerLogin: () => apiRequest<SavedBrokerLogin>('/api/broker/saved-login', { method: 'DELETE' }),
  placeOrder: (body: { symbol: string; strike: string; type: 'CE' | 'PE'; lots: number }) => post<OrderAnswer>('/api/broker/orders', body),
  approveOrder: (id: string, code: string) => postSealed<OrderAnswer>(`/api/broker/orders/${id}/approve`, { code }),
  cancelOrder: (id: string) => post<{ ok: true }>(`/api/broker/orders/${id}/cancel`),
  getOrders: () => apiRequest<OrderRecord[]>('/api/broker/orders'),
  getCardWeek: (week: string) => apiRequest<CardWeek>(`/api/broker/cards${week && `?week=${week}`}`),
  getCardPlan: (id: string) => apiRequest<CardPlan>(`/api/broker/cards/${id}/plan`),
  getStructure: (frame: string) => apiRequest<StructureView>(`/api/broker/structure?frame=${frame}`),
  skipCard: (id: string) => post<{ ok: true }>(`/api/broker/cards/${id}/skip`),
  getModes: () => apiRequest<Modes>('/api/broker/modes'),
  getDesk: () => apiRequest<Desk>('/api/broker/desk'),
  closeAllPositions: () => post<object>('/api/broker/close-all'),
  getPeople: () => apiRequest<PeopleList>('/api/people'),
  invitePerson: (email: string, role: Role) => post<PeopleList & { emailed: boolean }>('/api/people/invite', { email, role }),
  removePerson: (email: string) => post<PeopleList>('/api/people/remove', { email }),
  changePerson: (email: string, change: { role?: Role; brokerAllowed?: boolean }) => post<PeopleList>('/api/people/change', { email, ...change }),
  changePeopleSettings: (change: { openRegistration?: boolean; brokerForEveryone?: boolean }) => post<PeopleList>('/api/people/settings', change),
  getMarketNews: () => apiRequest<MarketNews>('/api/broker/news'),
  getPastDay: (day: string, strike: string, type: 'CE' | 'PE') =>
    apiRequest<PastDay>(`/api/broker/past-day?${new URLSearchParams({ day, ...(strike && { strike, type }) })}`),
  getCharts: (symbol: string, option?: string, expiry?: string, until?: string) =>
    apiRequest<Charts>(`/api/broker/charts?${new URLSearchParams({ symbol, ...(option && { option }), ...(expiry && { expiry }), ...(until && { until }) })}`),
  getHistory: (days: number) => apiRequest<TradeHistory>(`/api/broker/history?days=${days}`),
  getReplay: (at: string) => apiRequest<Replay>(`/api/broker/replay?${new URLSearchParams({ at })}`),
  getCard: (symbol: string, c: PlayCard['card']) =>
    apiRequest<CardInRupees>(`/api/broker/card?${new URLSearchParams({ symbol, option: c.option!, expiry: c.expiry!, entry: String(c.entry), stop: String(c.stop), play: String(c.play) })}`),
  getOutlook: () => apiRequest<Outlook>('/api/broker/outlook'),
  getWatched: () => apiRequest<TodaysPlays[]>('/api/broker/watched'),
  getWide: () => apiRequest<Wide>('/api/broker/wide'),
  getJournal: () => apiRequest<Journal>('/api/broker/journal'),
  getMyResults: (asked: Record<string, string>) => apiRequest<BrokerResults>(`/api/history/mine?${new URLSearchParams(asked)}`),
  readMyTrades: () => apiRequest<HistoryTaken>('/api/history/read', { method: 'POST' }),
  addStatement: (file: File) => apiRequest<HistoryTaken>('/api/history/statement', { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } }),
  deleteMyHistory: (account: string) => apiRequest<{ deleted: boolean }>(`/api/history/mine/${encodeURIComponent(account)}`, { method: 'DELETE' }),
  setStudyConsent: (given: boolean) => apiRequest<{ consent: boolean }>('/api/history/consent', { method: 'POST', body: JSON.stringify({ given }) }),
  getPublicResults: () => apiRequest<PublicResults>('/api/public/performance'),
  previewPublicResults: () => apiRequest<PublicResults>('/api/history/preview'),
  openPublicResults: (open: boolean) => apiRequest<PublicResults>('/api/history/open', { method: 'POST', body: JSON.stringify({ open }) }),
  getPaperTest: () => apiRequest<PaperTestView>('/api/broker/paper-test'),
  startPaperTest: () => apiRequest<PaperTestView>('/api/broker/paper-test/start', { method: 'POST' }),
  getEvents: () => apiRequest<AuditEvent[]>('/api/broker/events'),
  getSystemHealth: () => apiRequest<SystemHealth>('/api/system/health'),
  getResultStudy: () => apiRequest<ResultStudy>('/api/history/study'),
  getAi: () => apiRequest<{ model: string | null }>('/api/broker/ai'),
  askAi: (question: string) => apiRequest<AiAnswer>('/api/broker/ai', { method: 'POST', body: JSON.stringify({ question }) }),
  getTodaysPlays: () => apiRequest<TodaysPlays>('/api/broker/plays'),
  getDelayedDay: () => apiRequest<DelayedDay>('/api/market/delayed'),
  getMissedTrades: () => apiRequest<Missed>('/api/broker/missed'),
  getOptionChain: (symbol: string, expiry: string) => apiRequest<OptionChain>(`/api/broker/option-chain?${new URLSearchParams({ symbol, ...(expiry && { expiry }) })}`),
  getFunds: () => apiRequest<Funds>('/api/broker/funds'),
  getLivePrices: () => apiRequest<LivePrices>('/api/broker/prices'),

  getAuthOptions: () => apiRequest<{ signInReady: boolean; registrationReady: boolean }>('/api/auth/options'),
  logout: () => post<{ ok: true }>('/api/auth/logout'),
  getProfile: () => apiRequest<{ profile: TraderProfile | null }>('/api/profile'),
  saveTradingSetup: (body: TradingSetupInput) => post<{ profile: TraderProfile }>('/api/profile', body),
  getBrokers: () => apiRequest<BrokerOverview>('/api/brokers'),
  disconnectBroker: (id: string) => post<BrokerOverview>('/api/brokers/disconnect', { id }),
  chooseDataSource: (index: string, id: string) => post<BrokerOverview>('/api/brokers/source', { index, id }),
  finishBrokerStep: () => post<{ ok: true }>('/api/brokers/continue'),
  getMarketPrices: () => apiRequest<MarketPrices>('/api/market/prices'),

  getDeskState: () =>
    apiRequest<{
      desk: UserDeskState;
      stories: SuccessStory[];
      productFeedback: ProductFeedbackItem[];
      telemetry: AiTelemetrySnapshot;
    }>('/api/desk/state'),

  toggleKillSwitch: () =>
    apiRequest<{ desk: UserDeskState; notice: { type: 'ok' | 'warn'; text: string } }>(
      '/api/desk/kill-switch',
      { method: 'POST' }
    ),

  adjustAuthorizedAllocation: (nextAmountInr: number) =>
    apiRequest<{ desk: UserDeskState; notice: { type: 'ok' | 'warn'; text: string } }>(
      '/api/desk/capital/allocation',
      { method: 'POST', body: JSON.stringify({ nextAmountInr }) }
    ),

  updateDeploymentConfig: (patch: Partial<CapitalDeploymentConfig>) =>
    apiRequest<{ desk: UserDeskState }>('/api/desk/capital/config', {
      method: 'POST',
      body: JSON.stringify({ patch }),
    }),

  updateStrategy: (id: string, patch: Partial<StrategyAllocation>) =>
    apiRequest<{ desk: UserDeskState }>('/api/desk/strategies/update', {
      method: 'POST',
      body: JSON.stringify({ id, patch }),
    }),

  runAutomatedCycle: () =>
    apiRequest<{ desk: UserDeskState; notice: { type: 'ok' | 'warn'; text: string } }>(
      '/api/desk/automation/run-cycle',
      { method: 'POST' }
    ),

  confirmReservationFill: (reservationId: string, partialRatio = 1) =>
    apiRequest<{ desk: UserDeskState; notice: { type: 'ok' | 'warn'; text: string } }>(
      `/api/desk/reservations/${encodeURIComponent(reservationId)}/fill`,
      { method: 'POST', body: JSON.stringify({ partialRatio }) }
    ),

  releaseReservation: (reservationId: string) =>
    apiRequest<{ desk: UserDeskState; notice: { type: 'ok' | 'warn'; text: string } }>(
      `/api/desk/reservations/${encodeURIComponent(reservationId)}/release`,
      { method: 'POST' }
    ),

  executePaperOpportunity: (opportunity: TradeOpportunity) =>
    apiRequest<{ desk: UserDeskState; notice: { type: 'ok' | 'warn'; text: string } }>(
      '/api/desk/orders/paper',
      { method: 'POST', body: JSON.stringify({ opportunity }) }
    ),

  syncBasketLegs: (basketLegs: UserDeskState['basketLegs']) =>
    apiRequest<{ desk: UserDeskState }>('/api/desk/basket/sync', {
      method: 'POST',
      body: JSON.stringify({ basketLegs }),
    }),

  executeBasketPaper: (basketLegs: UserDeskState['basketLegs']) =>
    apiRequest<{ desk: UserDeskState; notice: { type: 'ok' | 'warn'; text: string } }>(
      '/api/desk/basket/execute',
      { method: 'POST', body: JSON.stringify({ basketLegs }) }
    ),

  scalePosition: (posId: string, addLots: number, confirmedBreakout: boolean) =>
    apiRequest<{ desk: UserDeskState; notice: { type: 'ok' | 'warn'; text: string } }>(
      `/api/desk/positions/${encodeURIComponent(posId)}/scale`,
      { method: 'POST', body: JSON.stringify({ addLots, confirmedBreakout }) }
    ),

  adjustPositionLtp: (posId: string, delta: number) =>
    apiRequest<{ desk: UserDeskState }>(`/api/desk/positions/${encodeURIComponent(posId)}/ltp`, {
      method: 'POST',
      body: JSON.stringify({ delta }),
    }),

  exitPosition: (posId: string, exitLots: number) =>
    apiRequest<{ desk: UserDeskState; notice: { type: 'ok' | 'warn'; text: string } }>(
      `/api/desk/positions/${encodeURIComponent(posId)}/exit`,
      { method: 'POST', body: JSON.stringify({ exitLots }) }
    ),

  emergencySquareOffAll: () =>
    apiRequest<{ desk: UserDeskState; notice: { type: 'ok' | 'warn'; text: string } }>(
      '/api/desk/positions/square-off-all',
      { method: 'POST' }
    ),

  updateLimits: (payload: { profile?: RiskProfile; patch?: Partial<RiskLimits> }) =>
    apiRequest<{ desk: UserDeskState }>('/api/desk/limits', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateMood: (mood: PsychologyLog['selfAssessmentMood']) =>
    apiRequest<{ desk: UserDeskState; notice?: { type: 'ok' | 'warn'; text: string } }>(
      '/api/desk/psychology/mood',
      { method: 'POST', body: JSON.stringify({ mood }) }
    ),

  toggleBroker: (payload: {
    id: BrokerConnection['id'];
    action: 'connection' | 'permission';
    perm?: 'marketDataPerm' | 'portfolioPerm' | 'orderPlacementPerm';
  }) =>
    apiRequest<{ desk: UserDeskState }>('/api/desk/brokers/toggle', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleWatchlist: (id: string) =>
    apiRequest<{ desk: UserDeskState }>('/api/desk/watchlist/toggle', {
      method: 'POST',
      body: JSON.stringify({ id }),
    }),
};
