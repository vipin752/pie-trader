/**
 * Boots the real server.ts and drives it over HTTP, against stand-ins for
 * Keycloak and the Java gateway. Covers registration, login, plans, and who
 * may enter the workspace and reach the broker.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

import { signSessionToken } from '../server/auth/authService';

const PORT = 39_517;
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = 'test-session-secret-0123456789abcdef';
const serverFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../server.ts');

const RISK_KEY = 'risk-key-for-tests-0123456789abcdef';
const risk = { status: 200, approvals: [] as { path: string; key: unknown; body: string }[] };
const idp = {
  permissions: ['trader.read'] as string[],
  emailVerified: true as boolean | undefined,
  expiresIn: 300,
  refreshStatus: 200,
  refreshCalls: 0,
  logoutCalls: 0,
  existing: null as null | { id: string; emailVerified: boolean; enabled: boolean },
  down: false,
  created: [] as Record<string, unknown>[],
  emails: [] as string[],
  roleChanges: [] as string[],
  gatewayAuth: [] as string[],
  usedRefreshTokens: new Set<string>(),
  issued: 0,
  angel: { up: true, ended: false, account: 'A100', ltp: 24650.4, calls: 0, logouts: 0 },
};
function resetIdp() {
  Object.assign(idp, { permissions: ['trader.read'], emailVerified: true, expiresIn: 300, refreshStatus: 200, refreshCalls: 0, logoutCalls: 0, existing: null, down: false, created: [], emails: [], roleChanges: [], gatewayAuth: [], angel: { up: true, ended: false, account: 'A100', ltp: 24650.4, calls: 0, logouts: 0 } });
}

const jwt = () => {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: 'kc-user-1', permissions: idp.permissions, n: Math.random() })}.sig`;
};

let idpServer: Server;
let app: ChildProcess;
let workDir: string;

before(async () => {
  idpServer = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const send = (status: number, json: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      if (req.url === '/plays/NIFTY') return send(200, { symbol: 'NIFTY', history: 0, last_candle: null, cards: [] });
      if (req.url?.startsWith('/api/risk/')) {
        risk.approvals.push({ path: req.url, key: req.headers['x-risk-key'], body });
        return send(risk.status, {});
      }
      const url = req.url ?? '';
      if (url.startsWith('/rest/secure/')) {
        const angel = idp.angel;
        angel.calls += 1;
        assert.equal(req.headers['x-privatekey'], 'angel-key');
        assert.equal(req.headers.authorization, 'Bearer angel-token');
        assert.doesNotMatch(url, /order/i, 'no order endpoint may ever be called');
        if (!angel.up) return send(500, {});
        if (angel.ended) return send(200, { status: false, errorcode: 'AG8002', data: null });
        if (url.endsWith('/getProfile')) return send(200, { status: true, data: { clientcode: angel.account, exchanges: ['NSE'] } });
        if (url.endsWith('/logout')) angel.logouts += 1;
        return send(200, { status: true, data: { fetched: [{ symbolToken: '99926000', ltp: angel.ltp }, { symbolToken: '99926009', ltp: 0 }] } });
      }
      if (url.startsWith('/admin/')) {
        if (idp.down) return send(500, {});
        if (url.endsWith('/users') && req.method === 'POST') {
          if (idp.existing) return send(409, {});
          idp.created.push(JSON.parse(body));
          res.setHeader('Location', `http://kc${url}/new-user`);
          return send(201, {});
        }
        if (url.includes('/execute-actions-email')) {
          idp.emails.push(url);
          return send(204, {});
        }
        if (url.includes('/role-mappings/')) {
          idp.roleChanges.push(`${req.method} ${/users\/([^/]+)/.exec(url)?.[1]} ${JSON.parse(body)[0].name}`);
          idp.permissions = req.method === 'POST' ? ['trader.read'] : [];
          return send(204, {});
        }
        if (url.includes('/roles/')) return send(200, { id: 'role-1', name: url.split('/').pop() });
        if (url.includes('/clients?')) return send(200, [{ id: 'client-1' }]);
        if (url.includes('/users?')) return send(200, idp.existing ? [idp.existing] : []);
      }
      if (url.startsWith('/api/broker/') || url.startsWith('/actuator')) {
        idp.gatewayAuth.push(String(req.headers.authorization));
        if (url.includes('/status')) return send(200, { connected: true, clientId: 'A1' });
        if (url.includes('/test/ltp')) {
          return send(200, url.includes('26000') ? { success: true, ltp: 24650.4 } : { success: false });
        }
        return send(200, { success: true });
      }
      if (req.url?.endsWith('/token')) {
        const refresh = new URLSearchParams(body).get('grant_type') === 'refresh_token';
        if (refresh) {
          idp.refreshCalls += 1;
          if (idp.refreshStatus !== 200) return send(idp.refreshStatus, { error: 'invalid_grant' });
          // Keycloak is set to single-use refresh tokens.
          const used = new URLSearchParams(body).get('refresh_token') ?? '';
          if (idp.usedRefreshTokens.has(used)) return send(400, { error: 'invalid_grant' });
          idp.usedRefreshTokens.add(used);
        }
        return send(200, { access_token: jwt(), refresh_token: `r${(idp.issued += 1)}`, expires_in: refresh ? 300 : idp.expiresIn });
      }
      if (req.url?.endsWith('/userinfo')) {
        return send(200, { email: 'user@example.com', name: 'User', email_verified: idp.emailVerified });
      }
      if (req.url?.endsWith('/logout')) idp.logoutCalls += 1;
      return send(200, {});
    });
  });
  await new Promise<void>((r) => idpServer.listen(0, '127.0.0.1', r));
  const address = idpServer.address();
  const standIn = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  const realm = `${standIn}/realms/x/protocol/openid-connect`;

  workDir = mkdtempSync(path.join(tmpdir(), 'pie-login-'));
  app = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), serverFile], {
    cwd: workDir,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(PORT),
      APP_URL: BASE,
      PIE_SESSION_SECRET: SECRET,
      ANGEL_PUBLISHER_API_KEY: 'angel-key',
      ANGEL_API_URL: standIn,
      ANGEL_LOGIN_URL: `${standIn}/angel-login`,
      PIE_VAULT_KEY: 'ab'.repeat(32),
      PIE_DEMO_MODE: '',
      PIE_REGISTRAR_CLIENT_ID: 'pie-registrar',
      PIE_REGISTRAR_CLIENT_SECRET: 's',
      PIE_GATEWAY_URL: standIn,
      PIE_RISK_ENGINE_URL: standIn,
      PIE_ANALYTICS_URL: standIn,
      PIE_RISK_KEY: RISK_KEY,
      PIE_PAYMENTS_ENABLED: '',
      CUSTOM_OIDC_CLIENT_ID: 'pie-trader-web',
      CUSTOM_OIDC_CLIENT_SECRET: 's',
      CUSTOM_OIDC_AUTH_URL: `${realm}/auth`,
      CUSTOM_OIDC_TOKEN_URL: `${realm}/token`,
      CUSTOM_OIDC_USERINFO_URL: `${realm}/userinfo`,
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 150; i += 1) {
    if (await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start');
});

after(async () => {
  // Windows will not delete a folder that a running process is using, so wait
  // for the server to exit before removing its working directory.
  if (app && app.exitCode === null && app.signalCode === null) {
    const exited = once(app, 'exit');
    app.kill();
    await exited;
  }
  idpServer?.close();
  if (workDir) rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const cookieOf = (resp: Response) => (resp.headers.get('set-cookie') ?? '').split(';')[0];

async function startLogin() {
  const resp = await fetch(`${BASE}/api/auth/login`, { redirect: 'manual' });
  return {
    state: new URL(resp.headers.get('location')!).searchParams.get('state') ?? '',
    cookie: cookieOf(resp),
    cookieHeader: resp.headers.get('set-cookie') ?? '',
  };
}
const callback = (state: string, cookie: string) =>
  fetch(`${BASE}/api/auth/oauth/oidc/callback?code=c&state=${encodeURIComponent(state)}`, { headers: { cookie }, redirect: 'manual' });

/** Signs in and returns the session cookie. */
async function login(): Promise<string> {
  const { state, cookie } = await startLogin();
  const resp = await callback(state, cookie);
  assert.equal(resp.headers.get('location'), '/');
  return cookieOf(resp);
}
const call = (url: string, cookie?: string, method = 'GET', body: unknown = {}, headers: Record<string, string> = {}) =>
  fetch(`${BASE}${url}`, {
    method,
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });

