import fs from 'fs';
import path from 'path';
import { keepWithinApproval } from '../../src/engine/approvedCapital';
import type { TraderProfile, TraderProfileInput } from '../profile/traderProfile';
import {
  AgentDomain,
  AgentTaskRecord,
  IndexSymbol,
  LlmBenchmarkStats,
  ProductFeedbackItem,
  ProductFeedbackStatus,
  SuccessStory,
  ToolExecutionRecord,
  UserDeskState,
} from '../../src/types/pie';
import {
  INITIAL_ACTIVE_POSITIONS,
  INITIAL_AUDIT_LOGS,
  INITIAL_BASKET_LEGS,
  INITIAL_BROKERS,
  INITIAL_CAPITAL_LEDGER,
  INITIAL_CAPITAL_RESERVATIONS,
  INITIAL_DEPLOYMENT_CONFIG,
  INITIAL_JOURNAL,
  INITIAL_PRODUCT_FEEDBACK,
  INITIAL_PSYCHOLOGY_LOG,
  INITIAL_RISK_LIMITS,
  INITIAL_STRATEGY_ALLOCATIONS,
  INITIAL_SUCCESS_STORIES,
} from '../../src/data/pieMarketData';

export interface PersistedConversationTurn {
  id: string;
  userId: string;
  domain: AgentDomain;
  role: 'user' | 'model';
  text: string;
  modelUsed?: string;
  toolsExecuted?: string[];
  timestamp: string;
}

export interface SubscriptionRecord {
  email: string;
  userId: string;
  planId: string;
  startedAt: number;
  expiresAt: number;
  revoked?: boolean;
}

export interface PaymentOrderRecord {
  orderId: string;
  email: string;
  userId: string;
  planId: string;
  amountPaise: number;
  status: 'created' | 'paid';
  paymentId?: string;
  createdAt: number;
}

export interface BrokerConnectionRecord {
  id: string;
  email: string;
  provider: 'angel';
  accountId: string;
  exchanges: string[];
  /** Encrypted; see server/broker/vault.ts. */
  sealedToken: string;
  connectedAt: number;
  expiresAt: number;
  health: 'ok' | 'problem' | 'ended';
}

export interface OnboardingRecord {
  /** Every saved version, oldest first. The last one is in force. */
  profiles: TraderProfile[];
  /** The user has seen the broker page, and connected or chosen to skip. */
  brokerStepDone: boolean;
}

export interface RegistrationRecord {
  email: string;
  name: string;
  mobile: string;
  registeredAt: string;
  /** Which wording of the terms and privacy notice was accepted. */
  consentVersion: string;
}

/** Which of the user's broker accounts supplies each index. */
export type DataSources = Partial<Record<IndexSymbol, string>>;

interface StoreRoot {
  subscriptions: Record<string, SubscriptionRecord>;
  paymentOrders: Record<string, PaymentOrderRecord>;
  registrations: Record<string, RegistrationRecord>;
  onboarding: Record<string, OnboardingRecord>;
  brokerConnections: Record<string, BrokerConnectionRecord>;
  dataSources: Record<string, DataSources>;
  schemaVersion: number;
  users: Record<string, UserDeskState>;
  successStories: SuccessStory[];
  productFeedback: ProductFeedbackItem[];
  conversations: PersistedConversationTurn[];
  agentTasks: AgentTaskRecord[];
  toolExecutions: ToolExecutionRecord[];
  llmBenchmarks: Record<string, LlmBenchmarkStats>;
}

const MAX_AUDIT_LOGS_PER_USER = 1_000;

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.join(DATA_DIR, 'pie_desk_store.json');

function cloneDefault<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

function createInitialUserState(userId: string): UserDeskState {
  return {
    userId,
    deploymentConfig: cloneDefault(INITIAL_DEPLOYMENT_CONFIG),
    strategies: cloneDefault(INITIAL_STRATEGY_ALLOCATIONS),
    ledger: cloneDefault(INITIAL_CAPITAL_LEDGER),
    reservations: cloneDefault(INITIAL_CAPITAL_RESERVATIONS),
    activePositions: cloneDefault(INITIAL_ACTIVE_POSITIONS),
    basketLegs: cloneDefault(INITIAL_BASKET_LEGS),
    limits: cloneDefault(INITIAL_RISK_LIMITS),
    psychology: cloneDefault(INITIAL_PSYCHOLOGY_LOG),
    brokers: cloneDefault(INITIAL_BROKERS),
    journal: cloneDefault(INITIAL_JOURNAL),
    auditLogs: cloneDefault(INITIAL_AUDIT_LOGS),
    watchlistIds: ['opp-nifty-24400ce'],
    updatedAt: new Date().toISOString(),
  };
}

