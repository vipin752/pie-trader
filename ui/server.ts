import express, { NextFunction, Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import {
  ActivePosition,
  BackendConnectionConfig,
  BasketLeg,
  IndexSymbol,
  ProductFeedbackCategory,
  ProductFeedbackStatus,
  PsychologyLog,
  RiskProfile,
  TradeOpportunity,
  UserSession,
} from './src/types/pie';
import { INDICES_MASTER, INITIAL_OPPORTUNITIES } from './src/data/pieMarketData';
import {
  RISK_PROFILE_PRESETS,
  estimateOptionRoundTripCosts,
  validateBasketWithRiskManager,
} from './src/engine/pieEngine';
import {
  calculateStrategyLotSize,
  checkLiveAutomationPrerequisites,
  getCapitalDeploymentSummary,
  reconcilePartialOrFullFill,
  releaseOrRejectReservation,
  reserveCapitalAtomically,
  selectBestAutomatedOpportunity,
  validateAuthorizedAllocationChange,
} from './src/engine/capitalAllocationEngine';
import { authoritativeDb } from './server/store/authoritativeDb';
import { RateLimiter } from './server/auth/rateLimiter';
import {
  beginLogin,
  clearSessionCookie,
  completeLogin,
  cookie,
  endSession,
  getGatewayAccess,
  isLoginConfigured,
  isOwner,
  isSecure,
  readCookie,
  readSessionToken,
  resolveAppBaseUrl,
  sessionCookie,
  verifySessionToken,
  WORKSPACE_PERMISSION,
} from './server/auth/authService';
import { brokerLogin, brokerStatus, gateway, GatewayError, livePrices } from './server/broker/angelOne';
import {
  beginConnection,
  chooseDataSource,
  describeConnections,
  disconnect,
  finishConnection,
  livePricesFor,
} from './server/broker/connections';
import { addStatement, consent, deleteHistory, myResults, openResults, previewResults, publicResults, readAfterTheMarket, readNow, readOwner, study } from './server/history/brokerHistory';
import { describeLogin, forgetLogin, saveLogin } from './server/broker/savedLogin';
import { approve, cancel, history, order, quoteOrder } from './server/broker/manualOrders';
import { newFormKey, sealedOnly } from './server/auth/sealedForm';
import { IdentityServiceError, isRegistrationConfigured } from './server/identity/keycloakAdmin';
import {
  enterCode,
  newBrowserToken,
  register,
  resendCode,
  resumeVerification,
  suspendUnverified,
  VerificationError,
  verificationState,
  VERIFY_WITHIN_HOURS,
} from './server/identity/emailVerification';
import { isMailConfigured } from './server/mail/mailer';
import { migrate } from './server/store/db';
import { dailyLossLimitInr } from './src/engine/approvedCapital';
import { sendApproval, syncApprovals } from './server/risk/riskEngine';
import { applyToLimits, parseProfile } from './server/profile/traderProfile';
import { PLANS } from './server/subscription/plans';
import { paymentsEnabled, publicKeyId, webhookSignatureMatches } from './server/subscription/razorpay';
import {
  activateFreePlan,
  confirmCheckout,
  handleWebhook,
  hasExpired,
  revokeExpired,
  startCheckout,
  SubscriptionError,
  type Account,
} from './server/subscription/subscriptionService';
import {
  productDevelopmentAgent,
  tradingIntelligenceAgent,
} from './server/ai/agentOrchestrator';
import { accessOf, addPerson, changePerson, changeSettings, listPeople, mayConnectBroker, removePerson } from './server/identity/people';
import { signInPages } from './server/auth/signInPages';
import { answer, findModel } from './server/ai/companion';
import { chatWithPlatform, platformHealth } from './server/ai/pieGenAiPlatformBridge';
import {
  fetchSyncedMarketContracts,
  probeBackendServices,
} from './server/connectors/backendBridge';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
// Behind Caddy the visitor's address is in X-Forwarded-For. Only then may it be believed.
if (process.env.PIE_BEHIND_PROXY?.trim() === 'true') app.set('trust proxy', 1);
const PORT = Number(process.env.PORT) || 3000;

// Set by scripts/share.sh, when this computer is shared over one public address.
const keycloakBehindUs = process.env.PIE_SIGN_IN_PAGES_FROM?.trim();
if (keycloakBehindUs) app.use(signInPages(keycloakBehindUs, process.env.APP_URL?.trim() ?? ''));

app.use(
  express.json({
    limit: '1mb',
    // Razorpay signs the exact bytes it sent, so keep them for that one route.
    verify: (req, _res, buf) => {
      if (req.url === '/api/payments/razorpay/webhook') (req as Request & { rawBody?: Buffer }).rawBody = buf;
    },
  })
);

// The session is a cookie, which the browser also attaches to requests that
// other sites start. Changes are therefore accepted only from our own pages.
app.use((req: Request, res: Response, next: NextFunction) => {
  const origin = req.header('origin');
  const changes = req.method !== 'GET' && req.method !== 'HEAD';
  if (changes && origin !== undefined && origin !== resolveAppBaseUrl(req)) {
    res.status(403).json({ error: 'This request did not come from PIE Trader.' });
    return;
  }
  next();
});

interface AuthenticatedRequest extends Request {
  authSession?: UserSession;
  access?: SessionAccess;
}

interface SessionAccess {
  userId: string;
  token: string;
  permissions: string[];
}

function nowIst(): string {
  const d = new Date();
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}:${d.getSeconds().toString().padStart(2, '0')} IST`;
}

type SessionCheck = { ok: true; session: UserSession; access: SessionAccess } | { ok: false; status: number; error: string };

/** A signed PIE session is not enough: the Keycloak login behind it must still
 * be valid, so disabling an account takes effect here too. */
async function checkSession(req: Request): Promise<SessionCheck> {
  const session = verifySessionToken(readSessionToken(req));
  if (!session) return { ok: false, status: 401, error: 'Please sign in.' };
  const access = await getGatewayAccess(session.sid);
  switch (access.status) {
    case 'ok':
      return { ok: true, session, access };
    case 'unavailable':
      return { ok: false, status: 503, error: 'The sign-in service is not reachable. Try again shortly.' };
    default:
      return { ok: false, status: 401, error: 'Your session has ended. Please sign in again.' };
  }
}

const deskQueue = new Map<string, Promise<void>>();

/** One change at a time per user: a route reads the desk, decides, then saves,
 * and a double click must not decide twice on the same numbers. */
function oneAtATime(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET') {
    next();
    return;
  }
  const { userId } = getAuthenticatedUserId(req);
  const turn = (deskQueue.get(userId) ?? Promise.resolve()).then(
    () =>
      new Promise<void>((done) => {
        res.once('close', done);
        if (res.destroyed) done();
        else next();
      })
  );
  deskQueue.set(userId, turn);
  void turn.then(() => {
    if (deskQueue.get(userId) === turn) deskQueue.delete(userId);
  });
}

async function requireAuthMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const check = await checkSession(req);
    if (check.ok === false) {
      // A page the user navigated to, such as the return from a broker.
      if (req.method === 'GET' && req.header('accept')?.includes('text/html')) res.redirect(303, '/?signin=expired');
      else res.status(check.status).json({ error: check.error });
      return;
    }
    (req as AuthenticatedRequest).authSession = check.session;
    (req as AuthenticatedRequest).access = check.access;
    next();
  } catch (err) {
    next(err);
  }
}

async function canUseWorkspace(session: UserSession, access: SessionAccess): Promise<boolean> {
  if (isOwner(access.permissions)) return true;
  return access.permissions.includes(WORKSPACE_PERMISSION) && !(await hasExpired(session.email.trim().toLowerCase()));
}

/** Looking is for every user; using is for those who connected their broker. */
async function hasFullAccess(session: UserSession, access: SessionAccess): Promise<boolean> {
  return (await brokerAllowed(session, access)) && (isOwner(access.permissions) || (await authoritativeDb.hasBroker(session.email.trim().toLowerCase())));
}

const brokerAllowed = async (session: UserSession, access: SessionAccess) =>
  isOwner(access.permissions) || (await mayConnectBroker(session.email.trim().toLowerCase()));

async function requirePlan(req: Request, res: Response, next: NextFunction): Promise<void> {
  const { authSession, access } = req as AuthenticatedRequest;
  if (authSession && access && (await canUseWorkspace(authSession, access))) {
    next();
    return;
  }
  res.status(402).json({ error: 'Choose a plan to open the workspace.', code: 'NO_PLAN' });
}

function requireOwner(req: Request, res: Response, next: NextFunction): void {
  const access = (req as AuthenticatedRequest).access;
  if (access && isOwner(access.permissions)) {
    next();
    return;
  }
  res.status(403).json({ error: 'Only the platform owner can do this.' });
}

/** Runs a route and turns the errors it can expect into a clear answer. */
function handle(route: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      await route(req, res);
    } catch (err) {
      if (err instanceof VerificationError) {
        res.status(err.statusCode).json({ error: err.message, needsNewCode: err.needsNewCode });
        return;
      }
      if (err instanceof SubscriptionError || err instanceof GatewayError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error(`${req.method} ${req.path} failed:`, err instanceof Error ? err.message : err);
      const text = err instanceof IdentityServiceError ? 'The account service is not available. Try again shortly.' : 'Something went wrong. Try again.';
      res.status(503).json({ error: text });
    }
  };
}

function getAuthenticatedUserId(req: Request): { userId: string; session: UserSession } {
  const session = (req as AuthenticatedRequest).authSession;
  if (!session?.email) {
    throw new Error('Unauthorized request reached handler without verified session.');
  }
  return { userId: session.email.trim().toLowerCase(), session };
}

// ---------- Health ----------
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'pie-trader-desk',
    architecture: 'Express Authoritative Desk + Strict HMAC/OAuth2 + Modular Agentic AI Gateway',
    timestamp: new Date().toISOString(),
  });
});

// ---------- A fresh key for every form that carries a secret ----------
const formKeys = new RateLimiter(120, 60 * 1000);
app.post('/api/form-key', (req: Request, res: Response) => {
  if (!formKeys.allow(req.ip ?? 'unknown')) res.status(429).json({ error: 'Too many requests. Wait a minute.' });
  else res.json(newFormKey());
});

// ---------- Sign-in (OIDC code flow with PKCE, see server/auth/authService.ts) ----------
app.get('/api/auth/options', (_req: Request, res: Response) => {
  res.json({ signInReady: isLoginConfigured(), registrationReady: isRegistrationConfigured() && isMailConfigured() });
});

app.get('/api/auth/login', (req: Request, res: Response) => {
  const login = beginLogin(resolveAppBaseUrl(req));
  if (!login) {
    res.redirect(303, '/?signin=unavailable');
    return;
  }
  res.setHeader('Set-Cookie', login.cookie);
  res.redirect(303, login.url);
});

app.get('/api/auth/oauth/oidc/callback', async (req: Request, res: Response) => {
  if (req.query.error !== undefined) {
    res.redirect(303, '/?signin=cancelled');
    return;
  }
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  const result = await completeLogin({ code: text(req.query.code), state: text(req.query.state), cookieHeader: req.headers.cookie });
  if (result.ok === false) {
    if (result.reason === 'unverified' && result.unverified) {
      const token = newBrowserToken();
      try {
        await resumeVerification(result.unverified, token);
        res.setHeader('Set-Cookie', verifyCookie(token, req));
        res.redirect(303, '/?verify=1');
        return;
      } catch (err) {
        console.error('No code for an unverified sign-in:', err instanceof Error ? err.message : err);
      }
    }
    res.redirect(303, `/?signin=${result.reason}`);
    return;
  }
  await authoritativeDb.activateAccount(result.session.email, result.session.displayName, result.userId);
  await authoritativeDb.updateUserDesk(result.session.email, (cur) => ({
    ...cur,
    auditLogs: [
      {
        id: `aud-${Date.now()}`,
        timestamp: nowIst(),
        actor: 'USER',
        action: 'SIGNED_IN',
        detail: `${result.session.email} signed in.`,
        outcome: 'INFO',
      },
      ...cur.auditLogs,
    ],
  }));
  res.setHeader('Set-Cookie', sessionCookie(result.token, isSecure(req)));
  res.redirect(303, '/');
});

// ---------- Registration: PIE Trader's own form, with the account kept in Keycloak ----------
/** Change this whenever the wording in src/components/RegisterForm.tsx changes. */
const CONSENT_VERSION = '2026-12-b';
const registrationByAddress = new RateLimiter(20, 60 * 60 * 1000);
/** Ties a code to the browser that asked for it. */
const VERIFY_COOKIE = 'pie_verify';
const verifyCookie = (token: string, req: Request) =>
  cookie(VERIFY_COOKIE, token, { secure: isSecure(req), maxAgeMs: token ? VERIFY_WITHIN_HOURS * 60 * 60 * 1000 : 0, path: '/api/account' });
const verifyToken = (req: Request) => readCookie(req.headers.cookie, VERIFY_COOKIE);

app.post(
  '/api/account/register',
  sealedOnly,
  handle(async (req, res) => {
    if (!isRegistrationConfigured() || !isMailConfigured()) {
      res.status(503).json({ error: 'Registration is not set up yet.' });
      return;
    }
    const text = (value: unknown) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');
    const name = text(req.body?.name);
    const email = text(req.body?.email).toLowerCase();
    const mobile = text(req.body?.mobile).replace(/^\+91|[\s-]/g, '');
    const password: unknown = req.body?.password;
    let problem = '';
    if (name.length < 2 || name.length > 80 || /[<>&"]/.test(name)) problem = 'Enter your full name.';
    else if (email.length > 254 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(email)) problem = 'Enter a valid email address.';
    else if (!/^[6-9]\d{9}$/.test(mobile)) problem = 'Enter a 10-digit Indian mobile number.';
    // The same rule as passwordPolicy in scripts/setup-keycloak.sh.
    else if (typeof password !== 'string' || password.length < 12 || password.length > 128) problem = 'Use a password of 12 to 128 characters.';
    else if (password.toLowerCase() === email) problem = 'Your password cannot be your email.';
    else if (req.body?.acceptTerms !== true) problem = 'Please accept the terms and privacy notice.';
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
    if (!registrationByAddress.allow(req.ip ?? 'unknown') ) {
      res.status(429).json({ error: 'Too many attempts. Try again in an hour.' });
      return;
    }
    if (!(await accessOf(email)).mayRegister) {
      res.status(403).json({ error: 'This email cannot register. PIE Trader may be open by invitation only for now.' });
      return;
    }
    const token = newBrowserToken();
    // The same answer for a new and an existing email, so nobody can find out
    // who has an account.
    const state = await register({ email, name, mobile, password: password as string, consentVersion: CONSENT_VERSION }, token);
    res.setHeader('Set-Cookie', verifyCookie(token, req));
    res.status(202).json(state);
  })
);

app.get(
  '/api/account/verification',
  handle(async (req, res) => {
    res.json(await verificationState(verifyToken(req)));
  })
);

app.post(
  '/api/account/resend',
  handle(async (req, res) => {
    res.json(await resendCode(verifyToken(req)));
  })
);

app.post(
  '/api/account/verify',
  sealedOnly,
  handle(async (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.replace(/\s/g, '') : '';
    if (!/^\d{6}$/.test(code)) {
      res.status(400).json({ error: 'Enter the 6-digit code from the email.' });
      return;
    }
    await enterCode(verifyToken(req), code);
    res.setHeader('Set-Cookie', verifyCookie('', req));
    res.json({ ok: true });
  })
);

app.get('/api/auth/session', async (req: Request, res: Response) => {
  const check = await checkSession(req);
  if (check.ok === false) {
    res.status(check.status).json({ error: check.error });
    return;
  }
  const onboarding = await authoritativeDb.getOnboarding(check.session.email);
  res.json({
    session: check.session,
    hasWorkspace: await canUseWorkspace(check.session, check.access),
    isOwner: isOwner(check.access.permissions),
    // Profiles saved before the approved amount existed have to add it.
    hasProfile: Boolean(onboarding.profiles.at(-1)?.approvedCapitalInr),
    brokerStepDone: onboarding.brokerStepDone,
    mayConnectBroker: await brokerAllowed(check.session, check.access),
    hasFullAccess: await hasFullAccess(check.session, check.access),
  });
});

app.post('/api/auth/logout', async (req: Request, res: Response) => {
  await endSession(readSessionToken(req));
  res.setHeader('Set-Cookie', clearSessionCookie(isSecure(req)));
  res.json({ ok: true });
});

// Require verified session token for ALL financial, desk, AI, and backend bridge routes
app.use(
  [
    '/api/desk',
    '/api/stories',
    '/api/product',
    '/api/research-brief',
    '/api/experience-chat',
    '/api/experience-insights',
    '/api/ai',
    '/api/backend',
    '/api/profile',
    '/api/brokers',
    '/api/market',
    '/api/history',
  ],
  requireAuthMiddleware,
  requirePlan
);
app.use(['/api/desk', '/api/profile'], oneAtATime);

// Without a broker account a user can look at everything and stop or reduce
// anything, but not trade or put capital to work.
app.post(
  [
    '/api/desk/automation/run-cycle',
    '/api/desk/basket/execute',
    '/api/desk/orders/paper',
    '/api/desk/capital/allocation',
    '/api/desk/capital/config',
    '/api/desk/strategies/update',
    '/api/desk/positions/:id/scale',
    '/api/desk/reservations/:id/fill',
  ],
  async (req: Request, res: Response, next: NextFunction) => {
    const { authSession, access } = req as AuthenticatedRequest;
    if (await hasFullAccess(authSession!, access!)) next();
    else {
      const allowed = await brokerAllowed(authSession!, access!);
      res.status(403).json({ error: allowed ? 'Connect your broker account to use this. Until then you can look at everything.' : BROKER_LATER, code: 'NO_BROKER' });
    }
  }
);

// ---------- Plans: any signed-in user ----------
function accountOf(req: Request): Account {
  return { email: getAuthenticatedUserId(req).userId, userId: (req as AuthenticatedRequest).access?.userId ?? '' };
}

app.use('/api/subscription', requireAuthMiddleware, (req: Request, res: Response, next: NextFunction) => {
  if ((req as AuthenticatedRequest).access?.userId) {
    next();
    return;
  }
  res.status(409).json({ error: 'This login has no account ID. Sign out and in again.' });
});

app.get('/api/subscription', async (req: Request, res: Response) => {
  const current = await authoritativeDb.getSubscription(accountOf(req).email);
  res.json({
    plans: PLANS.map((plan) => ({
      ...plan,
      available: plan.priceInr === 0 || (plan.priceInr !== null && paymentsEnabled()),
    })),
    current: current && { planId: current.planId, expiresAt: current.expiresAt, active: current.expiresAt > Date.now() },
  });
});

app.post(
  '/api/subscription/activate',
  handle(async (req, res) => {
    await activateFreePlan(accountOf(req), req.body?.planId);
    res.json({ ok: true });
  })
);

app.post(
  '/api/subscription/checkout',
  handle(async (req, res) => {
    res.json({ ...(await startCheckout(accountOf(req), req.body?.planId)), keyId: publicKeyId() });
  })
);

app.post(
  '/api/subscription/confirm',
  handle(async (req, res) => {
    const { orderId, paymentId, signature } = req.body ?? {};
    await confirmCheckout(accountOf(req), { orderId: String(orderId ?? ''), paymentId: String(paymentId ?? ''), signature });
    res.json({ ok: true });
  })
);

// Called by Razorpay, not by a user, so the signature is the login. An error
// status makes Razorpay send the event again.
app.post(
  '/api/payments/razorpay/webhook',
  handle(async (req, res) => {
    if (!paymentsEnabled() || !webhookSignatureMatches((req as Request & { rawBody?: Buffer }).rawBody, req.header('x-razorpay-signature'))) {
      res.status(400).json({ error: 'Invalid signature.' });
      return;
    }
    await handleWebhook(req.body);
    res.json({ ok: true });
  })
);

// ---------- Trader profile ----------
app.get('/api/profile', async (req: Request, res: Response) => {
  const { profiles } = await authoritativeDb.getOnboarding(getAuthenticatedUserId(req).userId);
  res.json({ profile: profiles.at(-1) ?? null });
});

app.post('/api/profile', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const before = (await authoritativeDb.getOnboarding(userId)).profiles.at(-1);
  const approvedBefore = before?.approvedCapitalInr;
  const parsed = parseProfile(req.body, before);
  if (parsed.ok === false) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const { ledger } = await authoritativeDb.getOrCreateUserDesk(userId);
  if (parsed.value.approvedCapitalInr < ledger.deployedCapitalInr + ledger.reservedCapitalInr) {
    res.status(409).json({ error: 'Open trades already use more than this amount. Close them first, then lower it.' });
    return;
  }
  // The Risk Engine first: it decides on orders, so it must never be behind the profile.
  const sent = await sendApproval(userId, {
    approvedInr: parsed.value.approvedCapitalInr,
    style: parsed.value.tradingStyle,
    maxTradesPerDay: parsed.value.maxTradesPerDay,
  });
  if (sent !== 'saved') {
    res.status(sent === 'in-use' ? 409 : 503).json({
      error:
        sent === 'in-use'
          ? 'Open trades already use more than this amount. Close them first, then lower it.'
          : 'The Risk Engine is not reachable, so nothing was saved. Try again in a minute.',
    });
    return;
  }
  const profile = await authoritativeDb.addProfileVersion(userId, parsed.value);
  const dailyLoss = dailyLossLimitInr(profile.approvedCapitalInr);
  await authoritativeDb.updateUserDesk(userId, (cur) => ({
    ...cur,
    limits: { ...applyToLimits(cur.limits, RISK_PROFILE_PRESETS[profile.riskPreference], profile), dailyLossLimitInr: dailyLoss },
    deploymentConfig:
      approvedBefore === profile.approvedCapitalInr
        ? cur.deploymentConfig
        : { ...cur.deploymentConfig, authorizedAllocationInr: profile.approvedCapitalInr, dailyLossLimitInr: dailyLoss },
    auditLogs: [
      {
        id: `aud-${Date.now()}`,
        timestamp: nowIst(),
        actor: 'USER',
        action: 'PROFILE_SAVED',
        detail: `Trader profile version ${profile.version} is in force. Approved amount: ₹${profile.approvedCapitalInr.toLocaleString('en-IN')}.`,
        outcome: 'INFO',
      },
      ...cur.auditLogs,
    ],
  }));
  res.json({ profile });
});

// ---------- Broker connections: each trader's own accounts ----------
const BROKER_COOKIE = 'pie_broker';

/** For the two pages of the sign-in trip and the prices that come of it. */
async function requireBrokerAllowed(req: Request, res: Response, next: NextFunction): Promise<void> {
  const { authSession, access } = req as AuthenticatedRequest;
  if (await brokerAllowed(authSession!, access!)) next();
  else if (req.path.startsWith('/api/brokers/')) res.redirect(303, '/?broker=not-allowed');
  else res.status(403).json({ error: BROKER_LATER });
}
const BROKER_LATER = 'Broker accounts are open to chosen testers only for now. Ask the owner of PIE Trader to allow you.';
app.get(['/api/brokers/angel/connect', '/api/brokers/angel/callback', '/api/market/prices'], requireBrokerAllowed);

app.get('/api/brokers', async (req: Request, res: Response) => {
  res.json(await describeConnections(getAuthenticatedUserId(req).userId));
});

app.get('/api/brokers/angel/connect', async (req: Request, res: Response) => {
  const started = beginConnection(getAuthenticatedUserId(req).userId);
  if (!started) {
    res.redirect(303, '/?broker=unavailable');
    return;
  }
  res.setHeader('Set-Cookie', cookie(BROKER_COOKIE, started.nonce, { secure: isSecure(req), maxAgeMs: 10 * 60 * 1000, path: '/api/brokers' }));
  res.redirect(303, started.url);
});

app.get('/api/brokers/angel/callback', async (req: Request, res: Response) => {
  // Angel One puts the token in this address, so leave it at once, and do not
  // let the browser pass it on or keep it in a cache.
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  const { userId } = getAuthenticatedUserId(req);
  let connected = false;
  try {
    connected = await finishConnection({
      email: userId,
      cookieNonce: readCookie(req.headers.cookie, BROKER_COOKIE),
      state: req.query.state,
      authToken: req.query.auth_token,
    });
  } catch (err) {
    console.error('Broker connection failed:', err instanceof Error ? err.message : err);
  }
  res.setHeader('Set-Cookie', cookie(BROKER_COOKIE, '', { secure: isSecure(req), maxAgeMs: 0, path: '/api/brokers' }));
  res.redirect(303, connected ? '/?broker=connected' : '/?broker=failed');
});

app.post(
  '/api/brokers/disconnect',
  handle(async (req, res) => {
    const { userId } = getAuthenticatedUserId(req);
    if (!(await disconnect(userId, String(req.body?.id ?? '')))) {
      res.status(404).json({ error: 'That broker account is not connected.' });
      return;
    }
    res.json(await describeConnections(userId));
  })
);

app.post('/api/brokers/source', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  if (!(await chooseDataSource(userId, req.body?.index, req.body?.id))) {
    res.status(400).json({ error: 'Choose one of your connected accounts.' });
    return;
  }
  res.json(await describeConnections(userId));
});

/** The user connected a broker or chose to go on without one. */
app.post('/api/brokers/continue', async (req: Request, res: Response) => {
  await authoritativeDb.finishBrokerStep(getAuthenticatedUserId(req).userId);
  res.json({ ok: true });
});

app.get('/api/market/prices', handle(async (req, res) => void res.json(await livePricesFor(getAuthenticatedUserId(req).userId))));

// Real prices that are at least 30 days old; Python decides the day, and nothing can ask for a newer one.
app.get(
  '/api/market/delayed',
  handle(async (_req, res) => {
    const base = process.env.PIE_ANALYTICS_URL?.trim() || 'http://localhost:8000';
    const answer = await fetch(`${base}/delayed/NIFTY`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (answer?.ok) res.json(await answer.json());
    else res.status(503).json({ error: 'The market data is not ready. Please try again in a minute.' });
  })
);

// ---------- Broker history and results: com.pietrader.history in Java ----------
const myToken = (req: Request) => (req as AuthenticatedRequest).access!.token!;
const historyReads = new RateLimiter(12, 60 * 60 * 1000);
async function mayRead(req: Request): Promise<string> {
  const { authSession, access } = req as AuthenticatedRequest;
  if (!(await brokerAllowed(authSession!, access!))) throw new GatewayError(403, BROKER_LATER);
  const { userId } = getAuthenticatedUserId(req);
  if (!historyReads.allow(userId)) throw new GatewayError(429, 'That is often enough for now. Try again in an hour.');
  return userId;
}
app.get('/api/history/mine', handle(async (req, res) => void res.json(await myResults(myToken(req), req.query))));
app.delete('/api/history/mine/:account', handle(async (req, res) => void res.json(await deleteHistory(myToken(req), String(req.params.account)))));
app.post('/api/history/consent', handle(async (req, res) => void res.json(await consent(myToken(req), req.body?.given))));
app.post('/api/history/read', handle(async (req, res) => {
  const userId = await mayRead(req);
  res.json(isOwner((req as AuthenticatedRequest).access!.permissions) ? await readOwner(myToken(req)) : await readNow(userId));
}));
app.post('/api/history/statement', express.raw({ type: () => true, limit: '5mb' }), handle(async (req, res) => void res.json(await addStatement(await mayRead(req), req.body))));
app.get('/api/history/preview', requireOwner, handle(async (req, res) => void res.json(await previewResults(myToken(req)))));
app.get('/api/history/study', requireOwner, handle(async (req, res) => void res.json(await study(myToken(req)))));
app.post('/api/history/open', requireOwner, handle(async (req, res) => void res.json(await openResults(myToken(req), req.body?.open))));
/** Without a login. PIE Trader's own results, and only while the owner has opened them. */
app.get('/api/public/performance', handle(async (_req, res) => void res.json(await publicResults())));

// ---------- The owner decides who may use PIE Trader: com.pietrader.access in Java ----------
app.use('/api/people', requireAuthMiddleware, requireOwner);
const invitations = new RateLimiter(30, 60 * 60 * 1000);
const ownerToken = (req: Request) => (req as AuthenticatedRequest).access!.token!;
app.get('/api/people', handle(async (req, res) => void res.json(await listPeople(ownerToken(req)))));
app.post(
  '/api/people/invite',
  handle(async (req, res) => {
    const owner = getAuthenticatedUserId(req).userId;
    if (!invitations.allow(owner)) {
      res.status(429).json({ error: 'That is many invitations. Try again in an hour.' });
      return;
    }
    const emailed = await addPerson(ownerToken(req), req.body ?? {}, owner, resolveAppBaseUrl(req));
    res.json({ emailed, ...(await listPeople(ownerToken(req))) });
  })
);
app.post('/api/people/change', handle(async (req, res) => void res.json(await changePerson(ownerToken(req), req.body?.email, req.body ?? {}))));
app.post('/api/people/remove', handle(async (req, res) => void res.json(await removePerson(ownerToken(req), req.body?.email))));
app.post('/api/people/settings', handle(async (req, res) => void res.json(await changeSettings(ownerToken(req), req.body ?? {}))));

// ---------- The owner's own broker account: live prices, no orders ----------
app.use('/api/broker', requireAuthMiddleware, requireOwner);
const brokerLoginLimiter = new RateLimiter(5, 15 * 60 * 1000);

app.get('/api/broker/status', handle(async (req, res) => void res.json(await brokerStatus(ownerToken(req)))));
app.get('/api/broker/desk', handle(async (req, res) => void res.json(await gateway('/api/desk', ownerToken(req)))));
app.post(
  '/api/broker/close-all',
  handle(async (req, res) => {
    const result = await gateway('/api/squareoff', ownerToken(req), { method: 'POST', body: '{"symbol":"ALL"}' }, 30_000);
    const failed = Array.isArray(result.failed) ? result.failed : [];
    if (failed.length) throw new GatewayError(502, `Not closed: ${failed.join(', ')}. Try again, or close it in your broker's app.`);
    res.json(result);
  })
);
// The cards are built from the owner's own Angel One prices, so only the owner sees them.
app.get(
  '/api/broker/plays',
  handle(async (_req, res) => {
    const base = process.env.PIE_ANALYTICS_URL?.trim() || 'http://localhost:8000';
    const answer = await fetch(`${base}/plays/NIFTY`, { signal: AbortSignal.timeout(4000) }).catch(() => null);
    if (!answer?.ok) {
      res.status(503).json({ error: 'The intelligence service is not ready. Check that the Python service and the database are running.' });
      return;
    }
    res.json(await answer.json());
  })
);
app.get(
  '/api/broker/missed',
  handle(async (_req, res) => {
    const base = process.env.PIE_ANALYTICS_URL?.trim() || 'http://localhost:8000';
    const answer = await fetch(`${base}/missed/NIFTY`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (answer?.ok) res.json(await answer.json());
    else res.status(503).json({ error: 'The intelligence service is not ready. Check that the Python service and the database are running.' });
  })
);
app.get(
  '/api/broker/past-day',
  handle(async (req, res) => {
    const { day, strike, type } = req.query as Record<string, string | undefined>;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '') || (strike && !(/^\d{4,6}$/.test(strike) && (type === 'CE' || type === 'PE')))) {
      res.status(400).json({ error: 'Choose a day, and a strike such as 25900 if you want one.' });
      return;
    }
    const base = process.env.PIE_ANALYTICS_URL?.trim() || 'http://localhost:8000';
    const query = new URLSearchParams({ day: day!, ...(strike && { strike, type: type! }) });
    const answer = await fetch(`${base}/past-day/NIFTY?${query}`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
    const body = (await answer?.json().catch(() => null)) as { detail?: unknown } | null;
    if (answer?.ok && body) res.json(body);
    else if (answer?.status === 404 && typeof body?.detail === 'string') res.status(404).json({ error: body.detail });
    else res.status(503).json({ error: 'The intelligence service is not ready. Check that the Python service and the database are running.' });
  })
);
app.get(
  '/api/broker/news',
  handle(async (_req, res) => {
    const base = process.env.PIE_ANALYTICS_URL?.trim() || 'http://localhost:8000';
    const answer = await fetch(`${base}/news`, { signal: AbortSignal.timeout(6000) }).catch(() => null);
    if (answer?.ok) res.json(await answer.json());
    else res.status(503).json({ error: 'The intelligence service is not ready. Check that the Python service and the database are running.' });
  })
);
const analytics = (path: string, ms = 8000): Promise<globalThis.Response | null> =>
  fetch(`${process.env.PIE_ANALYTICS_URL?.trim() || 'http://localhost:8000'}${path}`, { signal: AbortSignal.timeout(ms) }).catch(() => null);
