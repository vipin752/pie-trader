/**
 * Sign-in and sessions.
 *
 * Keycloak holds the accounts, passwords, email verification and MFA. This
 * server runs the OIDC code flow with PKCE, keeps the Keycloak tokens to
 * itself, and gives the browser one HttpOnly cookie that scripts cannot read.
 */
import crypto from 'node:crypto';
import type { Request } from 'express';
import type { UserSession } from '../../src/types/pie';

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const LOGIN_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_LOGINS = 5_000;
const RENEW_BEFORE_EXPIRY_MS = 30_000;

function getSessionSecret(): string {
  const configured = process.env.PIE_SESSION_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : EPHEMERAL_FALLBACK_SECRET;
}

// ---------- Signed sessions ----------
/** Signed-out sessions, kept only until they would have expired anyway. */
const revokedSessions = new Map<string, number>();

export type SignedSession = UserSession & { sid: string; expiresAt: number };

export function signSessionToken(session: UserSession, ttlMs = SESSION_TTL_MS): { token: string; session: SignedSession } {
  const signed: SignedSession = {
    ...session,
    sid: session.sid ?? crypto.randomUUID(),
    expiresAt: session.expiresAt ?? Date.now() + ttlMs,
  };
  const payload = Buffer.from(JSON.stringify(signed)).toString('base64url');
  const signature = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  return { token: `${payload}.${signature}`, session: signed };
}