test('LOGIN-1: there is no way to make an account or a session without Keycloak', async () => {
  for (const route of ['/api/auth/register', '/api/auth/login']) {
    assert.equal((await call(route, undefined, 'POST', { email: 'anyone@gmail.com', password: 'long-enough-password' })).status, 404, route);
  }
  assert.deepEqual(await (await call('/api/auth/options')).json(), { signInReady: true, registrationReady: true });
});

test('LOGIN-2: an approved user gets in; no session, a forged one or an email-account one does not', async () => {
  resetIdp();
  const token = await login();
  assert.equal((await call('/api/desk/state', token)).status, 200);
  assert.equal((await call('/api/auth/session', token)).status, 200);
  assert.equal((await call('/api/desk/state')).status, 401);
  assert.equal((await call('/api/desk/state', `${token}x`)).status, 401);

  // Correctly signed, but with no Keycloak login behind it.
  process.env.PIE_SESSION_SECRET = SECRET;
  const { token: unbacked } = signSessionToken({
    email: 'user@example.com', displayName: 'x', role: 'x', riskProfile: 'Conservative',
    mfaVerified: false, sessionMode: 'PAPER_DESK', authProvider: 'oidc',
  });
  assert.equal((await call('/api/desk/state', `pie_session=${unbacked}`)).status, 401);
  // The old ways of sending a session no longer count.
  const bare = token.replace('pie_session=', '');
  assert.equal((await call('/api/desk/state', undefined, 'GET', {}, { 'x-pie-session': bare, authorization: `Bearer ${bare}` })).status, 401);
});