const fromAnalytics = async (res: Response, path: string, ms?: number): Promise<void> => {
  const answer = await analytics(path, ms);
  if (answer?.ok) res.json(await answer.json());
  else res.status(503).json({ error: 'The intelligence service is not ready. Check that the Python service and the database are running.' });
};
app.get(
  '/api/broker/charts',
  handle(async (req, res) => {
    const { symbol = 'NIFTY', option, expiry, until } = req.query as Record<string, string | undefined>;
    if (!/^[A-Z]{3,12}$/.test(symbol) || (option && !/^\d{3,6} (CE|PE)$/.test(option)) || (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) || (until && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(until))) {
      res.status(400).json({ error: 'Choose an index, and an option with its expiry.' });
      return;
    }
    await fromAnalytics(res, `/charts/${symbol}?${new URLSearchParams({ ...(option && { option }), ...(expiry && { expiry }), ...(until && { until }) })}`, 15_000);
  })
);
app.get(
  '/api/broker/history',
  handle(async (req, res) => {
    const days = Number(req.query.days ?? 180);
    if (![30, 180, 365, 2200].includes(days)) {
      res.status(400).json({ error: 'Choose 1 month, 6 months, 1 year or everything.' });
      return;
    }
    await fromAnalytics(res, `/history/NIFTY?days=${days}`, 30_000);
  })
);
app.get(
  '/api/broker/replay',
  handle(async (req, res) => {
    const at = String(req.query.at ?? '');
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:00)?$/.test(at)) {
      res.status(400).json({ error: 'Choose a trade from the list.' });
      return;
    }
    const answer = await analytics(`/replay/NIFTY?${new URLSearchParams({ at })}`, 60_000);
    if (answer?.ok) res.json(await answer.json());
    else if (answer?.status === 404) res.status(404).json({ error: 'No setup was found at that minute.' });
    else res.status(503).json({ error: 'The intelligence service is not ready. Check that the Python service and the database are running.' });
  })
);
app.get(
  '/api/broker/card',
  handle(async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    if (!/^[A-Z]{3,12}$/.test(q.symbol ?? '') || !/^\d{3,6} (CE|PE)$/.test(q.option ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(q.expiry ?? '') || !(Number(q.entry) > 0) || !(Number(q.stop) > 0) || !['3', '6', '10'].includes(q.play ?? '')) {
      res.status(400).json({ error: 'This card has no option to check.' });
      return;
    }
    res.json(await gateway(`/api/desk/card?${new URLSearchParams({ symbol: q.symbol!, option: q.option!, expiry: q.expiry!, entry: q.entry!, stop: q.stop!, play: q.play! })}`, ownerToken(req)));
  })
);
app.get('/api/broker/outlook', handle(async (_req, res) => fromAnalytics(res, '/outlook/NIFTY')));
app.get('/api/broker/watched', handle(async (_req, res) => fromAnalytics(res, '/watched')));
app.get('/api/broker/wide', handle(async (req, res) => void res.json(await gateway('/api/market/wide', ownerToken(req), {}, 12_000))));
app.get('/api/broker/journal', handle(async (req, res) => void res.json(await gateway('/api/desk/journal', ownerToken(req)))));

