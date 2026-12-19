/** Reads and writes everything the website stores. The tables are in ./migrations. */
import { keepWithinApproval } from '../../src/engine/approvedCapital';
import type { TraderProfile, TraderProfileInput } from '../profile/traderProfile';
import { rows, transaction, type Sql } from './db';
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

/** Which of the user's broker accounts supplies each index. */
export type DataSources = Partial<Record<IndexSymbol, string>>;

const MAX_AUDIT_LOGS_PER_USER = 1_000;
const ms = (value: Date) => value.getTime();
const at = (value: number) => new Date(value);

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

function initialFeedback(): ProductFeedbackItem[] {
  return cloneDefault(INITIAL_PRODUCT_FEEDBACK).map((f) => ({
    ...f,
    testsVerified: f.status === 'Planned Q1' || f.status === 'In Engineering',
    auditTrail: [{ timestamp: f.createdAt, actor: f.submittedBy, action: `Created via ${f.source} in status "${f.status}"` }],
  }));
}

interface ProfileRow {
  version: number;
  approved_capital_inr: string | null;
  experience: TraderProfile['experience'];
  instruments: IndexSymbol[];
  timeframe: TraderProfile['timeframe'];
  risk_preference: TraderProfile['riskPreference'];
  max_trades_per_day: number;
  avoid_expiry_day: boolean;
  avoid_overnight: boolean;
  ai_style: TraderProfile['aiStyle'];
  trading_style: TraderProfile['tradingStyle'];
  saved_at: Date;
}

const toProfile = (row: ProfileRow): TraderProfile => ({
  version: row.version,
  approvedCapitalInr: Number(row.approved_capital_inr ?? 0),
  experience: row.experience,
  instruments: row.instruments,
  timeframe: row.timeframe,
  riskPreference: row.risk_preference,
  maxTradesPerDay: row.max_trades_per_day,
  avoidExpiryDay: row.avoid_expiry_day,
  avoidOvernight: row.avoid_overnight,
  aiStyle: row.ai_style,
  tradingStyle: row.trading_style,
  savedAt: row.saved_at.toISOString(),
});

interface SubscriptionRow {
  email: string;
  kc_user_id: string;
  plan_id: string;
  started_at: Date;
  expires_at: Date;
  revoked: boolean;
}

const toSubscription = (row: SubscriptionRow): SubscriptionRecord => ({
  email: row.email,
  userId: row.kc_user_id,
  planId: row.plan_id,
  startedAt: ms(row.started_at),
  expiresAt: ms(row.expires_at),
  revoked: row.revoked,
});

/** The user's workspace, locked until the transaction ends so that two clicks
 * at once cannot overwrite each other. */
async function lockedDesk(sql: Sql, email: string): Promise<UserDeskState> {
  await sql.query('INSERT INTO user_desk (email, state) VALUES ($1, $2) ON CONFLICT DO NOTHING', [email, createInitialUserState(email)]);
  const found = await sql.query<{ state: UserDeskState }>('SELECT state FROM user_desk WHERE email = $1 FOR UPDATE', [email]);
  return found.rows[0].state;
}

const clean = (email: string) => email.trim().toLowerCase();

class AuthoritativeDb {
  /** The sample stories and ideas every new installation starts with. */
  public async seed(): Promise<void> {
    for (const story of cloneDefault(INITIAL_SUCCESS_STORIES).reverse()) {
      await rows('INSERT INTO success_story (id, story) VALUES ($1, $2) ON CONFLICT DO NOTHING', [story.id, story]);
    }
    for (const item of initialFeedback().reverse()) {
      await rows('INSERT INTO product_feedback (id, item) VALUES ($1, $2) ON CONFLICT DO NOTHING', [item.id, item]);
    }
  }