test('LOGIN-3: a verified user without a plan can sign in but not open the workspace', async () => {
  resetIdp();
  idp.permissions = [];
  const token = await login();
  const info = (await (await call('/api/auth/session', token)).json()) as Record<string, unknown>;
  assert.equal(info.hasWorkspace, false);
  for (const url of ['/api/desk/state', '/api/ai/telemetry']) assert.equal((await call(url, token)).status, 402, url);
  assert.equal((await call('/api/subscription', token)).status, 200);
});

test('LOGIN-4: an email that is unverified, or not stated as verified, is refused', async () => {
  for (const value of [false, undefined]) {
    resetIdp();
    idp.emailVerified = value;
    const { state, cookie } = await startLogin();
    const resp = await callback(state, cookie);
    assert.equal(resp.headers.get('location'), '/?signin=unverified');
    assert.equal(resp.headers.get('set-cookie'), null);
  }
});

test('LOGIN-5: a login link only works once and only in the browser that started it', async () => {
  resetIdp();
  const first = await startLogin();
  const other = await startLogin();
  const outcome = async (state: string, cookie: string) => (await callback(state, cookie)).headers.get('location');
  assert.equal(await outcome(first.state, ''), '/?signin=expired');
  assert.equal(await outcome(first.state, other.cookie), '/?signin=expired');
  assert.equal(await outcome(first.state, first.cookie), '/');
  assert.equal(await outcome(first.state, first.cookie), '/?signin=expired');
});