// ---------- PIE Intelligence: reads the same facts the pages show, and can do nothing else ----------
const askLimiter = new RateLimiter(20, 60 * 1000);
app.get('/api/broker/ai', handle(async (_req, res) => void res.json({ model: await findModel() })));
app.post(
  '/api/broker/ai',
  handle(async (req, res) => {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim().slice(0, 500) : '';
    if (!question) {
      res.status(400).json({ error: 'Type a question.' });
      return;
    }
    if (!askLimiter.allow(getAuthenticatedUserId(req).userId)) {
      res.status(429).json({ error: 'Too many questions. Wait a minute.' });
      return;
    }
    const token = ownerToken(req);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const python = async (path: string): Promise<any> => {
      const reply = await analytics(path, 10_000);
      return reply?.ok ? reply.json().catch(() => null) : null;
    };
    const java = (path: string) => gateway(path, token).catch(() => null);
    const [desk, plays, charts, outlook, journal, past] = await Promise.all([java('/api/desk'), python('/plays/NIFTY'), python('/charts/NIFTY'), python('/outlook/NIFTY'), java('/api/desk/journal'), python('/history/NIFTY?days=180')]);
    // The candles are for the eye; the model gets what was read from them.
    const read = charts && { day: charts.day, price: charts.price, levels: charts.levels, events: charts.events, zones: charts.zones, range: charts.range, structure: charts.structure, targets: charts.targets, checks: charts.checks };
    const cards = plays && { view: plays.view, cards: plays.cards?.slice(0, 3), not_taken: plays.not_taken };
    const sums = journal && { summary: (journal as { summary?: unknown }).summary };
    const history = past && { state: past.state, days: 180, sum: past.sum, days_with_setups: past.days_with_setups, days_with_prices: past.days_with_prices };
    const reader = (await authoritativeDb.getOnboarding(getAuthenticatedUserId(req).userId)).profiles.at(-1) ?? null;
    res.json(await answer(question, { desk, plays: cards, history, charts: read, outlook, journal: sums }, reader));
  })
);
app.get('/api/broker/funds', handle(async (req, res) => void res.json(await gateway('/api/broker/funds', ownerToken(req)))));
app.get(
  '/api/broker/option-chain',
  handle(async (req, res) => {
    const { symbol, expiry } = req.query as Record<string, string | undefined>;
    if (!/^[A-Z]{3,12}$/.test(symbol ?? '') || (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry))) {
      res.status(400).json({ error: 'Choose an index and one of its expiry dates.' });
      return;
    }
    // Two requests to Angel One, at most one a second, then Python's reading.
    res.json(await gateway(`/api/options/chain?${new URLSearchParams({ symbol: symbol!, ...(expiry && { expiry }) })}`, ownerToken(req), {}, 25_000));
  })
);
app.get('/api/broker/prices', handle(async (req, res) => void res.json(await livePrices(ownerToken(req)))));
app.post(
  '/api/broker/login',
  sealedOnly,
  handle(async (req, res) => {
    // Angel One can lock an account after repeated wrong codes.
    if (!brokerLoginLimiter.allow(getAuthenticatedUserId(req).userId)) {
      res.status(429).json({ error: 'Too many attempts. Wait 15 minutes before trying another code.' });
      return;
    }
    await brokerLogin(ownerToken(req), getAuthenticatedUserId(req).userId, req.body?.totp);
    res.json({ ok: true });
  })
);