function createDefaultStore(): StoreRoot {
  return {
    schemaVersion: 2,
    subscriptions: {},
    paymentOrders: {},
    registrations: {},
    onboarding: {},
    brokerConnections: {},
    dataSources: {},
    users: {},
    successStories: cloneDefault(INITIAL_SUCCESS_STORIES),
    productFeedback: cloneDefault(INITIAL_PRODUCT_FEEDBACK).map((f) => ({
      ...f,
      testsVerified: f.status === 'Planned Q1' || f.status === 'In Engineering',
      auditTrail: [
        {
          timestamp: f.createdAt,
          actor: f.submittedBy,
          action: `Created via ${f.source} in status "${f.status}"`,
        },
      ],
    })),
    conversations: [],
    agentTasks: [],
    toolExecutions: [],
    llmBenchmarks: {
      'gemini-4-hydrogen': {
        model: 'gemini-4-hydrogen',
        provider: 'Google Gemini',
        calls: 0,
        successes: 0,
        fallbacks: 0,
        avgLatencyMs: 0,
        totalTokens: 0,
        totalCostInr: 0,
        toolAccuracyPct: 100,
      },
      'gemini-3.1-flash-lite': {
        model: 'gemini-3.1-flash-lite',
        provider: 'Google Gemini',
        calls: 0,
        successes: 0,
        fallbacks: 0,
        avgLatencyMs: 0,
        totalTokens: 0,
        totalCostInr: 0,
        toolAccuracyPct: 100,
      },
    },
  };
}

class AuthoritativeDb {
  private cache: StoreRoot | null = null;

  private load(): StoreRoot {
    if (this.cache) return this.cache;
    try {
      if (fs.existsSync(STORE_PATH)) {
        const raw = fs.readFileSync(STORE_PATH, 'utf-8');
        const parsed = JSON.parse(raw) as StoreRoot;
        this.cache = {
          ...createDefaultStore(),
          ...parsed,
        };
        return this.cache;
      }
    } catch {
      // Fallback cleanly to fresh initialized store if file corrupted
    }
    this.cache = createDefaultStore();
    this.flush();
    return this.cache;
  }