  // ---------- Accounts ----------
  /** Called after a sign-in with a verified email. */
  public async activateAccount(email: string, name: string, userId: string): Promise<void> {
    await rows(
      `INSERT INTO account (email, name, kc_user_id, status, verified_at) VALUES ($1, $2, $3, 'active', now())
       ON CONFLICT (email) DO UPDATE SET kc_user_id = excluded.kc_user_id, status = 'active', suspended_at = NULL,
         verified_at = COALESCE(account.verified_at, now()), name = COALESCE(NULLIF(account.name, ''), excluded.name)`,
      [clean(email), name, userId]
    );
  }

  public async approvedAmounts(): Promise<Map<string, number>> {
    const found = await rows<{ email: string; approved_capital_inr: string | null }>(
      'SELECT DISTINCT ON (email) email, approved_capital_inr FROM trader_profile ORDER BY email, version DESC'
    );
    return new Map(found.filter((row) => Number(row.approved_capital_inr) > 0).map((row) => [row.email, Number(row.approved_capital_inr)]));
  }

  public async getOnboarding(email: string): Promise<OnboardingRecord> {
    const [profiles, account] = await Promise.all([
      rows<ProfileRow>('SELECT * FROM trader_profile WHERE email = $1 ORDER BY version', [clean(email)]),
      rows<{ broker_step_done: boolean }>('SELECT broker_step_done FROM account WHERE email = $1', [clean(email)]),
    ]);
    return { profiles: profiles.map(toProfile), brokerStepDone: account[0]?.broker_step_done ?? false };
  }

  public async addProfileVersion(email: string, input: TraderProfileInput): Promise<TraderProfile> {
    return transaction(async (sql) => {
      await sql.query('SELECT 1 FROM account WHERE email = $1 FOR UPDATE', [email]);
      const saved = await sql.query<ProfileRow>(
        `INSERT INTO trader_profile (email, version, approved_capital_inr, experience, instruments, timeframe,
           risk_preference, max_trades_per_day, avoid_expiry_day, avoid_overnight, ai_style, trading_style)
         SELECT $1, COALESCE(max(version), 0) + 1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11 FROM trader_profile WHERE email = $1
         RETURNING *`,
        [email, input.approvedCapitalInr, input.experience, input.instruments, input.timeframe, input.riskPreference,
          input.maxTradesPerDay, input.avoidExpiryDay, input.avoidOvernight, input.aiStyle, input.tradingStyle]
      );
      return toProfile(saved.rows[0]);
    });
  }

  public async finishBrokerStep(email: string): Promise<void> {
    await rows('UPDATE account SET broker_step_done = true WHERE email = $1', [email]);
  }

  // ---------- Broker connections ----------
  public listBrokerConnections(email: string): Promise<BrokerConnectionRecord[]> {
    return this.brokerConnections('email = $1', [email]);
  }

  /** Everybody's that can still be read. For reading each person's own trades after the market; never for a screen. */
  public openBrokerConnections(): Promise<BrokerConnectionRecord[]> {
    return this.brokerConnections("expires_at > now() AND health <> 'ended'", []);
  }

  private async brokerConnections(where: string, values: unknown[]): Promise<BrokerConnectionRecord[]> {
    const found = await rows<{
      id: string; email: string; provider: 'angel'; account_id: string; exchanges: string[]; sealed_token: string;
      connected_at: Date; expires_at: Date; health: BrokerConnectionRecord['health'];
    }>(`SELECT * FROM broker_connection WHERE ${where} ORDER BY connected_at, id`, values);
    return found.map((row) => ({
      id: row.id,
      email: row.email,
      provider: row.provider,
      accountId: row.account_id,
      exchanges: row.exchanges,
      sealedToken: row.sealed_token,
      connectedAt: ms(row.connected_at),
      expiresAt: ms(row.expires_at),
      health: row.health,
    }));
  }

  public async saveBrokerConnection(record: BrokerConnectionRecord): Promise<void> {
    await rows(
      `INSERT INTO broker_connection (id, email, provider, account_id, exchanges, sealed_token, connected_at, expires_at, health)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (id) DO UPDATE SET exchanges = excluded.exchanges, sealed_token = excluded.sealed_token,
         connected_at = excluded.connected_at, expires_at = excluded.expires_at, health = excluded.health`,
      [record.id, record.email, record.provider, record.accountId, record.exchanges, record.sealedToken,
        at(record.connectedAt), at(record.expiresAt), record.health]
    );
  }