const me = (req: Request) => getAuthenticatedUserId(req).userId;
app.get('/api/broker/saved-login', handle(async (req, res) => void res.json(await describeLogin(me(req)))));
app.post('/api/broker/saved-login', sealedOnly, handle(async (req, res) => void res.json(await saveLogin(me(req), req.body))));
app.delete('/api/broker/saved-login', handle(async (req, res) => void res.json(await forgetLogin(me(req)))));

// ---------- Orders by hand ----------
app.post('/api/broker/orders/quote', handle(async (req, res) => void res.json(await quoteOrder(ownerToken(req), req.body ?? {}))));
app.post('/api/broker/orders', oneAtATime, handle(async (req, res) => void res.json(await order(ownerToken(req), me(req), req.body ?? {}))));
app.get('/api/broker/orders', handle(async (req, res) => void res.json(await history(me(req)))));
app.post('/api/broker/orders/:id/approve', sealedOnly, handle(async (req, res) => void res.json(await approve(ownerToken(req), me(req), String(req.params.id), req.body?.code))));
app.post(
  '/api/broker/orders/:id/cancel',
  handle(async (req, res) => {
    await cancel(me(req), String(req.params.id));
    res.json({ ok: true });
  })
);

// Prices in this UI still come from src/data/pieMarketData.ts. Creating orders
// from them would fill a ledger with results that never happened. Exits and
// the kill switch stay available.
app.use(
  [
    '/api/desk/automation/run-cycle',
    '/api/desk/orders/paper',
    '/api/desk/basket/execute',
    '/api/desk/reservations/:id/fill',
    '/api/desk/positions/:id/scale',
    '/api/desk/positions/:id/ltp',
  ],
  (_req: Request, res: Response, next: NextFunction) => {
    if (process.env.PIE_DEMO_MODE?.trim() === 'true') {
      next();
      return;
    }
    res.status(409).json({ error: 'Live market data is not connected, so new orders are off.' });
  }
);

// ---------- Authoritative Financial & Desk State ----------
app.get('/api/desk/state', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const desk = await authoritativeDb.getOrCreateUserDesk(userId);
  res.json({
    desk,
    stories: await authoritativeDb.getSuccessStories(),
    productFeedback: await authoritativeDb.getProductFeedback(),
    telemetry: await authoritativeDb.getTelemetrySnapshot(userId),
  });
});

app.post('/api/desk/kill-switch', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  let engaged = false;
  const desk = await authoritativeDb.updateUserDesk(userId, (cur) => {
    engaged = !cur.limits.killSwitchEngaged;
    return {
      ...cur,
      limits: { ...cur.limits, killSwitchEngaged: engaged },
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          timestamp: nowIst(),
          actor: 'RISK_MANAGER',
          action: engaged ? 'KILL_SWITCH_ENGAGED' : 'KILL_SWITCH_RELEASED',
          detail: engaged
            ? 'Emergency Kill Switch blocked all order routing.'
            : 'Kill Switch disengaged by user.',
          outcome: engaged ? 'REJECTED' : 'INFO',
        },
        ...cur.auditLogs,
      ],
    };
  });
  res.json({
    desk,
    notice: {
      type: engaged ? 'warn' : 'ok',
      text: engaged
        ? 'Emergency Kill Switch engaged. All executions blocked.'
        : 'Kill Switch disengaged.',
    },
  });
});

app.post('/api/desk/capital/allocation', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const { nextAmountInr } = req.body ?? {};
  const amount = Number(nextAmountInr);
  if (!Number.isFinite(amount)) {
    res.status(400).json({ error: 'Invalid authorized allocation amount.' });
    return;
  }
  const approved = (await authoritativeDb.getOnboarding(userId)).profiles.at(-1)?.approvedCapitalInr;
  if (approved && amount > approved) {
    res.status(409).json({
      error: `You approved ₹${approved.toLocaleString('en-IN')}. To use more, approve a higher amount in Settings, Preferences.`,
      desk: await authoritativeDb.getOrCreateUserDesk(userId),
    });
    return;
  }

  const current = await authoritativeDb.getOrCreateUserDesk(userId);
  const check = validateAuthorizedAllocationChange({
    config: current.deploymentConfig,
    nextAuthorizedInr: amount,
    strategies: current.strategies,
    reservations: current.reservations,
    activePositions: current.activePositions,
    ledger: current.ledger,
  });

  if (!check.ok) {
    const desk = await authoritativeDb.updateUserDesk(userId, (cur) => ({
      ...cur,
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          timestamp: nowIst(),
          actor: 'RISK_MANAGER',
          action: 'ALLOCATION_CHANGE_REJECTED',
          detail: check.reason ?? 'Invalid allocation',
          outcome: 'REJECTED',
        },
        ...cur.auditLogs,
      ],
    }));
    res.status(409).json({ error: check.reason, desk });
    return;
  }

  const desk = await authoritativeDb.updateUserDesk(userId, (cur) => ({
    ...cur,
    deploymentConfig: { ...cur.deploymentConfig, authorizedAllocationInr: amount },
    auditLogs: [
      {
        id: `aud-${Date.now()}`,
        timestamp: nowIst(),
        actor: 'USER',
        action: 'AUTHORIZED_ALLOCATION_UPDATED',
        detail: `Updated PIE Trader authorized allocation to ₹${amount.toLocaleString('en-IN')}.`,
        outcome: 'APPROVED',
      },
      ...cur.auditLogs,
    ],
  }));

  res.json({
    desk,
    notice: {
      type: 'ok',
      text: `Authorized PIE allocation persisted at ₹${amount.toLocaleString('en-IN')}.`,
    },
  });
});