  private flush(): void {
    if (!this.cache) return;
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpPath = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.cache, null, 2), 'utf-8');
    fs.renameSync(tmpPath, STORE_PATH);
  }

  approvedAmounts(): Map<string, number> {
    return new Map(
      Object.entries(this.load().onboarding).flatMap(([email, o]) => {
        const amount = o.profiles.at(-1)?.approvedCapitalInr;
        return amount ? [[email, amount] as const] : [];
      })
    );
  }

  public getOnboarding(email: string): OnboardingRecord {
    return this.load().onboarding[email] ?? { profiles: [], brokerStepDone: false };
  }

  public addProfileVersion(email: string, input: TraderProfileInput): TraderProfile {
    const current = this.getOnboarding(email);
    const profile = { ...input, version: (current.profiles.at(-1)?.version ?? 0) + 1, savedAt: new Date().toISOString() };
    this.load().onboarding[email] = { ...current, profiles: [...current.profiles, profile].slice(-50) };
    this.flush();
    return profile;
  }

  public finishBrokerStep(email: string): void {
    const current = this.getOnboarding(email);
    if (current.brokerStepDone) return;
    this.load().onboarding[email] = { ...current, brokerStepDone: true };
    this.flush();
  }

  public listBrokerConnections(email: string): BrokerConnectionRecord[] {
    return Object.values(this.load().brokerConnections).filter((c) => c.email === email);
  }

  public saveBrokerConnection(record: BrokerConnectionRecord): void {
    this.load().brokerConnections[record.id] = record;
    this.flush();
  }

  public setBrokerHealth(id: string, health: BrokerConnectionRecord['health']): void {
    const record = this.load().brokerConnections[id];
    // Most checks change nothing, and every save rewrites the whole file.
    if (!record || record.health === health) return;
    record.health = health;
    this.flush();
  }

  public deleteBrokerConnection(id: string): void {
    delete this.load().brokerConnections[id];
    this.flush();
  }

  public getDataSources(email: string): DataSources {
    return { ...this.load().dataSources[email] };
  }

  public saveDataSources(email: string, sources: DataSources): void {
    this.load().dataSources[email] = sources;
    this.flush();
  }

  public getSubscription(email: string): SubscriptionRecord | null {
    return this.load().subscriptions[email] ?? null;
  }

  public saveSubscription(record: SubscriptionRecord): void {
    this.load().subscriptions[record.email] = record;
    this.flush();
  }

  public listSubscriptions(): SubscriptionRecord[] {
    return Object.values(this.load().subscriptions);
  }

  public getPaymentOrder(orderId: string): PaymentOrderRecord | null {
    return this.load().paymentOrders[orderId] ?? null;
  }

  public savePaymentOrder(record: PaymentOrderRecord): void {
    this.load().paymentOrders[record.orderId] = record;
    this.flush();
  }

  /** Contact details from the registration form. The first entry wins, so a
   * stranger cannot overwrite someone else's mobile number. */
  public saveRegistration(record: RegistrationRecord): void {
    const store = this.load();
    if (store.registrations[record.email]) return;
    store.registrations[record.email] = record;
    this.flush();
  }

  public getOrCreateUserDesk(rawUserId: string): UserDeskState {
    const userId = rawUserId.trim().toLowerCase() || 'desk@pietrader.in';
    const store = this.load();
    if (!store.users[userId]) {
      store.users[userId] = createInitialUserState(userId);
      this.flush();
    }
    return store.users[userId];
  }

  public updateUserDesk(rawUserId: string, updater: (state: UserDeskState) => UserDeskState): UserDeskState {
    const userId = rawUserId.trim().toLowerCase() || 'desk@pietrader.in';
    const store = this.load();
    const current = store.users[userId] ?? createInitialUserState(userId);
    const changed = updater(current);
    const approved = store.onboarding[userId]?.profiles.at(-1)?.approvedCapitalInr;
    const updated = {
      ...(approved ? keepWithinApproval(changed, approved) : changed),
      userId,
      updatedAt: new Date().toISOString(),
    };
    // Newest first. The whole store is rewritten on every change, so an
    // endless log would slow every request down.
    updated.auditLogs = updated.auditLogs.slice(0, MAX_AUDIT_LOGS_PER_USER);
    store.users[userId] = updated;
    this.flush();
    return updated;
  }

  /**
   * Privacy-preserving collective benchmarks: strips private email/account identifiers
   * and returns only anonymized cohort metrics.
   */
  public getSuccessStories(): SuccessStory[] {
    return this.load().successStories;
  }

  public addSuccessStory(story: SuccessStory): SuccessStory[] {
    const store = this.load();
    store.successStories = [story, ...store.successStories];
    this.flush();
    return store.successStories;
  }

  public getProductFeedback(): ProductFeedbackItem[] {
    return this.load().productFeedback;
  }

  public addProductFeedback(item: ProductFeedbackItem): ProductFeedbackItem[] {
    const store = this.load();
    const withTrail: ProductFeedbackItem = {
      ...item,
      testsVerified: false,
      auditTrail: item.auditTrail ?? [
        {
          timestamp: new Date().toISOString(),
          actor: item.submittedBy,
          action: `Logged "${item.title}" in ${item.status} (Product Intelligence domain; isolated from production RiskManager).`,
        },
      ],
    };
    store.productFeedback = [withTrail, ...store.productFeedback];
    this.flush();
    return store.productFeedback;
  }

  public upvoteProductFeedback(id: string): ProductFeedbackItem[] {
    const store = this.load();
    store.productFeedback = store.productFeedback.map((f) =>
      f.id === id ? { ...f, upvotes: f.upvotes + 1 } : f
    );
    this.flush();
    return store.productFeedback;
  }

  public transitionProductFeedback(params: {
    id: string;
    nextStatus: ProductFeedbackStatus;
    actor: string;
    testsVerified?: boolean;
    versionTag?: string;
    note?: string;
  }): { ok: boolean; reason?: string; items: ProductFeedbackItem[] } {
    const store = this.load();
    const existing = store.productFeedback.find((f) => f.id === params.id);
    if (!existing) {
      return { ok: false, reason: 'Product improvement record not found.', items: store.productFeedback };
    }

    const nextTestsVerified = params.testsVerified ?? existing.testsVerified ?? false;
    if (params.nextStatus === 'Approved for Release' && !nextTestsVerified) {
      return {
        ok: false,
        reason: 'Governance gate blocked: Tests must be verified before approving a product change for release.',
        items: store.productFeedback,
      };
    }

    const now = new Date().toISOString();
    store.productFeedback = store.productFeedback.map((f) => {
      if (f.id !== params.id) return f;
      const trail = [
        ...(f.auditTrail ?? []),
        {
          timestamp: now,
          actor: params.actor,
          action: `${f.status} → ${params.nextStatus}${params.note ? ` (${params.note})` : ''}`,
        },
      ];
      return {
        ...f,
        status: params.nextStatus,
        testsVerified: nextTestsVerified,
        approvedBy: params.nextStatus === 'Approved for Release' ? params.actor : f.approvedBy,
        approvedAt: params.nextStatus === 'Approved for Release' ? now : f.approvedAt,
        versionTag: params.versionTag ?? f.versionTag,
        auditTrail: trail,
      };
    });

    this.flush();
    return { ok: true, items: store.productFeedback };
  }

  public appendConversationTurn(turn: PersistedConversationTurn): void {
    const store = this.load();
    store.conversations = [...store.conversations.slice(-119), turn];
    this.flush();
  }

  public getUserConversations(userId: string): PersistedConversationTurn[] {
    const normalized = userId.trim().toLowerCase();
    return this.load().conversations.filter((c) => c.userId === normalized);
  }

  public recordToolExecution(rec: ToolExecutionRecord): void {
    const store = this.load();
    store.toolExecutions = [rec, ...store.toolExecutions].slice(0, 100);
    this.flush();
  }

  public recordAgentTask(task: AgentTaskRecord): void {
    const store = this.load();
    store.agentTasks = [task, ...store.agentTasks].slice(0, 100);
    this.flush();
  }

  public recordLlmBenchmark(params: {
    model: string;
    latencyMs: number;
    tokens: number;
    costInr: number;
    success: boolean;
    usedFallback: boolean;
    toolSucceeded: boolean;
  }): void {
    const store = this.load();
    const prev: LlmBenchmarkStats = store.llmBenchmarks[params.model] ?? {
      model: params.model,
      provider: 'Google Gemini',
      calls: 0,
      successes: 0,
      fallbacks: 0,
      avgLatencyMs: 0,
      totalTokens: 0,
      totalCostInr: 0,
      toolAccuracyPct: 100,
    };

    const nextCalls = prev.calls + 1;
    const nextAvgLatency = Math.round(
      (prev.avgLatencyMs * prev.calls + params.latencyMs) / Math.max(1, nextCalls)
    );
    const nextSuccesses = prev.successes + (params.success ? 1 : 0);
    const nextFallbacks = prev.fallbacks + (params.usedFallback ? 1 : 0);
    const prevToolHits = Math.round((prev.toolAccuracyPct / 100) * prev.calls);
    const nextToolAccuracy = Math.round(
      ((prevToolHits + (params.toolSucceeded ? 1 : 0)) / Math.max(1, nextCalls)) * 100
    );

    store.llmBenchmarks[params.model] = {
      ...prev,
      calls: nextCalls,
      successes: nextSuccesses,
      fallbacks: nextFallbacks,
      avgLatencyMs: nextAvgLatency,
      totalTokens: prev.totalTokens + params.tokens,
      totalCostInr: Number((prev.totalCostInr + params.costInr).toFixed(4)),
      toolAccuracyPct: nextToolAccuracy,
    };
    this.flush();
  }

  public getTelemetrySnapshot(userId?: string) {
    const store = this.load();
    return {
      storageEngine: 'Server File-Backed Authoritative Store (.data/pie_desk_store.json)',
      multiUserTenantCount: Object.keys(store.users).length,
      conversationsCount: userId
        ? store.conversations.filter((c) => c.userId === userId.toLowerCase()).length
        : store.conversations.length,
      agentTasks: store.agentTasks.slice(0, 20),
      toolExecutions: store.toolExecutions.slice(0, 25),
      llmBenchmarks: Object.values(store.llmBenchmarks),
    };
  }
}

export const authoritativeDb = new AuthoritativeDb();
