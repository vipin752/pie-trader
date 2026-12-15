/**
 * Boots the real server.ts and drives it over HTTP, against stand-ins for
 * Keycloak and the Java gateway. Covers registration, login, plans, and who
 * may enter the workspace and reach the broker.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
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
};
function resetIdp() {
  Object.assign(idp, { permissions: ['trader.read'], emailVerified: true, expiresIn: 300, refreshStatus: 200, refreshCalls: 0, logoutCalls: 0, existing: null, down: false, created: [], emails: [], roleChanges: [], gatewayAuth: [] });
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
      const url = req.url ?? '';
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
        }
        return send(200, { access_token: jwt(), refresh_token: 'r', expires_in: refresh ? 300 : idp.expiresIn });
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
      PIE_ALLOW_DIRECT_LOGIN: '',
      PIE_DEMO_MODE: '',
      PIE_REGISTRAR_CLIENT_ID: 'pie-registrar',
      PIE_REGISTRAR_CLIENT_SECRET: 's',
      PIE_GATEWAY_URL: standIn,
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

async function startLogin() {
  const resp = await fetch(`${BASE}/api/auth/oauth/oidc/url`);
  const { url } = (await resp.json()) as { url: string };
  return {
    state: new URL(url).searchParams.get('state') ?? '',
    cookie: (resp.headers.get('set-cookie') ?? '').split(';')[0],
    cookieHeader: resp.headers.get('set-cookie') ?? '',
  };
}
const callback = (state: string, cookie: string) =>
  fetch(`${BASE}/api/auth/oauth/oidc/callback?code=c&state=${encodeURIComponent(state)}`, { headers: { cookie } });

async function login(): Promise<string> {
  const { state, cookie } = await startLogin();
  const resp = await callback(state, cookie);
  const html = await resp.text();
  assert.equal(resp.status, 200, html);
  return /"token":"([^"]+)"/.exec(html)![1];
}
const call = (url: string, token?: string, method = 'GET', body: unknown = {}) =>
  fetch(`${BASE}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { 'x-pie-session': token } : {}) },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });

test('LOGIN-1: nobody can create an account with just any email', async () => {
  for (const route of ['register', 'login']) {
    const resp = await fetch(`${BASE}/api/auth/${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'anyone@gmail.com', password: 'long-enough-password' }),
    });
    assert.equal(resp.status, 403, route);
  }
  const { providers } = (await (await call('/api/auth/providers')).json()) as { providers: { id: string; configured: boolean }[] };
  assert.deepEqual(providers.filter((p) => p.configured).map((p) => p.id), ['oidc']);
});

test('LOGIN-2: an approved user gets in; no session, a forged one or an email-account one does not', async () => {
  resetIdp();
  const token = await login();
  assert.equal((await call('/api/desk/state', token)).status, 200);
  assert.equal((await call('/api/auth/session', token)).status, 200);
  assert.equal((await call('/api/desk/state')).status, 401);
  assert.equal((await call('/api/desk/state', `${token}x`)).status, 401);

  process.env.PIE_SESSION_SECRET = SECRET;
  const emailSession = signSessionToken({
    email: 'user@example.com', displayName: 'x', role: 'x', riskProfile: 'Conservative',
    mfaVerified: false, sessionMode: 'PAPER_DESK', authProvider: 'email',
  }).token;
  assert.equal((await call('/api/desk/state', emailSession)).status, 401);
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
    assert.equal((await callback(state, cookie)).status, 403);
  }
});

test('LOGIN-5: a login link only works once and only in the browser that started it', async () => {
  resetIdp();
  const first = await startLogin();
  assert.match(first.cookieHeader, /HttpOnly/);
  assert.equal((await callback(first.state, '')).status, 400);
  const other = await startLogin();
  assert.equal((await callback(first.state, other.cookie)).status, 400);
  assert.equal((await callback(first.state, first.cookie)).status, 200);
  assert.equal((await callback(first.state, first.cookie)).status, 400);
});

test('LOGIN-6: the result page cannot run injected script and answers only our own origin', async () => {
  const attack = '</script><script>alert(1)</script>';
  const html = await (
    await fetch(`${BASE}/api/auth/oauth/oidc/callback?error=x&error_description=${encodeURIComponent(attack)}`)
  ).text();
  assert.equal(html.match(/<script>/g)?.length, 1);
  assert.ok(html.includes(`"${BASE}"`));
  assert.ok(!html.includes("'*'"));
});

test('LOGIN-7: logout ends the session here and at the identity provider', async () => {
  resetIdp();
  const token = await login();
  assert.equal((await call('/api/auth/logout', token, 'POST')).status, 200);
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

const person = { name: 'Asha Rao', email: 'asha@example.com', mobile: '+91 98765 43210', acceptTerms: true };
const register = (patch: Record<string, unknown> = {}) => call('/api/account/register', undefined, 'POST', { ...person, ...patch });

test('REGISTER-1: a new user is created without access or password and gets one email', async () => {
  resetIdp();
  const resp = await register();
  assert.equal(resp.status, 202);
  const user = idp.created[0];
  assert.deepEqual([user.email, user.firstName, user.lastName, user.emailVerified], ['asha@example.com', 'Asha', 'Rao', false]);
  assert.ok(!('credentials' in user) && !('realmRoles' in user) && !('clientRoles' in user));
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
  for (const patch of [{ name: 'A' }, { name: '<b>x</b>' }, { email: 'nope' }, { mobile: '12345' }, { mobile: '1234567890' }, { acceptTerms: false }, { email: ['a@b.co'] }]) {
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
  for (const url of ['/api/broker/status', '/api/broker/prices']) assert.equal((await call(url, user)).status, 403);
  assert.equal((await call('/api/broker/login', user, 'POST', { totp: '123456' })).status, 403);

  idp.permissions = ['trader.read', 'trader.ops', 'trader.admin'];
  const owner = await login();
  assert.deepEqual(await (await call('/api/broker/status', owner)).json(), { connected: true, clientId: 'A1' });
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