app.post('/api/desk/capital/config', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const patch = req.body?.patch ?? {};
  const desk = await authoritativeDb.updateUserDesk(userId, (cur) => ({
    ...cur,
    deploymentConfig: { ...cur.deploymentConfig, ...patch },
  }));
  res.json({ desk });
});

app.post('/api/desk/strategies/update', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const { id, patch } = req.body ?? {};
  const current = await authoritativeDb.getOrCreateUserDesk(userId);
  const nextStrategies = current.strategies.map((s) => (s.id === id ? { ...s, ...patch } : s));
  const totalAllocated = nextStrategies.reduce((sum, s) => sum + s.allocatedInr, 0);

  if (totalAllocated > current.deploymentConfig.authorizedAllocationInr) {
    res.status(409).json({
      error: 'Total strategy allocations cannot exceed PIE Trader authorized capital.',
      desk: current,
    });
    return;
  }

  const desk = await authoritativeDb.updateUserDesk(userId, (cur) => ({
    ...cur,
    strategies: nextStrategies,
  }));
  res.json({ desk });
});

app.post('/api/desk/automation/run-cycle', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const cur = await authoritativeDb.getOrCreateUserDesk(userId);

  if (cur.deploymentConfig.automationMode === 'Analysis Only') {
    res.json({
      desk: cur,
      notice: {
        type: 'ok',
        text: 'Analysis Only mode: sizing calculated without reserving or placing orders.',
      },
    });
    return;
  }

  if (cur.deploymentConfig.automationMode === 'Live Automated') {
    const ready = checkLiveAutomationPrerequisites({
      config: cur.deploymentConfig,
      strategies: cur.strategies,
      brokers: cur.brokers,
      limits: cur.limits,
    });
    if (!ready.ready) {
      const msg = `Live Automated blocked: ${ready.missing.join('; ')}`;
      const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
        ...s,
        auditLogs: [
          {
            id: `aud-${Date.now()}`,
            timestamp: nowIst(),
            actor: 'RISK_MANAGER',
            action: 'LIVE_AUTO_BLOCKED',
            detail: msg,
            outcome: 'REJECTED',
          },
          ...s.auditLogs,
        ],
      }));
      res.status(409).json({ error: msg, desk });
      return;
    }
  }

  const picked = selectBestAutomatedOpportunity({
    opportunities: INITIAL_OPPORTUNITIES,
    strategies: cur.strategies,
    indices: INDICES_MASTER,
  });
  if (!picked.opportunity || !picked.strategy) {
    res.status(409).json({ error: picked.rejectionReason ?? 'No eligible opportunity found.', desk: cur });
    return;
  }

  const summary = getCapitalDeploymentSummary({
    config: cur.deploymentConfig,
    strategies: cur.strategies,
    reservations: cur.reservations,
    activePositions: cur.activePositions,
    ledger: cur.ledger,
  });
  const sizing = calculateStrategyLotSize({
    opportunity: picked.opportunity,
    strategy: picked.strategy,
    config: cur.deploymentConfig,
    summary,
    activePositions: cur.activePositions,
    limits: cur.limits,
  });
  const reservationResult = reserveCapitalAtomically({
    idempotencyKey: `auto-${picked.opportunity.id}-${Date.now()}`,
    strategy: picked.strategy,
    opportunity: picked.opportunity,
    lots: sizing.eligibleLots,
    sizing,
    config: cur.deploymentConfig,
    strategies: cur.strategies,
    reservations: cur.reservations,
    activePositions: cur.activePositions,
    ledger: cur.ledger,
    limits: cur.limits,
  });

  if (!reservationResult.ok || !reservationResult.reservation) {
    const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
      ...s,
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          timestamp: nowIst(),
          actor: 'RISK_MANAGER',
          action: 'AUTO_RESERVATION_VETO',
          detail: reservationResult.reason ?? 'Blocked',
          outcome: 'REJECTED',
        },
        ...s.auditLogs,
      ],
    }));
    res.status(409).json({ error: reservationResult.reason ?? 'Auto execution blocked.', desk });
    return;
  }

  if (cur.deploymentConfig.automationMode === 'Paper Automation') {
    const fillResult = reconcilePartialOrFullFill({
      reservationId: reservationResult.reservation.id,
      filledLotsNow: reservationResult.reservation.requestedLots,
      fillPrice: picked.opportunity.contract.ltp,
      strategies: reservationResult.updatedStrategies,
      reservations: reservationResult.updatedReservations,
    });
    const newPos: ActivePosition = {
      id: `pos-auto-${Date.now()}`,
      index: picked.opportunity.index,
      tradingSymbol: picked.opportunity.contract.tradingSymbol,
      optionType: picked.opportunity.contract.optionType,
      expiry: picked.opportunity.contract.expiry,
      strike: picked.opportunity.contract.strike,
      lotSize: picked.opportunity.contract.lotSize,
      totalLots: reservationResult.reservation.requestedLots,
      avgEntryPrice: picked.opportunity.contract.ltp,
      currentLtp: picked.opportunity.contract.ltp,
      stopLoss: picked.opportunity.tradePlan.initialStopLoss,
      target1: picked.opportunity.tradePlan.target1,
      target2: picked.opportunity.tradePlan.target2,
      trailingMethod: picked.opportunity.tradePlan.trailingMethod,
      entryStages: [
        {
          stage: `Auto (${picked.strategy.name})`,
          lots: reservationResult.reservation.requestedLots,
          price: picked.opportunity.contract.ltp,
          timestamp: nowIst(),
        },
      ],
      realizedPnlInr: 0,
      mode: 'PAPER',
      openedAt: nowIst(),
    };
    const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
      ...s,
      strategies: fillResult.updatedStrategies,
      reservations: fillResult.updatedReservations,
      activePositions: [newPos, ...s.activePositions],
      ledger: {
        ...s.ledger,
        availableCapitalInr: Number((s.ledger.availableCapitalInr - fillResult.deployedDeltaInr).toFixed(2)),
        deployedCapitalInr: Number((s.ledger.deployedCapitalInr + fillResult.deployedDeltaInr).toFixed(2)),
        dailyTradesCount: s.ledger.dailyTradesCount + 1,
      },
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          timestamp: nowIst(),
          actor: 'TRADING_ORCHESTRATOR',
          action: 'AUTO_PAPER_EXECUTION',
          detail: `${picked.strategy!.name} sized ${reservationResult.reservation!.requestedLots} lot(s) ${picked.opportunity!.contract.tradingSymbol} (${sizing.limitingFactor}).`,
          outcome: 'APPROVED',
        },
        ...s.auditLogs,
      ],
    }));
    res.json({
      desk,
      notice: {
        type: 'ok',
        text: `Auto-executed ${reservationResult.reservation.requestedLots} lot(s) ${picked.opportunity.contract.tradingSymbol} under ${picked.strategy.name} (${sizing.limitingFactor}).`,
      },
    });
    return;
  }

  const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
    ...s,
    strategies: reservationResult.updatedStrategies,
    reservations: reservationResult.updatedReservations,
    auditLogs: [
      {
        id: `aud-${Date.now()}`,
        timestamp: nowIst(),
        actor: 'TRADING_ORCHESTRATOR',
        action: 'CAPITAL_RESERVED_FOR_APPROVAL',
        detail: `Reserved ₹${reservationResult.reservation!.reservedCapitalInr.toLocaleString('en-IN')} (${reservationResult.reservation!.requestedLots} lots ${picked.opportunity!.contract.tradingSymbol}).`,
        outcome: 'INFO',
      },
      ...s.auditLogs,
    ],
  }));
  res.json({
    desk,
    notice: {
      type: 'ok',
      text: `Staged & reserved ${reservationResult.reservation.requestedLots} lot(s) ${picked.opportunity.contract.tradingSymbol}. Confirm Fill in Reservations queue.`,
    },
  });
});

app.post('/api/desk/reservations/:id/fill', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const id = String(req.params.id);
  const partialRatio = typeof req.body?.partialRatio === 'number' ? req.body.partialRatio : 1;
  const cur = await authoritativeDb.getOrCreateUserDesk(userId);
  const r = cur.reservations.find((x) => x.id === id);
  if (!r) {
    res.status(404).json({ error: 'Reservation not found.', desk: cur });
    return;
  }

  const remainingLots = Math.max(0, r.requestedLots - r.filledLots);
  const fillLots =
    partialRatio < 1 ? Math.max(1, Math.floor(remainingLots * partialRatio)) : remainingLots;
  const opp = INITIAL_OPPORTUNITIES.find((o) => o.contract.tradingSymbol === r.tradingSymbol);
  const fillPrice = opp?.contract.ltp ?? 145;

  const fill = reconcilePartialOrFullFill({
    reservationId: id,
    filledLotsNow: fillLots,
    fillPrice,
    strategies: cur.strategies,
    reservations: cur.reservations,
  });

  const strat = cur.strategies.find((s) => s.id === r.strategyId);
  const newPos: ActivePosition = {
    id: `pos-res-${Date.now()}`,
    index: r.index,
    tradingSymbol: r.tradingSymbol,
    optionType: r.tradingSymbol.endsWith('PE') ? 'PE' : 'CE',
    expiry: opp?.contract.expiry ?? '20 Nov',
    strike: opp?.contract.strike ?? 24400,
    lotSize: r.lotSize,
    totalLots: fillLots,
    avgEntryPrice: fillPrice,
    currentLtp: fillPrice,
    stopLoss: opp?.tradePlan.initialStopLoss ?? Number((fillPrice * 0.84).toFixed(1)),
    target1: opp?.tradePlan.target1 ?? Number((fillPrice * 1.25).toFixed(1)),
    target2: opp?.tradePlan.target2 ?? Number((fillPrice * 1.48).toFixed(1)),
    trailingMethod: opp?.tradePlan.trailingMethod ?? '5m Structure Trail',
    entryStages: [
      {
        stage: `Auto (${strat?.name ?? 'Strategy'})`,
        lots: fillLots,
        price: fillPrice,
        timestamp: nowIst(),
      },
    ],
    realizedPnlInr: 0,
    mode: cur.deploymentConfig.automationMode === 'Live Automated' ? 'LIVE' : 'PAPER',
    openedAt: nowIst(),
  };

  const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
    ...s,
    strategies: fill.updatedStrategies,
    reservations: fill.updatedReservations,
    activePositions: fillLots > 0 ? [newPos, ...s.activePositions] : s.activePositions,
    ledger: {
      ...s.ledger,
      availableCapitalInr: Number((s.ledger.availableCapitalInr - fill.deployedDeltaInr).toFixed(2)),
      deployedCapitalInr: Number((s.ledger.deployedCapitalInr + fill.deployedDeltaInr).toFixed(2)),
      dailyTradesCount: s.ledger.dailyTradesCount + 1,
    },
    auditLogs: [
      {
        id: `aud-${Date.now()}`,
        timestamp: nowIst(),
        actor: 'TRADING_ORCHESTRATOR',
        action: 'RESERVATION_RECONCILED',
        detail: `Filled ${fillLots} lot(s) ${r.tradingSymbol} @ ₹${fillPrice}.`,
        outcome: 'APPROVED',
      },
      ...s.auditLogs,
    ],
  }));
  res.json({
    desk,
    notice: { type: 'ok', text: `Reconciled ${fillLots} lot(s) fill for ${r.tradingSymbol}.` },
  });
});