  /** Connected once and not removed. Angel One ends its session every day; that does not count as leaving. */
  async hasBroker(email: string): Promise<boolean> {
    return (await rows('SELECT 1 FROM broker_connection WHERE email = $1 LIMIT 1', [email])).length > 0;
  }

  public async setBrokerHealth(id: string, health: BrokerConnectionRecord['health']): Promise<void> {
    await rows('UPDATE broker_connection SET health = $2 WHERE id = $1 AND health <> $2', [id, health]);
  }

  /** Also removes it as a source of prices. */
  public async deleteBrokerConnection(id: string): Promise<void> {
    await rows('DELETE FROM broker_connection WHERE id = $1', [id]);
  }

  public async getDataSources(email: string): Promise<DataSources> {
    const found = await rows<{ index_symbol: IndexSymbol; connection_id: string }>(
      'SELECT index_symbol, connection_id FROM data_source WHERE email = $1', [email]);
    return Object.fromEntries(found.map((row) => [row.index_symbol, row.connection_id]));
  }

  public async setDataSource(email: string, index: IndexSymbol, connectionId: string): Promise<void> {
    await rows(
      `INSERT INTO data_source (email, index_symbol, connection_id) VALUES ($1, $2, $3)
       ON CONFLICT (email, index_symbol) DO UPDATE SET connection_id = excluded.connection_id`,
      [email, index, connectionId]
    );
  }

  // ---------- Plans and payments ----------
  public async getSubscription(email: string): Promise<SubscriptionRecord | null> {
    const [row] = await rows<SubscriptionRow>('SELECT * FROM subscription WHERE email = $1', [email]);
    return row ? toSubscription(row) : null;
  }

  public async saveSubscription(record: SubscriptionRecord): Promise<void> {
    await rows(
      `INSERT INTO subscription (email, kc_user_id, plan_id, started_at, expires_at, revoked) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (email) DO UPDATE SET kc_user_id = excluded.kc_user_id, plan_id = excluded.plan_id,
         started_at = excluded.started_at, expires_at = excluded.expires_at, revoked = excluded.revoked`,
      [record.email, record.userId, record.planId, at(record.startedAt), at(record.expiresAt), record.revoked ?? false]
    );
  }

  /** Plans that have ended while their access is still switched on. */
  public async listEndedSubscriptions(now: number): Promise<SubscriptionRecord[]> {
    return (await rows<SubscriptionRow>('SELECT * FROM subscription WHERE expires_at <= $1 AND NOT revoked', [at(now)])).map(toSubscription);
  }

  public async getPaymentOrder(orderId: string): Promise<PaymentOrderRecord | null> {
    const [row] = await rows<{
      order_id: string; email: string; kc_user_id: string; plan_id: string; amount_paise: number;
      status: PaymentOrderRecord['status']; payment_id: string | null; created_at: Date;
    }>('SELECT * FROM payment_order WHERE order_id = $1', [orderId]);
    if (!row) return null;
    return {
      orderId: row.order_id,
      email: row.email,
      userId: row.kc_user_id,
      planId: row.plan_id,
      amountPaise: row.amount_paise,
      status: row.status,
      paymentId: row.payment_id ?? undefined,
      createdAt: ms(row.created_at),
    };
  }

  public async savePaymentOrder(record: PaymentOrderRecord): Promise<void> {
    await rows(
      `INSERT INTO payment_order (order_id, email, kc_user_id, plan_id, amount_paise, status, payment_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (order_id) DO UPDATE SET status = excluded.status, payment_id = excluded.payment_id`,
      [record.orderId, record.email, record.userId, record.planId, record.amountPaise, record.status, record.paymentId ?? null, at(record.createdAt)]
    );
  }