test('LOGIN-6: scripts cannot read the session, and other sites cannot use it', async () => {
  resetIdp();
  const { state, cookie, cookieHeader } = await startLogin();
  const resp = await callback(state, cookie);
  for (const header of [cookieHeader, resp.headers.get('set-cookie') ?? '']) assert.match(header, /HttpOnly; SameSite=Lax/);
  assert.equal(await resp.text().then((t) => t.includes('pie_session')), false);
  const session = cookieOf(resp);
  assert.equal((await call('/api/desk/kill-switch', session, 'POST', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('/api/desk/kill-switch', session, 'POST', {}, { origin: 'null' })).status, 403);
  assert.equal((await call('/api/desk/kill-switch', session, 'POST', {}, { origin: BASE })).status, 200);
});

test('LOGIN-7: logout ends the session here and at the identity provider', async () => {
  resetIdp();
  const token = await login();
  const out = await call('/api/auth/logout', token, 'POST');
  assert.match(out.headers.get('set-cookie') ?? '', /Max-Age=0/);
  assert.equal((await call('/api/desk/state', token)).status, 401);
  assert.equal(idp.logoutCalls, 1);
  await login();
  assert.equal((await call('/api/desk/state', token)).status, 401, 'the old session stays ended after a new login');
});

test('LOGIN-8: many calls at once share a single token renewal', async () => {
  resetIdp();
  idp.expiresIn = 1;
  const token = await login();
  const statuses = await Promise.all(Array.from({ length: 25 }, async () => (await call('/api/desk/state', token)).status));
  assert.deepEqual([...new Set(statuses)], [200]);
  assert.equal(idp.refreshCalls, 1);
});

test('LOGIN-9: losing the role or the account ends access; an outage only pauses it', async () => {
  resetIdp();
  idp.expiresIn = 1;
  const paused = await login();
  idp.refreshStatus = 503;
  assert.equal((await call('/api/desk/state', paused)).status, 503);
  idp.refreshStatus = 200;
  assert.equal((await call('/api/desk/state', paused)).status, 200);

  const demoted = await login();
  idp.permissions = [];
  assert.equal((await call('/api/desk/state', demoted)).status, 402);

  resetIdp();
  idp.expiresIn = 1;
  const disabled = await login();
  idp.refreshStatus = 400;
  assert.equal((await call('/api/desk/state', disabled)).status, 401);
});

test('DESK-1: no orders on sample prices, and no pretend broker connection', async () => {
  resetIdp();
  const token = await login();
  for (const route of ['automation/run-cycle', 'orders/paper', 'basket/execute', 'reservations/r1/fill', 'positions/p1/scale', 'positions/p1/ltp']) {
    assert.equal((await call(`/api/desk/${route}`, token, 'POST')).status, 409, route);
  }
  assert.equal((await call('/api/desk/brokers/toggle', token, 'POST')).status, 501);
  assert.equal((await call('/api/desk/kill-switch', token, 'POST')).status, 200, 'the kill switch always works');
});

const person = { name: 'Asha Rao', email: 'asha@example.com', mobile: '+91 98765 43210', password: 'correct horse 42', acceptTerms: true };
const register = (patch: Record<string, unknown> = {}) => call('/api/account/register', undefined, 'POST', { ...person, ...patch });

test('REGISTER-1: a new user is created without access, keeps the chosen password and gets one email', async () => {
  resetIdp();
  const resp = await register();
  assert.equal(resp.status, 202);
  const user = idp.created[0];
  assert.deepEqual([user.email, user.firstName, user.lastName, user.emailVerified], ['asha@example.com', 'Asha', 'Rao', false]);
  assert.deepEqual(user.credentials, [{ type: 'password', value: 'correct horse 42', temporary: false }]);
  assert.deepEqual(user.requiredActions, ['VERIFY_EMAIL']);
  assert.ok(!('realmRoles' in user) && !('clientRoles' in user));
  assert.equal(idp.emails.length, 1);
  assert.equal(idp.roleChanges.length, 0);
});

test('REGISTER-2: existing emails get the same answer; only unfinished ones get another email', async () => {
  resetIdp();
  idp.existing = { id: 'u', emailVerified: true, enabled: true };
  const verified = await register({ email: 'b@example.com' });
  assert.equal(idp.emails.length, 0);
  idp.existing = { id: 'u', emailVerified: false, enabled: true };
  const unfinished = await register({ email: 'c@example.com' });
  assert.equal(idp.emails.length, 1);
  assert.deepEqual([verified.status, await verified.text()], [unfinished.status, await unfinished.text()]);
});

test('REGISTER-3: bad details are refused and an outage is reported, not hidden', async () => {
  resetIdp();
  for (const patch of [{ name: 'A' }, { name: '<b>x</b>' }, { email: 'nope' }, { mobile: '12345' }, { mobile: '1234567890' }, { acceptTerms: false }, { email: ['a@b.co'] }, { password: 'short' }, { password: undefined }, { password: ['x'] }, { password: 'Asha@example.com' }]) {
    assert.equal((await register(patch)).status, 400, JSON.stringify(patch));
  }
  assert.equal(idp.created.length, 0);
  idp.down = true;
  assert.equal((await register({ email: 'd@example.com' })).status, 503);
});

test('REGISTER-4: repeated attempts are limited', async () => {
  resetIdp();
  const statuses: number[] = [];
  for (let i = 0; i < 4; i += 1) statuses.push((await register({ email: 'same@example.com' })).status);
  assert.equal(statuses.at(-1), 429);
});

test('PLAN-1: starting the demo opens the workspace at once, and repeating it adds no time', async () => {
  resetIdp();
  idp.permissions = [];
  const token = await login();
  assert.equal((await call('/api/desk/state', token)).status, 402);
  assert.equal((await call('/api/subscription/activate', token, 'POST', { planId: 'demo' })).status, 200);
  assert.deepEqual(idp.roleChanges, ['POST kc-user-1 trader.read']);
  assert.equal((await call('/api/desk/state', token)).status, 200);

  const until = async () => ((await (await call('/api/subscription', token)).json()) as { current: { expiresAt: number } }).current.expiresAt;
  const first = await until();
  await call('/api/subscription/activate', token, 'POST', { planId: 'demo' });
  assert.equal(await until(), first);
});

test('PLAN-2: a paid plan cannot be taken for free, and payment routes are off', async () => {
  resetIdp();
  idp.permissions = [];
  const token = await login();
  assert.equal((await call('/api/subscription/activate', token, 'POST', { planId: 'pro' })).status, 409);
  assert.equal((await call('/api/subscription/activate', token, 'POST', { planId: 'x' })).status, 400);
  assert.equal((await call('/api/subscription/checkout', token, 'POST', { planId: 'pro' })).status, 409);
  assert.equal((await call('/api/payments/razorpay/webhook', undefined, 'POST')).status, 400);
  assert.equal((await call('/api/subscription')).status, 401);
  assert.equal(idp.roleChanges.length, 0);
});

test('BROKER-1: only the owner reaches the broker; a missing price is not invented', async () => {
  resetIdp();
  const user = await login();
  for (const url of ['/api/broker/status', '/api/broker/prices', '/api/broker/plays']) assert.equal((await call(url, user)).status, 403);
  assert.equal((await call('/api/broker/login', user, 'POST', { totp: '123456' })).status, 403);

  idp.permissions = ['trader.read', 'trader.ops', 'trader.admin'];
  const owner = await login();
  assert.deepEqual(await (await call('/api/broker/status', owner)).json(), { connected: true, clientId: 'A1' });
  assert.equal(((await (await call('/api/broker/plays', owner)).json()) as { symbol: string }).symbol, 'NIFTY');
  const { prices } = (await (await call('/api/broker/prices', owner)).json()) as { prices: { price: number | null }[] };
  assert.deepEqual(prices.map((p) => p.price), [24650.4, null, null, null]);
  const calls = idp.gatewayAuth.length;
  await Promise.all(Array.from({ length: 10 }, () => call('/api/broker/prices', owner)));
  assert.equal(idp.gatewayAuth.length, calls, 'prices are shared between open tabs');
  assert.equal((await call('/api/broker/login', owner, 'POST', { totp: 'abc' })).status, 400);
  assert.equal((await call('/api/broker/login', owner, 'POST', { totp: '123456' })).status, 200);
});

test('BROKER-2: a caller cannot redirect a user token to another address', async () => {
  resetIdp();
  const token = await login();
  let leaked = 0;
  const thief = createServer((_req, res) => {
    leaked += 1;
    res.end('{}');
  });
  await new Promise<void>((r) => thief.listen(0, '127.0.0.1', r));
  const address = thief.address();
  const evil = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  const body = { javaGatewayUrl: evil, javaRiskEngineUrl: evil, pythonAnalyticsUrl: evil, preferExternalData: true, symbol: 'NIFTY 50' };
  for (const url of ['/api/backend/probe', '/api/backend/sync']) assert.equal((await call(url, token, 'POST', body)).status, 200);
  thief.close();
  assert.equal(leaked, 0);
});

test('SESSION-1: each device has its own login; signing out one keeps the other', async () => {
  resetIdp();
  const phone = await login();
  const laptop = await login();
  await call('/api/auth/logout', phone, 'POST');
  assert.equal((await call('/api/desk/state', phone)).status, 401);
  assert.equal((await call('/api/desk/state', laptop)).status, 200);
});

const profile = {
  approvedCapitalInr: 200000, approveAmount: true,
  experience: 'beginner', instruments: ['NIFTY 50', 'made-up'], timeframe: '15m', riskPreference: 'Conservative',
  maxTradesPerDay: 2, avoidExpiryDay: true, avoidOvernight: true, aiStyle: 'brief',
};

test('PROFILE-1: every save is a new version and can only tighten the limits', async () => {
  resetIdp();
  const token = await login();
  const save = async (patch: object) => (await call('/api/profile', token, 'POST', { ...profile, ...patch })).json() as Promise<{ profile: { version: number; instruments: string[] } }>;
  const limits = async () => ((await (await call('/api/desk/state', token)).json()) as { desk: { limits: Record<string, number> } }).desk.limits;
  const first = await save({});
  assert.deepEqual(first.profile.instruments, ['NIFTY 50']);
  assert.equal((await limits()).maxTradesPerDay, 2);
  const second = await save({ maxTradesPerDay: 20 });
  assert.equal(second.profile.version, first.profile.version + 1);
  assert.equal((await limits()).maxTradesPerDay, 4, 'the platform limit still applies');
  for (const bad of [{ instruments: [] }, { instruments: 'NIFTY 50' }, { maxTradesPerDay: 0 }, { maxTradesPerDay: 2.5 }, { maxTradesPerDay: '2' }, { riskPreference: 'YOLO' }, { aiStyle: undefined }]) {
    assert.equal((await call('/api/profile', token, 'POST', { ...profile, ...bad })).status, 400, JSON.stringify(bad));
  }
  const info = (await (await call('/api/auth/session', token)).json()) as Record<string, unknown>;
  assert.equal(info.hasProfile, true);
});

test('APPROVAL-1: nothing can go past the amount the client approved', async () => {
  resetIdp();
  const token = await login();
  const post = (path: string, body: object) => call(path, token, 'POST', body);
  const desk = async () => ((await (await call('/api/desk/state', token)).json()) as { desk: { limits: Record<string, number>; deploymentConfig: Record<string, number>; strategies: { allocatedInr: number }[] } }).desk;

  for (const bad of [0, -5, 999, 1500.5, '30000', null, 1e12]) {
    assert.equal((await post('/api/profile', { ...profile, approvedCapitalInr: bad })).status, 400, String(bad));
  }
  assert.equal((await post('/api/profile', { ...profile, approvedCapitalInr: 30000, approveAmount: false })).status, 400, 'needs approval');

  for (const [amount, loss] of [[30000, 3000], [99999, 9999], [100000, 2000], [200000, 4000], [30000, 3000]] as const) {
    assert.equal((await post('/api/profile', { ...profile, approvedCapitalInr: amount })).status, 200);
    const now = await desk();
    assert.equal(now.deploymentConfig.authorizedAllocationInr, amount);
    assert.equal(now.limits.dailyLossLimitInr, loss);
    assert.equal(now.deploymentConfig.dailyLossLimitInr, loss);
  }
  // Saving again without changing the amount needs no new approval.
  assert.equal((await post('/api/profile', { ...profile, approvedCapitalInr: 30000, approveAmount: undefined })).status, 200);

  assert.equal((await post('/api/desk/capital/allocation', { nextAmountInr: 55000 })).status, 409);
  await post('/api/desk/capital/config', { patch: { authorizedAllocationInr: 1e6, dailyLossLimitInr: 1e6, maxCapitalPerTradeInr: 1e6, maxRiskPerTradeInr: null } });
  await post('/api/desk/limits', { patch: { dailyLossLimitInr: 1e6 } });
  await post('/api/desk/limits', { profile: 'Aggressive' });
  const after = await desk();
  assert.equal(after.deploymentConfig.authorizedAllocationInr, 30000);
  assert.equal(after.deploymentConfig.maxCapitalPerTradeInr, 30000);
  assert.equal(after.deploymentConfig.maxRiskPerTradeInr, 3000);
  assert.equal(after.deploymentConfig.dailyLossLimitInr, 3000);
  assert.equal(after.limits.dailyLossLimitInr, 3000);
  assert.ok(after.strategies.reduce((sum, s) => sum + s.allocatedInr, 0) <= 30000);
});

test('APPROVAL-2: the Risk Engine gets the amount first, and nothing is saved without it', async () => {
  resetIdp();
  const token = await login();
  const save = (approvedCapitalInr: number) => call('/api/profile', token, 'POST', { ...profile, approvedCapitalInr });
  const saved = async () => ((await (await call('/api/profile', token)).json()) as { profile: { approvedCapitalInr: number } }).profile.approvedCapitalInr;
  assert.equal((await save(200000)).status, 200);
  assert.match(risk.approvals.at(-1)!.path, /^\/api\/risk\/clients\/[^/@]+%40[^/]+\/approval$/);
  assert.deepEqual({ ...risk.approvals.at(-1), path: '' }, { path: '', key: RISK_KEY, body: '{"approvedInr":200000}' });
  for (const [status, expected] of [[500, 503], [401, 503], [409, 409]]) {
    risk.status = status;
    assert.equal((await save(30000)).status, expected);
    assert.equal(await saved(), 200000);
  }
  risk.status = 200;
  assert.equal((await save(30000)).status, 200);
});

async function connectAngel(session: string, query = 'auth_token=angel-token&feed_token=f') {
  const start = await call('/api/brokers/angel/connect', session);
  const nonce = cookieOf(start);
  const back = await call(`/api/brokers/angel/callback?${query}`, `${session}; ${nonce}`);
  return { start, nonce, back, result: back.headers.get('location') };
}
type Overview = { connections: { id: string; accountId: string; status: string }[]; dataSources: Record<string, string> };
const overview = async (session: string) => (await (await call('/api/brokers', session)).json()) as Overview;

test('CONNECT-1: a trader connects through the broker; the token never reaches the browser or the disk in the clear', async () => {
  resetIdp();
  const session = await login();
  const { start, back, result } = await connectAngel(session);
  assert.match(start.headers.get('location') ?? '', /angel-login\?api_key=angel-key&state=/);
  assert.equal(result, '/?broker=connected');
  assert.equal(back.headers.get('referrer-policy'), 'no-referrer');
  const text = await (await call('/api/brokers', session)).text();
  assert.match(text, /A100/);
  assert.doesNotMatch(text, /angel-token|sealed/i);
  const stored = readFileSync(path.join(workDir, '.data/pie_desk_store.json'), 'utf8');
  assert.match(stored, /sealedToken/);
  assert.doesNotMatch(stored, /angel-token/);

  const { prices } = (await (await call('/api/market/prices', session)).json()) as { prices: { price: number | null; source: string }[] };
  assert.deepEqual(prices.map((p) => p.price), [24650.4, null, null, null, null], 'a missing price is never invented');
  assert.equal(prices[0].source, 'angel:A100');
});

test('CONNECT-2: a broker reply without a matching start is refused', async () => {
  resetIdp();
  const session = await login();
  const back = async (cookies: string, query = 'auth_token=angel-token') => (await call(`/api/brokers/angel/callback?${query}`, cookies)).headers.get('location');
  assert.equal(await back(session), '/?broker=failed', 'no start at all');
  assert.equal((await connectAngel(session, 'auth_token=angel-token&state=wrong')).result, '/?broker=failed');
  assert.equal((await connectAngel(session, 'feed_token=f')).result, '/?broker=failed');
  const used = await connectAngel(session);
  assert.equal(await back(`${session}; ${used.nonce}`), '/?broker=failed', 'a start works once');
  const signedOut = await call('/api/brokers/angel/callback?auth_token=angel-token', used.nonce, 'GET', {}, { accept: 'text/html' });
  assert.equal(signedOut.headers.get('location'), '/?signin=expired');
});

test('CONNECT-3: an outage is shown as a price problem; an ended broker session asks to reconnect', async () => {
  resetIdp();
  const session = await login();
  await connectAngel(session);
  const status = async () => {
    await call('/api/market/prices', session);
    return (await overview(session)).connections.find((c) => c.accountId === 'A100')?.status;
  };
  idp.angel.up = false;
  assert.equal(await status(), 'feed-problem');
  await new Promise((r) => setTimeout(r, 3_100)); // Past the price cache.
  idp.angel.up = true;
  assert.equal(await status(), 'connected');
  await new Promise((r) => setTimeout(r, 3_100));
  idp.angel.ended = true;
  assert.equal(await status(), 'expired');
  const before = idp.angel.calls;
  await call('/api/market/prices', session);
  assert.equal(idp.angel.calls, before, 'an ended session is not asked again');
});

test('CONNECT-4: several accounts, a chosen source per index, and disconnecting', async () => {
  resetIdp();
  const session = await login();
  await connectAngel(session);
  idp.angel.account = 'B200';
  await connectAngel(session);
  const second = (await overview(session)).connections.find((c) => c.accountId === 'B200')!;
  const choose = (body: object) => call('/api/brokers/source', session, 'POST', body);
  assert.equal((await choose({ index: 'BANKNIFTY', id: second.id })).status, 200);
  assert.equal((await choose({ index: 'BANKNIFTY', id: 'not-mine' })).status, 400);
  assert.equal((await choose({ index: 'DOGE', id: second.id })).status, 400);
  assert.equal((await overview(session)).dataSources.BANKNIFTY, second.id);
  assert.equal((await call('/api/brokers/disconnect', session, 'POST', { id: second.id })).status, 200);
  assert.equal(idp.angel.logouts, 1);
  assert.equal((await overview(session)).dataSources.BANKNIFTY, undefined);
  assert.equal((await call('/api/brokers/disconnect', session, 'POST', { id: second.id })).status, 404);
});