app.post('/api/desk/reservations/:id/release', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const id = String(req.params.id);
  const cur = await authoritativeDb.getOrCreateUserDesk(userId);
  const rel = releaseOrRejectReservation({
    reservationId: id,
    outcome: 'Released',
    reason: 'Released by user / unexecuted order',
    strategies: cur.strategies,
    reservations: cur.reservations,
  });

  const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
    ...s,
    strategies: rel.updatedStrategies,
    reservations: rel.updatedReservations,
    auditLogs: [
      {
        id: `aud-${Date.now()}`,
        timestamp: nowIst(),
        actor: 'RISK_MANAGER',
        action: 'RESERVATION_RELEASED',
        detail: `Released unused capital reservation ${id}.`,
        outcome: 'INFO',
      },
      ...s.auditLogs,
    ],
  }));
  res.json({
    desk,
    notice: { type: 'ok', text: 'Reservation released cleanly back to strategy allocation.' },
  });
});

app.post('/api/desk/orders/paper', async (req: Request, res: Response) => {
  const { userId, session } = getAuthenticatedUserId(req);
  const opp = req.body?.opportunity as TradeOpportunity | undefined;
  if (!opp) {
    res.status(400).json({ error: 'Missing trade opportunity payload.' });
    return;
  }
  if (session?.sessionMode === 'READ_ONLY_LIVE') {
    res.status(403).json({
      error: 'Session is in Read-Only Intelligence mode. Switch to Paper Desk to simulate orders.',
    });
    return;
  }

  const cur = await authoritativeDb.getOrCreateUserDesk(userId);
  const leg: BasketLeg = {
    id: `leg-direct-${Date.now()}`,
    kind: 'Initial Entry',
    index: opp.index,
    tradingSymbol: opp.contract.tradingSymbol,
    strike: opp.contract.strike,
    optionType: opp.contract.optionType,
    expiry: opp.contract.expiry,
    side: 'BUY',
    lots: Math.max(1, opp.tradePlan.initialLots),
    lotSize: opp.contract.lotSize,
    limitPrice: opp.contract.ltp,
    stopLoss: opp.tradePlan.initialStopLoss,
    target: opp.tradePlan.target1,
    conditionNote: opp.tradePlan.entryTrigger,
    fillStatus: 'Validated',
    filledLots: 0,
    avgFillPrice: 0,
  };

  const check = validateBasketWithRiskManager({
    legs: [leg],
    ledger: cur.ledger,
    limits: cur.limits,
    activePositions: cur.activePositions,
    authorizedInr: cur.deploymentConfig.authorizedAllocationInr,
  });

  if (!check.approved) {
    const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
      ...s,
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          timestamp: nowIst(),
          actor: 'RISK_MANAGER',
          action: 'PAPER_ORDER_VETOED',
          detail: check.reasons[0],
          outcome: 'REJECTED',
        },
        ...s.auditLogs,
      ],
    }));
    res.status(409).json({ error: check.reasons[0], desk });
    return;
  }

  const capitalUsed = leg.limitPrice * leg.lots * leg.lotSize;
  const newPos: ActivePosition = {
    id: `pos-${Date.now()}`,
    index: leg.index,
    tradingSymbol: leg.tradingSymbol,
    optionType: leg.optionType,
    expiry: leg.expiry,
    strike: leg.strike,
    lotSize: leg.lotSize,
    totalLots: leg.lots,
    avgEntryPrice: leg.limitPrice,
    currentLtp: leg.limitPrice,
    stopLoss: leg.stopLoss,
    target1: opp.tradePlan.target1,
    target2: opp.tradePlan.target2,
    trailingMethod: opp.tradePlan.trailingMethod,
    entryStages: [
      { stage: 'Initial Entry', lots: leg.lots, price: leg.limitPrice, timestamp: nowIst() },
    ],
    realizedPnlInr: 0,
    mode: 'PAPER',
    openedAt: nowIst(),
  };

  const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
    ...s,
    activePositions: [newPos, ...s.activePositions],
    ledger: {
      ...s.ledger,
      availableCapitalInr: Number((s.ledger.availableCapitalInr - capitalUsed).toFixed(2)),
      deployedCapitalInr: Number((s.ledger.deployedCapitalInr + capitalUsed).toFixed(2)),
      dailyTradesCount: s.ledger.dailyTradesCount + 1,
    },
    auditLogs: [
      {
        id: `aud-${Date.now()}`,
        timestamp: nowIst(),
        actor: 'TRADING_ORCHESTRATOR',
        action: 'PAPER_POSITION_OPENED',
        detail: `Filled ${leg.lots} lot(s) ${leg.tradingSymbol} @ ₹${leg.limitPrice}.`,
        outcome: 'APPROVED',
      },
      ...s.auditLogs,
    ],
  }));

  res.json({
    desk,
    notice: {
      type: 'ok',
      text: `Paper Trade filled: ${leg.lots} lot(s) ${leg.tradingSymbol} @ ₹${leg.limitPrice}.`,
    },
  });
});

app.post('/api/desk/basket/sync', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const { basketLegs } = req.body ?? {};
  if (!Array.isArray(basketLegs)) {
    res.status(400).json({ error: 'Invalid basketLegs array.' });
    return;
  }
  const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({ ...s, basketLegs }));
  res.json({ desk });
});

app.post('/api/desk/basket/execute', async (req: Request, res: Response) => {
  const { userId, session } = getAuthenticatedUserId(req);
  if (session?.sessionMode === 'READ_ONLY_LIVE') {
    res.status(403).json({ error: 'Read-Only Intelligence mode blocks order simulation.' });
    return;
  }

  const cur = await authoritativeDb.getOrCreateUserDesk(userId);
  const legsToRun: BasketLeg[] = Array.isArray(req.body?.basketLegs) ? req.body.basketLegs : cur.basketLegs;
  const check = validateBasketWithRiskManager({
    legs: legsToRun,
    ledger: cur.ledger,
    limits: cur.limits,
    activePositions: cur.activePositions,
    authorizedInr: cur.deploymentConfig.authorizedAllocationInr,
  });

  if (!check.approved) {
    const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
      ...s,
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          timestamp: nowIst(),
          actor: 'RISK_MANAGER',
          action: 'BASKET_VETOED',
          detail: check.reasons[0],
          outcome: 'REJECTED',
        },
        ...s.auditLogs,
      ],
    }));
    res.status(409).json({ error: check.reasons[0], desk });
    return;
  }

  const activeLegs = legsToRun.filter((l) => l.fillStatus !== 'Cancelled' && l.fillStatus !== 'Rejected');
  const firstLeg = activeLegs[0];
  const totalCapital = check.totalCapitalRequiredInr;

  const newPos: ActivePosition = {
    id: `pos-bsk-${Date.now()}`,
    index: firstLeg.index,
    tradingSymbol: firstLeg.tradingSymbol,
    optionType: firstLeg.optionType,
    expiry: firstLeg.expiry,
    strike: firstLeg.strike,
    lotSize: firstLeg.lotSize,
    totalLots: check.totalLots,
    avgEntryPrice: check.weightedAvgPremium,
    currentLtp: firstLeg.limitPrice,
    stopLoss: firstLeg.stopLoss,
    target1: firstLeg.target,
    target2: Number((firstLeg.target * 1.18).toFixed(1)),
    trailingMethod: '5m Structure Trail',
    entryStages: activeLegs.map((l) => ({
      stage: l.kind,
      lots: l.lots,
      price: l.limitPrice,
      timestamp: nowIst(),
    })),
    realizedPnlInr: 0,
    mode: 'PAPER',
    openedAt: nowIst(),
  };

  const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
    ...s,
    activePositions: [newPos, ...s.activePositions],
    basketLegs: legsToRun.map((l) =>
      l.fillStatus === 'Cancelled' || l.fillStatus === 'Rejected'
        ? l
        : { ...l, fillStatus: 'Filled', filledLots: l.lots, avgFillPrice: l.limitPrice }
    ),
    ledger: {
      ...s.ledger,
      availableCapitalInr: Number((s.ledger.availableCapitalInr - totalCapital).toFixed(2)),
      deployedCapitalInr: Number((s.ledger.deployedCapitalInr + totalCapital).toFixed(2)),
      dailyTradesCount: s.ledger.dailyTradesCount + 1,
    },
    auditLogs: [
      {
        id: `aud-${Date.now()}`,
        timestamp: nowIst(),
        actor: 'TRADING_ORCHESTRATOR',
        action: 'BASKET_EXECUTED_PAPER',
        detail: `Executed ${activeLegs.length}-leg basket (${check.totalLots} lots ${firstLeg.tradingSymbol}, weighted avg ₹${check.weightedAvgPremium}).`,
        outcome: 'APPROVED',
      },
      ...s.auditLogs,
    ],
  }));

  res.json({
    desk,
    notice: {
      type: 'ok',
      text: `Basket filled in Paper Desk: ${check.totalLots} lots @ avg ₹${check.weightedAvgPremium}.`,
    },
  });
});