  // ---------- Workspace ----------
  public async getOrCreateUserDesk(userId: string): Promise<UserDeskState> {
    const email = clean(userId);
    const [found] = await rows<{ state: UserDeskState }>('SELECT state FROM user_desk WHERE email = $1', [email]);
    return found ? found.state : transaction((sql) => lockedDesk(sql, email));
  }

  public async updateUserDesk(userId: string, updater: (state: UserDeskState) => UserDeskState): Promise<UserDeskState> {
    const email = clean(userId);
    return transaction(async (sql) => {
      const changed = updater(await lockedDesk(sql, email));
      const profile = await sql.query<{ approved_capital_inr: string | null }>(
        'SELECT approved_capital_inr FROM trader_profile WHERE email = $1 ORDER BY version DESC LIMIT 1', [email]);
      const approved = Number(profile.rows[0]?.approved_capital_inr ?? 0);
      const updated: UserDeskState = {
        ...(approved ? keepWithinApproval(changed, approved) : changed),
        userId: email,
        updatedAt: new Date().toISOString(),
      };
      updated.auditLogs = updated.auditLogs.slice(0, MAX_AUDIT_LOGS_PER_USER); // Newest first.
      await sql.query('UPDATE user_desk SET state = $2, updated_at = now() WHERE email = $1', [email, updated]);
      return updated;
    });
  }

  // ---------- Shared lists, newest first ----------
  /** Anonymous: no email or account number is ever part of a story. */
  public async getSuccessStories(): Promise<SuccessStory[]> {
    return (await rows<{ story: SuccessStory }>('SELECT story FROM success_story ORDER BY seq DESC')).map((row) => row.story);
  }

  public async addSuccessStory(story: SuccessStory): Promise<SuccessStory[]> {
    await rows('INSERT INTO success_story (id, story) VALUES ($1, $2)', [story.id, story]);
    return this.getSuccessStories();
  }

  public async getProductFeedback(): Promise<ProductFeedbackItem[]> {
    return (await rows<{ item: ProductFeedbackItem }>('SELECT item FROM product_feedback ORDER BY seq DESC')).map((row) => row.item);
  }

  public async addProductFeedback(item: ProductFeedbackItem): Promise<ProductFeedbackItem[]> {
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
    await rows('INSERT INTO product_feedback (id, item) VALUES ($1, $2)', [item.id, withTrail]);
    return this.getProductFeedback();
  }

  public async upvoteProductFeedback(id: string): Promise<ProductFeedbackItem[]> {
    await rows(`UPDATE product_feedback SET item = jsonb_set(item, '{upvotes}', to_jsonb((item->>'upvotes')::int + 1)) WHERE id = $1`, [id]);
    return this.getProductFeedback();
  }

  public async transitionProductFeedback(params: {
    id: string;
    nextStatus: ProductFeedbackStatus;
    actor: string;
    testsVerified?: boolean;
    versionTag?: string;
    note?: string;
  }): Promise<{ ok: boolean; reason?: string; items: ProductFeedbackItem[] }> {
    const reason = await transaction(async (sql) => {
      const found = await sql.query<{ item: ProductFeedbackItem }>('SELECT item FROM product_feedback WHERE id = $1 FOR UPDATE', [params.id]);
      const existing = found.rows[0]?.item;
      if (!existing) return 'Product improvement record not found.';
      const testsVerified = params.testsVerified ?? existing.testsVerified ?? false;
      const approving = params.nextStatus === 'Approved for Release';
      if (approving && !testsVerified) {
        return 'Governance gate blocked: Tests must be verified before approving a product change for release.';
      }
      const now = new Date().toISOString();
      const next: ProductFeedbackItem = {
        ...existing,
        status: params.nextStatus,
        testsVerified,
        approvedBy: approving ? params.actor : existing.approvedBy,
        approvedAt: approving ? now : existing.approvedAt,
        versionTag: params.versionTag ?? existing.versionTag,
        auditTrail: [
          ...(existing.auditTrail ?? []),
          { timestamp: now, actor: params.actor, action: `${existing.status} → ${params.nextStatus}${params.note ? ` (${params.note})` : ''}` },
        ],
      };
      await sql.query('UPDATE product_feedback SET item = $2 WHERE id = $1', [params.id, next]);
      return undefined;
    });
    return { ok: reason === undefined, reason, items: await this.getProductFeedback() };
  }