export function verifySessionToken(token: string | undefined): SignedSession | null {
  const [payload, signature, extra] = (token ?? '').split('.');
  if (!payload || !signature || extra !== undefined) return null;
  const expected = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  if (!sameText(signature, expected)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as SignedSession;
    if (!session?.email || !session.sid || !(session.expiresAt > Date.now())) return null;
    return revokedSessions.has(session.sid) ? null : session;
  } catch {
    return null;
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// ---------- Cookies ----------
const LOGIN_COOKIE = 'pie_login';

/** With https, the __Host- prefix makes the browser refuse the cookie unless
 * it is Secure and belongs to exactly this host. */
const sessionCookieName = (secure: boolean) => (secure ? '__Host-pie_session' : 'pie_session');

export function cookie(name: string, value: string, options: { secure: boolean; maxAgeMs: number; path?: string }): string {
  return `${name}=${value}; HttpOnly; SameSite=Lax; Path=${options.path ?? '/'}; Max-Age=${Math.floor(options.maxAgeMs / 1000)}${options.secure ? '; Secure' : ''}`;
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  return (header ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

export function isSecure(req: Request): boolean {
  return resolveAppBaseUrl(req).startsWith('https:');
}

export const sessionCookie = (token: string, secure: boolean) =>
  cookie(sessionCookieName(secure), token, { secure, maxAgeMs: SESSION_TTL_MS });
export const clearSessionCookie = (secure: boolean) => cookie(sessionCookieName(secure), '', { secure, maxAgeMs: 0 });
export const readSessionToken = (req: Request) => readCookie(req.headers.cookie, sessionCookieName(isSecure(req)));

export function resolveAppBaseUrl(req: Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured && configured !== 'MY_APP_URL' && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  const host = (req.header('x-forwarded-host') || req.header('host') || 'localhost:3000').split(',')[0].trim();
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  return `${local ? 'http' : 'https'}://${host}`;
}

// ---------- Keycloak login (Authorization Code + PKCE) ----------
interface OidcConfig {
  clientId: string;
  clientSecret: string;
  authUrl: string;
  tokenUrl: string;
  userInfoUrl: string;
}

function oidcConfig(): OidcConfig | null {
  const read = (name: string) => process.env[`CUSTOM_OIDC_${name}`]?.trim() ?? '';
  const config = {
    clientId: read('CLIENT_ID'),
    clientSecret: read('CLIENT_SECRET'),
    authUrl: read('AUTH_URL'),
    tokenUrl: read('TOKEN_URL'),
    userInfoUrl: read('USERINFO_URL'),
  };
  return Object.values(config).every(Boolean) ? config : null;
}

export const isLoginConfigured = () => oidcConfig() !== null;

const pendingLogins = new Map<string, { codeVerifier: string; redirectUri: string; createdAt: number }>();

export function beginLogin(baseUrl: string): { url: string; cookie: string } | null {
  const config = oidcConfig();
  if (!config) return null;
  const now = Date.now();
  for (const [state, login] of pendingLogins) if (now - login.createdAt > LOGIN_TTL_MS) pendingLogins.delete(state);
  // Still full of recent ones: drop the oldest, so memory stays bounded.
  if (pendingLogins.size >= MAX_PENDING_LOGINS) pendingLogins.delete(pendingLogins.keys().next().value!);

  const state = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const redirectUri = `${baseUrl}/api/auth/oauth/oidc/callback`;
  pendingLogins.set(state, { codeVerifier, redirectUri, createdAt: now });
  const query = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: crypto.createHash('sha256').update(codeVerifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  return {
    url: `${config.authUrl}?${query}`,
    // Ties the login to the browser that began it.
    cookie: cookie(LOGIN_COOKIE, state, { secure: baseUrl.startsWith('https:'), maxAgeMs: LOGIN_TTL_MS, path: '/api/auth' }),
  };
}

/** The password was right, but the email is not proved yet. */
export interface UnverifiedUser {
  email: string;
  name: string;
  userId: string;
}

export type LoginFailure = 'cancelled' | 'expired' | 'unverified' | 'unavailable';

export async function completeLogin(params: {
  code: string;
  state: string;
  cookieHeader: string | undefined;
}): Promise<{ ok: true; token: string; session: SignedSession; userId: string } | { ok: false; reason: LoginFailure; unverified?: UnverifiedUser }> {
  const config = oidcConfig();
  const login = pendingLogins.get(params.state);
  const cookieState = readCookie(params.cookieHeader, LOGIN_COOKIE) ?? '';
  if (!config || !login || !params.code || !sameText(cookieState, params.state)) return { ok: false, reason: 'expired' };
  pendingLogins.delete(params.state);
  if (Date.now() - login.createdAt > LOGIN_TTL_MS) return { ok: false, reason: 'expired' };

  let tokens: TokenResponse;
  let profile: { email?: unknown; email_verified?: unknown; name?: unknown; sub?: unknown };
  try {
    const tokenResp = await requestToken(config, {
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: login.redirectUri,
      code_verifier: login.codeVerifier,
    });
    tokens = (await tokenResp.json().catch(() => ({}))) as TokenResponse;
    if (!tokenResp.ok || !tokens.access_token) {
      console.error(`Keycloak refused the login code (HTTP ${tokenResp.status}). Check CUSTOM_OIDC_CLIENT_SECRET.`);
      return { ok: false, reason: 'unavailable' };
    }
    const profileResp = await fetch(config.userInfoUrl, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!profileResp.ok) return { ok: false, reason: 'unavailable' };
    profile = (await profileResp.json()) as typeof profile;
  } catch (err) {
    console.error('Login failed:', err instanceof Error ? err.message : err);
    return { ok: false, reason: 'unavailable' };
  }

  const email = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
  const name = (typeof profile.name === 'string' && profile.name.trim() ? profile.name.trim() : email.split('@')[0]).slice(0, 80);
  const userId = typeof profile.sub === 'string' ? profile.sub : '';
  if (!email.includes('@') || !userId) return { ok: false, reason: 'unavailable' };
  if (profile.email_verified !== true) return { ok: false, reason: 'unverified', unverified: { email, name, userId } };

  const signed = signSessionToken({
    email,
    displayName: name,
    role: 'Trader',
    riskProfile: 'Conservative',
    // MFA is enforced by Keycloak; this server has not seen proof of it.
    mfaVerified: false,
    sessionMode: 'PAPER_DESK',
    authProvider: 'oidc',
  });
  const now = Date.now();
  for (const [sid, record] of tokensBySession) if (record.sessionEndsAt <= now) tokensBySession.delete(sid);
  tokensBySession.set(signed.session.sid, toRecord(tokens, email, signed.session.expiresAt));
  return { ok: true, ...signed, userId };
}

// ---------- Keycloak tokens: one set per session, on this server only ----------
interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

interface TokenRecord {
  email: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  sessionEndsAt: number;
}

const tokensBySession = new Map<string, TokenRecord>();
const renewals = new Map<string, Promise<GatewayAccess>>();

function toRecord(tokens: TokenResponse, email: string, sessionEndsAt: number, oldRefresh?: string): TokenRecord {
  return {
    email,
    accessToken: tokens.access_token!,
    refreshToken: tokens.refresh_token ?? oldRefresh,
    expiresAt: Date.now() + (typeof tokens.expires_in === 'number' ? tokens.expires_in : 60) * 1000,
    sessionEndsAt,
  };
}

function requestToken(config: OidcConfig, fields: Record<string, string>): Promise<Response> {
  return fetch(config.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...fields }).toString(),
    signal: AbortSignal.timeout(10_000),
  });
}

/** The role a plan adds, needed for the workspace. Without it a user can sign
 * in, but only sees the plans page. */
export const WORKSPACE_PERMISSION = 'trader.read';

/** Given by hand in Keycloak to the person who runs the platform. */
const OWNER_PERMISSIONS = ['trader.ops', 'trader.admin'];

export function isOwner(permissions: string[]): boolean {
  return OWNER_PERMISSIONS.every((permission) => permissions.includes(permission));
}

export type GatewayAccess =
  | { status: 'ok'; token: string; permissions: string[]; userId: string }
  /** Signed out, or the Keycloak login behind the session has ended. */
  | { status: 'expired' }
  /** Keycloak could not be reached. The login may still be valid. */
  | { status: 'unavailable' };

/**
 * Reads the claims of an access token. The signature is not checked here:
 * these tokens come straight from the provider's token endpoint, never from
 * the browser, and the gateway verifies them again on every call.
 */
function granted(accessToken: string): GatewayAccess {
  let claims: { permissions?: unknown; sub?: unknown } = {};
  try {
    claims = JSON.parse(Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf-8'));
  } catch {
    // Not a readable token: it carries no permissions.
  }
  return {
    status: 'ok',
    token: accessToken,
    permissions: Array.isArray(claims.permissions) ? claims.permissions.map(String) : [],
    userId: typeof claims.sub === 'string' ? claims.sub : '',
  };
}

/** Current Keycloak access for a session, renewed when near expiry. */
export async function getGatewayAccess(sid: string): Promise<GatewayAccess> {
  const record = tokensBySession.get(sid);
  if (!record) return { status: 'expired' };
  if (record.expiresAt - RENEW_BEFORE_EXPIRY_MS > Date.now()) return granted(record.accessToken);
  // One renewal at a time: refresh tokens are single use, and a page load
  // makes several calls at once.
  let pending = renewals.get(sid);
  if (!pending) {
    pending = renew(sid, record).finally(() => renewals.delete(sid));
    renewals.set(sid, pending);
  }
  return pending;
}

async function renew(sid: string, record: TokenRecord): Promise<GatewayAccess> {
  const config = oidcConfig();
  if (!record.refreshToken || !config) {
    tokensBySession.delete(sid);
    return { status: 'expired' };
  }
  let resp: Response;
  let tokens: TokenResponse;
  try {
    resp = await requestToken(config, { grant_type: 'refresh_token', refresh_token: record.refreshToken });
    if (resp.status >= 500) return { status: 'unavailable' };
    tokens = (await resp.json().catch(() => ({}))) as TokenResponse;
  } catch {
    return { status: 'unavailable' };
  }
  if (tokensBySession.get(sid) !== record) return { status: 'expired' }; // Signed out meanwhile.
  if (!resp.ok || !tokens.access_token) {
    tokensBySession.delete(sid);
    return { status: 'expired' };
  }
  tokensBySession.set(sid, toRecord(tokens, record.email, record.sessionEndsAt, record.refreshToken));
  return granted(tokens.access_token);
}

/** Fetch new tokens on the user's next request, so a role change counts at once. */
export function renewAccessNow(email: string): void {
  for (const record of tokensBySession.values()) if (record.email === email) record.expiresAt = 0;
}

/**
 * Signs a user out here and at Keycloak. Without the Keycloak part, the next
 * person to click Sign in on that computer is let straight in.
 */
export async function endSession(token: string | undefined): Promise<void> {
  const session = verifySessionToken(token);
  if (!session) return;
  const now = Date.now();
  for (const [sid, expiresAt] of revokedSessions) if (expiresAt <= now) revokedSessions.delete(sid);
  revokedSessions.set(session.sid, session.expiresAt);
  const record = tokensBySession.get(session.sid);
  tokensBySession.delete(session.sid);
  const config = oidcConfig();
  if (!record?.refreshToken || !config?.tokenUrl.endsWith('/protocol/openid-connect/token')) return;
  await requestToken(
    { ...config, tokenUrl: config.tokenUrl.replace(/\/token$/, '/logout') },
    { refresh_token: record.refreshToken }
  ).catch(() => undefined); // The local session has already ended.
}