app.post('/api/desk/positions/:id/scale', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const id = String(req.params.id);
  const addLots = Number(req.body?.addLots ?? 1);
  const confirmedBreakout = Boolean(req.body?.confirmedBreakout);
  const cur = await authoritativeDb.getOrCreateUserDesk(userId);
  const pos = cur.activePositions.find((p) => p.id === id);

  if (!pos) {
    res.status(404).json({ error: 'Position not found.', desk: cur });
    return;
  }
  if (pos.currentLtp <= pos.avgEntryPrice) {
    const msg = `RISK VETO: Cannot add to losing/flat position ${pos.tradingSymbol} (LTP ₹${pos.currentLtp.toFixed(2)} <= Avg ₹${pos.avgEntryPrice.toFixed(2)}). Averaging down is strictly prohibited.`;
    const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
      ...s,
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          timestamp: nowIst(),
          actor: 'RISK_MANAGER',
          action: 'ANTI_AVERAGING_VETO',
          detail: msg,
          outcome: 'REJECTED',
        },
        ...s.auditLogs,
      ],
    }));
    res.status(409).json({ error: msg, desk });
    return;
  }
  if (!confirmedBreakout) {
    const msg = 'Scale-in blocked: Predefined 5m BOS + volume confirmation condition is not satisfied.';
    res.status(409).json({ error: msg, desk: cur });
    return;
  }
  if (cur.limits.killSwitchEngaged || cur.limits.behaviouralCooldownActive) {
    res.status(409).json({ error: 'Execution lock is currently active.', desk: cur });
    return;
  }

  const addCost = pos.currentLtp * addLots * pos.lotSize;
  const approvedLeft = cur.deploymentConfig.authorizedAllocationInr - cur.ledger.reservedCapitalInr - cur.ledger.deployedCapitalInr;
  if (addCost > Math.min(cur.ledger.availableCapitalInr, approvedLeft)) {
    res.status(409).json({ error: 'Insufficient available capital for scale-in.', desk: cur });
    return;
  }

  const newTotalLots = pos.totalLots + addLots;
  const newAvg = Number(
    ((pos.avgEntryPrice * pos.totalLots + pos.currentLtp * addLots) / newTotalLots).toFixed(2)
  );
  const revisedSl = Math.max(pos.stopLoss, Number((pos.avgEntryPrice * 0.98).toFixed(1)));

  const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
    ...s,
    activePositions: s.activePositions.map((p) =>
      p.id === id
        ? {
            ...p,
            totalLots: newTotalLots,
            avgEntryPrice: newAvg,
            stopLoss: revisedSl,
            entryStages: [
              ...p.entryStages,
              {
                stage: `Add-on ${p.entryStages.length}`,
                lots: addLots,
                price: p.currentLtp,
                timestamp: nowIst(),
              },
            ],
          }
        : p
    ),
    ledger: {
      ...s.ledger,
      availableCapitalInr: Number((s.ledger.availableCapitalInr - addCost).toFixed(2)),
      deployedCapitalInr: Number((s.ledger.deployedCapitalInr + addCost).toFixed(2)),
    },
    auditLogs: [
      {
        id: `aud-${Date.now()}`,
        timestamp: nowIst(),
        actor: 'TRADING_ORCHESTRATOR',
        action: 'SCALE_IN_APPROVED',
        detail: `Added +${addLots} lot(s) ${pos.tradingSymbol} @ ₹${pos.currentLtp}. New avg ₹${newAvg}, SL raised to ₹${revisedSl}.`,
        outcome: 'APPROVED',
      },
      ...s.auditLogs,
    ],
  }));

  res.json({
    desk,
    notice: { type: 'ok', text: `Scaled in +${addLots} lot on ${pos.tradingSymbol}. Weighted Avg: ₹${newAvg}.` },
  });
});

app.post('/api/desk/positions/:id/ltp', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const id = String(req.params.id);
  const delta = Number(req.body?.delta ?? 0);
  const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
    ...s,
    activePositions: s.activePositions.map((p) =>
      p.id === id ? { ...p, currentLtp: Math.max(2, Number((p.currentLtp + delta).toFixed(2))) } : p
    ),
  }));
  res.json({ desk });
});

app.post('/api/desk/positions/:id/exit', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const id = String(req.params.id);
  const exitLots = Number(req.body?.exitLots ?? 1);
  const cur = await authoritativeDb.getOrCreateUserDesk(userId);
  const pos = cur.activePositions.find((p) => p.id === id);

  if (!pos) {
    res.status(404).json({ error: 'Position not found.', desk: cur });
    return;
  }

  const lotsToClose = Math.min(pos.totalLots, exitLots);
  const costInfo = estimateOptionRoundTripCosts({
    entryPremium: pos.avgEntryPrice,
    exitPremium: pos.currentLtp,
    lots: lotsToClose,
    lotSize: pos.lotSize,
  });
  const netPnl = Number((costInfo.grossValueInr - costInfo.totalChargesInr).toFixed(2));
  const releasedPrincipal = pos.avgEntryPrice * lotsToClose * pos.lotSize;

  const desk = await authoritativeDb.updateUserDesk(userId, (s) => {
    const stageLabel = pos.entryStages[0]?.stage ?? '';
    const autoPrefix = 'Auto (';
    const namedStrategy = stageLabel.startsWith(autoPrefix)
      ? stageLabel.slice(autoPrefix.length, -1)
      : null;
    let reconciled = false;
    const nextStrategies = s.strategies.map((st) => {
      if (reconciled || st.deployedInr <= 0) return st;
      const matchesName = namedStrategy ? st.name === namedStrategy : false;
      const matchesIndex = !namedStrategy && (st.index === pos.index || st.index === 'ALL');
      if (matchesName || matchesIndex) {
        reconciled = true;
        return {
          ...st,
          deployedInr: Math.max(0, Number((st.deployedInr - releasedPrincipal).toFixed(2))),
        };
      }
      return st;
    });

    const nextPositions =
      lotsToClose >= pos.totalLots
        ? s.activePositions.filter((p) => p.id !== id)
        : s.activePositions.map((p) =>
            p.id === id ? { ...p, totalLots: p.totalLots - lotsToClose } : p
          );

    return {
      ...s,
      strategies: nextStrategies,
      activePositions: nextPositions,
      ledger: {
        ...s.ledger,
        availableCapitalInr: Number((s.ledger.availableCapitalInr + releasedPrincipal + netPnl).toFixed(2)),
        deployedCapitalInr: Math.max(0, Number((s.ledger.deployedCapitalInr - releasedPrincipal).toFixed(2))),
        realizedPnlInr: Number((s.ledger.realizedPnlInr + netPnl).toFixed(2)),
        brokerageAndTaxesInr: Number((s.ledger.brokerageAndTaxesInr + costInfo.totalChargesInr).toFixed(2)),
        weeklyPnlInr: Number((s.ledger.weeklyPnlInr + netPnl).toFixed(2)),
        consecutiveLosses: netPnl < 0 ? s.ledger.consecutiveLosses + 1 : 0,
      },
      journal: [
        {
          id: `j-${Date.now()}`,
          timestamp: nowIst(),
          index: pos.index,
          tradingSymbol: pos.tradingSymbol,
          setup: pos.trailingMethod,
          plannedEntry: pos.entryStages[0]?.price ?? pos.avgEntryPrice,
          actualEntry: pos.avgEntryPrice,
          plannedSl: pos.stopLoss,
          actualSl: pos.stopLoss,
          lots: lotsToClose,
          netPnlInr: netPnl,
          ruleFollowed: true,
          notes: lotsToClose === pos.totalLots ? 'Full exit closed cleanly.' : `Partial exit (${lotsToClose} lot).`,
        },
        ...s.journal,
      ],
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          timestamp: nowIst(),
          actor: 'TRADING_ORCHESTRATOR',
          action: 'POSITION_EXITED',
          detail: `Closed ${lotsToClose} lot(s) ${pos.tradingSymbol} @ ₹${pos.currentLtp}. Net P&L after fees: ₹${netPnl}.`,
          outcome: 'APPROVED',
        },
        ...s.auditLogs,
      ],
    };
  });

  res.json({
    desk,
    notice: {
      type: 'ok',
      text: `Exited ${lotsToClose} lot(s) ${pos.tradingSymbol}. Net P&L: ${netPnl >= 0 ? '+' : ''}₹${netPnl}.`,
    },
  });
});

app.post('/api/desk/positions/square-off-all', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const desk = await authoritativeDb.updateUserDesk(userId, (s) => {
    let available = s.ledger.availableCapitalInr;
    let deployed = s.ledger.deployedCapitalInr;
    let realized = s.ledger.realizedPnlInr;
    let charges = s.ledger.brokerageAndTaxesInr;
    let weekly = s.ledger.weeklyPnlInr;
    const newJournals = [...s.journal];

    for (const pos of s.activePositions) {
      const costInfo = estimateOptionRoundTripCosts({
        entryPremium: pos.avgEntryPrice,
        exitPremium: pos.currentLtp,
        lots: pos.totalLots,
        lotSize: pos.lotSize,
      });
      const netPnl = Number((costInfo.grossValueInr - costInfo.totalChargesInr).toFixed(2));
      const principal = pos.avgEntryPrice * pos.totalLots * pos.lotSize;
      available = Number((available + principal + netPnl).toFixed(2));
      deployed = Math.max(0, Number((deployed - principal).toFixed(2)));
      realized = Number((realized + netPnl).toFixed(2));
      charges = Number((charges + costInfo.totalChargesInr).toFixed(2));
      weekly = Number((weekly + netPnl).toFixed(2));
      newJournals.unshift({
        id: `j-sq-${Date.now()}-${pos.id}`,
        timestamp: nowIst(),
        index: pos.index,
        tradingSymbol: pos.tradingSymbol,
        setup: pos.trailingMethod,
        plannedEntry: pos.avgEntryPrice,
        actualEntry: pos.avgEntryPrice,
        plannedSl: pos.stopLoss,
        actualSl: pos.stopLoss,
        lots: pos.totalLots,
        netPnlInr: netPnl,
        ruleFollowed: true,
        notes: 'Emergency Square-Off All executed.',
      });
    }

    return {
      ...s,
      activePositions: [],
      strategies: s.strategies.map((st) => ({ ...st, deployedInr: 0 })),
      ledger: {
        ...s.ledger,
        availableCapitalInr: available,
        deployedCapitalInr: deployed,
        realizedPnlInr: realized,
        brokerageAndTaxesInr: charges,
        weeklyPnlInr: weekly,
      },
      limits: { ...s.limits, killSwitchEngaged: true },
      journal: newJournals,
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          timestamp: nowIst(),
          actor: 'RISK_MANAGER',
          action: 'EMERGENCY_SQUARE_OFF_ALL',
          detail: `Squared off ${s.activePositions.length} open position(s) and engaged Kill Switch.`,
          outcome: 'REJECTED',
        },
        ...s.auditLogs,
      ],
    };
  });

  res.json({
    desk,
    notice: { type: 'warn', text: 'Emergency Square-Off completed & Kill Switch engaged.' },
  });
});

app.post('/api/desk/limits', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const { profile, patch } = req.body ?? {};
  const desk = await authoritativeDb.updateUserDesk(userId, (s) => {
    const nextLimits = profile
      ? { ...s.limits, ...RISK_PROFILE_PRESETS[profile as RiskProfile] }
      : { ...s.limits, ...(patch ?? {}) };
    return {
      ...s,
      limits: nextLimits,
      auditLogs: profile
        ? [
            {
              id: `aud-${Date.now()}`,
              timestamp: nowIst(),
              actor: 'RISK_MANAGER',
              action: 'PROFILE_UPDATED',
              detail: `Risk profile switched to ${profile}.`,
              outcome: 'INFO',
            },
            ...s.auditLogs,
          ]
        : s.auditLogs,
    };
  });
  res.json({ desk });
});

app.post('/api/desk/psychology/mood', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const mood = req.body?.mood as PsychologyLog['selfAssessmentMood'];
  const scoreMap: Record<PsychologyLog['selfAssessmentMood'], number> = {
    'Calm & Objective': 18,
    'Slightly Impatient': 42,
    'FOMO / Chasing': 74,
    Fatigued: 68,
  };
  const score = scoreMap[mood] ?? 25;
  const highRisk = score >= 65;

  const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
    ...s,
    psychology: {
      ...s.psychology,
      selfAssessmentMood: mood,
      behaviouralRiskScore: score,
    },
    limits: highRisk ? { ...s.limits, behaviouralCooldownActive: true } : s.limits,
  }));

  res.json({
    desk,
    notice: highRisk
      ? { type: 'warn', text: `Behavioural risk elevated (${mood}). Cooldown Lock engaged automatically.` }
      : undefined,
  });
});