  // ---------- AI records ----------
  public async appendConversationTurn(turn: PersistedConversationTurn): Promise<void> {
    await rows(
      `INSERT INTO conversation_turn (email, domain, role, text, model_used, tools_executed, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [clean(turn.userId), turn.domain, turn.role, turn.text, turn.modelUsed ?? null, turn.toolsExecuted ?? null, turn.timestamp]
    );
  }

  public async recordToolExecution(rec: ToolExecutionRecord): Promise<void> {
    await rows('INSERT INTO tool_execution (execution) VALUES ($1)', [rec]);
  }

  public async recordAgentTask(task: AgentTaskRecord): Promise<void> {
    await rows('INSERT INTO agent_task (task) VALUES ($1)', [task]);
  }

  public async recordLlmBenchmark(params: {
    model: string;
    latencyMs: number;
    tokens: number;
    costInr: number;
    success: boolean;
    usedFallback: boolean;
    toolSucceeded: boolean;
  }): Promise<void> {
    const empty: LlmBenchmarkStats = {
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
    await transaction(async (sql) => {
      await sql.query('INSERT INTO llm_benchmark (model, stats) VALUES ($1, $2) ON CONFLICT DO NOTHING', [params.model, empty]);
      const prev = (await sql.query<{ stats: LlmBenchmarkStats }>('SELECT stats FROM llm_benchmark WHERE model = $1 FOR UPDATE', [params.model])).rows[0].stats;
      const calls = prev.calls + 1;
      const toolHits = Math.round((prev.toolAccuracyPct / 100) * prev.calls) + (params.toolSucceeded ? 1 : 0);
      const next: LlmBenchmarkStats = {
        ...prev,
        calls,
        successes: prev.successes + (params.success ? 1 : 0),
        fallbacks: prev.fallbacks + (params.usedFallback ? 1 : 0),
        avgLatencyMs: Math.round((prev.avgLatencyMs * prev.calls + params.latencyMs) / calls),
        totalTokens: prev.totalTokens + params.tokens,
        totalCostInr: Number((prev.totalCostInr + params.costInr).toFixed(4)),
        toolAccuracyPct: Math.round((toolHits / calls) * 100),
      };
      await sql.query('UPDATE llm_benchmark SET stats = $2 WHERE model = $1', [params.model, next]);
    });
  }

  public async getTelemetrySnapshot(userId: string) {
    const [counts, tasks, tools, models] = await Promise.all([
      rows<{ users: number; turns: number }>(
        'SELECT (SELECT count(*)::int FROM user_desk) AS users, (SELECT count(*)::int FROM conversation_turn WHERE email = $1) AS turns',
        [clean(userId)]
      ),
      rows<{ task: AgentTaskRecord }>('SELECT task FROM agent_task ORDER BY seq DESC LIMIT 20'),
      rows<{ execution: ToolExecutionRecord }>('SELECT execution FROM tool_execution ORDER BY seq DESC LIMIT 25'),
      rows<{ stats: LlmBenchmarkStats }>('SELECT stats FROM llm_benchmark ORDER BY model'),
    ]);
    return {
      storageEngine: 'PostgreSQL (schema app)',
      multiUserTenantCount: counts[0].users,
      conversationsCount: counts[0].turns,
      agentTasks: tasks.map((row) => row.task),
      toolExecutions: tools.map((row) => row.execution),
      llmBenchmarks: models.map((row) => row.stats),
    };
  }
}

export const authoritativeDb = new AuthoritativeDb();