// This used to flip a stored flag to "Connected" without contacting any
// broker. No per-user broker login exists yet, so it says so.
app.post('/api/desk/brokers/toggle', async (_req: Request, res: Response) => {
  res.status(501).json({
    error: 'Broker connections are not available yet. No broker has been contacted.',
  });
});

app.post('/api/desk/watchlist/toggle', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const oppId = String(req.body?.id ?? '');
  const desk = await authoritativeDb.updateUserDesk(userId, (s) => ({
    ...s,
    watchlistIds: s.watchlistIds.includes(oppId)
      ? s.watchlistIds.filter((x) => x !== oppId)
      : [...s.watchlistIds, oppId],
  }));
  res.json({ desk });
});

// ---------- Collective Stories & Product Intelligence Governance ----------
app.post('/api/stories', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const body = req.body ?? {};
  const created = {
    id: `story-user-${Date.now()}`,
    scope: 'Internal PIE Desk' as const,
    traderAlias: String(body.traderAlias || 'PIE Desk Trader').slice(0, 50),
    regionOrDesk: String(body.regionOrDesk || 'NSE · Options'),
    marketFocus: String(body.marketFocus || 'NIFTY 50'),
    strategyUsed: String(body.strategyUsed || 'Intraday SMC'),
    capitalDeployedLabel: String(body.capitalDeployedLabel || 'Authorized Ring-Fenced Pool'),
    riskPerTradePct: Number(body.riskPerTradePct) || 1.0,
    winRatePct: Number(body.winRatePct) || 55,
    maxDrawdownPct: Number(body.maxDrawdownPct) || 3.0,
    netReturnLabel: String(body.netReturnLabel || '+8.0%'),
    adherenceScore: Number(body.adherenceScore) || 90,
    keyLesson: String(body.keyLesson || '').slice(0, 220),
    fullExperience: String(body.fullExperience || '').slice(0, 1000),
    verifiedByDesk: false,
    createdAt: 'Today',
  };

  if (!created.keyLesson || !created.fullExperience) {
    res.status(400).json({ error: 'Key lesson and full experience are required.' });
    return;
  }

  const stories = await authoritativeDb.addSuccessStory(created);
  await authoritativeDb.updateUserDesk(userId, (s) => ({
    ...s,
    auditLogs: [
      {
        id: `aud-${Date.now()}`,
        timestamp: nowIst(),
        actor: 'USER',
        action: 'EXPERIENCE_STORY_PUBLISHED',
        detail: `Published anonymized cohort experience "${created.traderAlias}" (${created.marketFocus}).`,
        outcome: 'INFO',
      },
      ...s.auditLogs,
    ],
  }));
  res.json({ stories });
});

app.post('/api/product/feedback', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const body = req.body ?? {};
  const title = String(body.title || '').trim();
  const description = String(body.description || '').trim();
  const category = (body.category as ProductFeedbackCategory) || 'Execution & Risk';
  if (!title || !description) {
    res.status(400).json({ error: 'Title and description are required.' });
    return;
  }
  const items = await authoritativeDb.addProductFeedback({
    id: `fb-${Date.now()}`,
    title: title.slice(0, 120),
    category,
    description: description.slice(0, 700),
    submittedBy: String(body.submittedBy || userId),
    source: body.source === 'AI Chat Synthesis' ? 'AI Chat Synthesis' : 'User Submission',
    upvotes: 1,
    status: 'Under Review',
    createdAt: 'Today',
    testsVerified: false,
  });
  res.json({ productFeedback: items });
});

app.post('/api/product/feedback/:id/upvote', async (req: Request, res: Response) => {
  const items = await authoritativeDb.upvoteProductFeedback(String(req.params.id));
  res.json({ productFeedback: items });
});

app.post('/api/product/feedback/:id/transition', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const { nextStatus, testsVerified, versionTag, note } = req.body ?? {};
  const result = await authoritativeDb.transitionProductFeedback({
    id: String(req.params.id),
    nextStatus: nextStatus as ProductFeedbackStatus,
    actor: userId,
    testsVerified: typeof testsVerified === 'boolean' ? testsVerified : undefined,
    versionTag: typeof versionTag === 'string' ? versionTag : undefined,
    note: typeof note === 'string' ? note : undefined,
  });
  if (!result.ok) {
    res.status(409).json({ error: result.reason, productFeedback: result.items });
    return;
  }
  res.json({ productFeedback: result.items });
});

// ---------- Agentic GenAI Endpoints (Delegated to AgentOrchestrator & LlmGateway) ----------
app.post('/api/research-brief', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const { opportunity, marketContext, globalNews, model } = req.body ?? {};
  if (!opportunity || !marketContext) {
    res.status(400).json({ error: 'Missing verified opportunity or marketContext payload.' });
    return;
  }

  try {
    const result = await tradingIntelligenceAgent.generateResearchBrief({
      userId,
      opportunity,
      marketContext,
      globalNews: Array.isArray(globalNews) ? globalNews : [],
      model,
    });
    res.json(result);
  } catch (err) {
    const status = (err as Error & { statusCode?: number }).statusCode || 502;
    const message = err instanceof Error ? err.message : 'Failed to generate AI research synthesis.';
    res.status(status).json({ error: message });
  }
});

app.post('/api/experience-chat', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const { message, history = [], model = 'gemini-4-hydrogen', userDeskContext = {} } = req.body ?? {};
  if (!message || typeof message !== 'string' || !message.trim()) {
    res.status(400).json({ error: 'Please enter a trading experience or question to send.' });
    return;
  }

  try {
    const activeIndex = (userDeskContext?.activeIndex as IndexSymbol) || 'NIFTY 50';
    const result = await tradingIntelligenceAgent.handleExperienceChat({
      userId,
      message,
      history,
      model,
      activeIndex,
      userDeskContext,
    });
    res.json({
      ...result,
      telemetry: await authoritativeDb.getTelemetrySnapshot(userId),
    });
  } catch (err) {
    const status = (err as Error & { statusCode?: number }).statusCode || 502;
    const messageErr = err instanceof Error ? err.message : 'Failed to reach TradingIntelligenceAgent.';
    res.status(status).json({ error: messageErr });
  }
});

app.post('/api/experience-insights', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const { model = 'gemini-4-hydrogen' } = req.body ?? {};

  try {
    const result = await productDevelopmentAgent.synthesizeProductPriorities({
      userId,
      model,
    });
    res.json({
      ...result,
      telemetry: await authoritativeDb.getTelemetrySnapshot(userId),
    });
  } catch (err) {
    const status = (err as Error & { statusCode?: number }).statusCode || 502;
    const messageErr = err instanceof Error ? err.message : 'Failed to synthesize product insights.';
    res.status(status).json({ error: messageErr });
  }
});

app.get('/api/ai/telemetry', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  res.json(await authoritativeDb.getTelemetrySnapshot(userId));
});

// ---------- Real PIE GenAI Platform bridge (self-hosted, Ollama-backed) ----------
// Separate from the Gemini/OwnGenAi-based agents above: this talks to the
// actual standalone pie-genai-platform service's own conversation/run
// lifecycle (CR-005's canonical backend), not another LlmGateway adapter.
app.post('/api/ai/platform-chat', async (req: Request, res: Response) => {
  const { userId } = getAuthenticatedUserId(req);
  const { message } = req.body ?? {};
  if (!message || typeof message !== 'string' || !message.trim()) {
    res.status(400).json({ error: 'Please enter a message to send to the PIE GenAI Platform.' });
    return;
  }

  try {
    const result = await chatWithPlatform(userId, message.trim());
    res.json(result);
  } catch (err) {
    const status = (err as Error & { statusCode?: number }).statusCode || 502;
    const messageErr = err instanceof Error ? err.message : 'Failed to reach the PIE GenAI Platform.';
    res.status(status).json({ error: messageErr });
  }
});

app.get('/api/ai/platform-chat/health', async (_req: Request, res: Response) => {
  res.json(await platformHealth());
});

// ---------- External Backend Bridge (Java Gateway :8080, Risk Engine :8081, Python FastAPI :8000) ----------
// Addresses come from this server's settings only. They used to come from the
// request, which let a caller send a user's access token to any address.
function backendConfig(req: Request): BackendConnectionConfig {
  return {
    javaGatewayUrl: process.env.PIE_GATEWAY_URL?.trim() || 'http://localhost:8080',
    javaRiskEngineUrl: process.env.PIE_RISK_ENGINE_URL?.trim() || 'http://localhost:8081',
    pythonAnalyticsUrl: process.env.PIE_ANALYTICS_URL?.trim() || 'http://localhost:8000',
    preferExternalData: Boolean(req.body?.preferExternalData),
  };
}

app.post('/api/backend/probe', async (req: Request, res: Response) => {
  const config = backendConfig(req);
  const gatewayAccessToken = (req as AuthenticatedRequest).access!.token;
  const results = await probeBackendServices(config, gatewayAccessToken);
  res.json({ results });
});

app.post('/api/backend/sync', async (req: Request, res: Response) => {
  const config = backendConfig(req);
  const symbol = (req.body?.symbol as IndexSymbol) || 'NIFTY 50';
  const gatewayAccessToken = (req as AuthenticatedRequest).access!.token;
  const synced = await fetchSyncedMarketContracts(config, symbol, gatewayAccessToken);
  res.json(synced);
});

app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  const status = (err as { status?: number })?.status ?? 500; // A request Express could not read has its own.
  if (status >= 500) console.error(`${req.method} ${req.path} failed:`, err instanceof Error ? err.message : err);
  if (res.headersSent) next(err);
  else res.status(status).json({ error: status >= 500 ? 'Something went wrong. Try again.' : 'That request could not be read.' });
});

async function startServer() {
  if (process.env.NODE_ENV === 'production' && (process.env.PIE_SESSION_SECRET?.trim().length ?? 0) < 32) {
    throw new Error('PIE_SESSION_SECRET must be set to at least 32 characters in production.');
  }
  await migrate();
  await authoritativeDb.seed();
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*page}', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  void syncApprovals(await authoritativeDb.approvedAmounts());
  const housekeeping = () =>
    Promise.all([revokeExpired(), suspendUnverified()]).catch((err) =>
      console.error('Housekeeping failed, will retry:', err instanceof Error ? err.message : err)
    );
  void housekeeping();
  setInterval(() => void housekeeping(), 10 * 60 * 1000).unref();
  const brokerDay = () => void readAfterTheMarket().catch((err) => console.error('Broker histories not read, will retry:', err instanceof Error ? err.message : err));
  brokerDay();
  setInterval(brokerDay, 10 * 60 * 1000).unref();

  // On a developer machine, only that machine can connect. Set HOST to change it.
  const host = process.env.HOST?.trim() || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
  app.listen(PORT, host, () => {
    console.log(`PIE Trader server listening on http://${host === '127.0.0.1' ? 'localhost' : host}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error(`PIE Trader could not start: ${err instanceof Error ? err.message || (err as NodeJS.ErrnoException).code : err}`);
  console.error('If this is about the database: start it with "docker compose up -d postgres" in infrastructure/, then run "bash scripts/setup-keycloak.sh".');
  process.exit(1);
});
