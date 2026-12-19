/**
 * Boots the real server.ts and drives it over HTTP, against stand-ins for
 * Keycloak and the Java gateway. Covers registration, login, plans, and who
 * may enter the workspace and reach the broker.
 */
import { sealForm } from '../src/services/sealForm';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { SMTPServer } from 'smtp-server';

import { signSessionToken } from '../server/auth/authService';
import { createTestDatabase } from './testDatabase';

const PORT = 39_517;
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = 'test-session-secret-0123456789abcdef';
const serverFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../server.ts');

const RISK_KEY = 'risk-key-for-tests-0123456789abcdef';
const ANALYTICS_KEY = 'e'.repeat(64);
const risk = { status: 200, approvals: [] as { path: string; key: unknown; body: string }[] };
const idp = {
  permissions: ['trader.read'] as string[],
  emailVerified: true as boolean | undefined,
  expiresIn: 300,
  refreshStatus: 200,
  refreshCalls: 0,
  logoutCalls: 0,
  /** Keycloak's users, by id. */
  users: new Map<string, Record<string, unknown>>(),
  signsInAs: { email: 'user@example.com', sub: 'kc-user-1' },
  down: false,
  roleChanges: [] as string[],
  gatewayAuth: [] as string[],
  usedRefreshTokens: new Set<string>(),
  issued: 0,
  brokerLogins: [] as Record<string, string>[],
  orders: [] as Partial<Record<string, string>>[],
  angel: { up: true, ended: false, account: 'A100200', ltp: 24650.4, calls: 0, logouts: 0 },
};
/** Stands in for com.pietrader.access in the Java gateway. Its rules are tested there. */
const java = { openRegistration: true, brokerForEveryone: false, brokerAllowed: new Set<string>(), removed: new Set<string>(), team: new Set<string>(), seen: [] as string[], down: false, stuck: false };
const javaHistory = { open: false, calls: [] as { what: string; body: any; who: string }[] };
function resetIdp() {
  Object.assign(idp, { permissions: ['trader.read'], emailVerified: true, expiresIn: 300, refreshStatus: 200, refreshCalls: 0, logoutCalls: 0, signsInAs: { email: 'user@example.com', sub: 'kc-user-1' }, down: false, roleChanges: [], gatewayAuth: [], angel: { up: true, ended: false, account: 'A100200', ltp: 24650.4, calls: 0, logouts: 0 } });
}

const jwt = () => {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ sub: 'kc-user-1', permissions: idp.permissions, n: Math.random() })}.sig`;
};

const inbox: { to: string; text: string }[] = [];
let mailDown = false;
const smtp = new SMTPServer({
  disabledCommands: ['AUTH', 'STARTTLS'],
  onData(stream, session, done) {
    let text = '';
    stream.on('data', (chunk) => (text += chunk));
    stream.on('end', () => {
      if (mailDown) return done(new Error('mailbox unavailable'));
      inbox.push({ to: (session.envelope.rcptTo[0] as { address: string }).address, text });
      done();
    });
  },
});
let db: pg.Client;
let drop: () => Promise<void>;
let testEnv: Record<string, string>;

let idpServer: Server;
let app: ChildProcess;
let workDir: string;

before(async () => {
  idpServer = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url0 = req.url ?? '';
      const send = (status: number, json: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      if (url0 === '/statement/read') {
        if (body !== 'a statement') return send(422, { detail: 'This is not a readable Excel file (.xlsx).' });
        const row = { day: '2026-12-14', time: null, exchange: 'NSE', side: 'BUY', contract: 'X', qty: 1, price: 1, tradeId: '1', orderId: null, charges: null };
        return send(200, { provider: 'angel', client: 'V1234567', from: '2026-12-01', to: '2026-12-14', periodFromFile: true, rows: Array.from({ length: 2_500 }, (_, i) => ({ ...row, tradeId: String(i) })), withoutId: 2, unplaced: 0 });
      }
      if (url0.startsWith('/api/history/')) {
        const who = String(req.headers.authorization);
        javaHistory.calls.push({ what: `${req.method} ${url0}`, body: body ? JSON.parse(body) : null, who });
        if (url0 === '/api/history/public') return javaHistory.open ? send(200, { open: true, sections: [] }) : void res.writeHead(204).end();
        if (url0 === '/api/history/open') javaHistory.open = JSON.parse(body).open;
        if (url0.startsWith('/api/history/intake/')) return send(200, { added: JSON.parse(body).page?.rows.length ?? 1, known: 0, changed: 0, skipped: 0 });
        if (url0 === '/api/history/mine/foreign') return send(404, { error: 'That account is not yours or has no history.' });
        return send(200, { open: javaHistory.open });
      }
      if (req.url === '/delayed/NIFTY') return void res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"day":"2026-11-18"}');
      if (req.url?.startsWith('/past-day/NIFTY?')) {
        const q = new URL(req.url, 'http://x').searchParams;
        if (q.get('day') === '2020-01-01') return send(404, { detail: 'No NIFTY prices are stored for 01 Jan 2020.' });
        return send(200, { day: q.get('day'), asked: [q.get('strike'), q.get('type')] });
      }
      if (req.url === '/plays/NIFTY' && req.headers['x-pie-key'] !== ANALYTICS_KEY) return send(401, {});
      if (req.url === '/plays/NIFTY') return send(200, { symbol: 'NIFTY', history: 0, last_candle: null, cards: [{ id: 'p1' }, { id: 'p2' }] });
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
        if (/order/i.test(url)) assert.match(`${req.method} ${url}`, /^GET .*\/order\/v1\/(getTradeBook|getOrderBook|getPosition)$/, 'only the three reading calls; none that places or changes an order');
        if (!angel.up) return send(500, {});
        if (angel.ended) return send(200, { status: false, errorcode: 'AG8002', data: null });
        if (url.endsWith('/getProfile')) return send(200, { status: true, data: { clientcode: angel.account, exchanges: ['NSE'] } });
        if (url.endsWith('/logout')) angel.logouts += 1;
        if (url.endsWith('/getTradeBook')) return send(200, { status: true, data: [{ orderid: 'O1', fillid: '7' }] });
        if (url.endsWith('/getOrderBook')) return send(200, { status: true, data: null });
        if (url.endsWith('/getPosition')) return send(200, { status: true, data: null });
        return send(200, { status: true, data: { fetched: [{ symbolToken: '99926000', ltp: angel.ltp }, { symbolToken: '99926009', ltp: 0 }] } });
      }
      if (url.startsWith('/admin/')) {
        if (idp.down) return send(500, {});
        if (url.endsWith('/users') && req.method === 'POST') {
          const user = JSON.parse(body) as Record<string, unknown>;
          if ([...idp.users.values()].some((u) => u.email === user.email)) return send(409, {});
          const id = `kc-${(idp.issued += 1)}`;
          idp.users.set(id, { ...user, id });
          res.setHeader('Location', `http://kc${url}/${id}`);
          return send(201, {});
        }
        const one = /\/users\/([^/?]+)$/.exec(url);
        if (one) {
          const user = idp.users.get(one[1]);
          if (!user) return send(404, {});
          if (req.method === 'DELETE') idp.users.delete(one[1]);
          if (req.method === 'PUT') idp.users.set(one[1], JSON.parse(body));
          return send(req.method === 'GET' ? 200 : 204, user);
        }
        if (url.includes('/role-mappings/')) {
          idp.roleChanges.push(`${req.method} ${/users\/([^/]+)/.exec(url)?.[1]} ${JSON.parse(body)[0].name}`);
          idp.permissions = req.method === 'POST' ? ['trader.read'] : [];
          return send(204, {});
        }
        if (url.includes('/roles/')) return send(200, { id: 'role-1', name: url.split('/').pop() });
        if (url.includes('/clients?')) return send(200, [{ id: 'client-1' }]);
        if (url.includes('/users?')) {
          const email = new URL(url, 'http://kc').searchParams.get('email');
          return send(200, [...idp.users.values()].filter((u) => u.email === email));
        }
      }
      if (url.startsWith('/api/access/')) {
        if (java.down) return send(503, {});
        const email = decodeURIComponent(url.slice('/api/access/'.length));
        const removed = java.removed.has(email);
        return send(200, { mayRegister: !removed && java.openRegistration, mayConnectBroker: !removed && (java.brokerForEveryone || java.brokerAllowed.has(email)), seesHealth: !removed && java.team.has(email) });
      }
      if (url.startsWith('/api/admin/')) {
        java.seen.push(`${req.method} ${url} ${body}`);
        assert.match(String(req.headers.authorization), /^Bearer .+\..+\./, 'the owner\'s own token goes to Java');
        if (body.includes('"OWNER"')) return send(400, { error: 'Choose a role from the list.' });
        if (req.method === 'POST') return send(200, { registered: false });
        return send(200, { openRegistration: java.openRegistration, brokerForEveryone: java.brokerForEveryone, people: [] });
      }
      if (url === '/api/team-health') return send(200, { parts: { redis: { up: true, note: null } } });
      if (url === '/api/audit/plans') return send(200, { p1: { state: 'REFUSED', message: 'The price has already moved away from the plan.' } });
      if (url === '/api/audit/paper-test') return send(200, { verdict: 'RUNNING' });
      if (url === '/api/desk') return send(200, { brokerConnected: true, mode: 'PAPER', moneyState: 'NOT_APPROVED', money: null, positions: [], closedToday: [] });
      if (url.startsWith('/api/options/chain')) return send(200, { asked: url });
      if (url === '/api/broker/funds') return send(200, { net: 5 });
      if (url === '/api/squareoff') {
        assert.equal(body, '{"symbol":"ALL"}');
        return send(200, java.stuck ? { status: 'FAILED', closed: 1, failed: ['NIFTY'] } : { status: 'OK', closed: 2, failed: [] });
      }
      if (url.startsWith('/api/manual-trade')) {
        const order = JSON.parse(body) as Record<string, string>;
        const lots = Number(order.lots);
        if (url.endsWith('/quote')) {
          if (order.strike.startsWith('999')) return send(409, { error: 'NIFTY 99900 CE is not a listed option.' });
          return send(200, { symbol: order.symbol, strike: order.strike, expiry: '2026-12-22', price: 200, stop: 180, target: 260, lots, lotSize: 65, cost: 200 * 65 * lots, risk: 20 * 65 * lots, usualLots: 6, approvedInr: 200000, dailyLossLimitInr: 10000, lostTodayInr: 0 });
        }
        idp.orders.push(order);
        return send(200, lots > 10 ? { status: 'FAILED', message: 'This trade could lose ₹22100, but only ₹10000 of today\'s ₹10000 limit is left.' } : { status: 'OK', message: '', orderId: 'P1', entryPrice: 200, mode: 'PAPER' });
      }
      if (url.startsWith('/api/broker/') || url.startsWith('/actuator')) {
        idp.gatewayAuth.push(String(req.headers.authorization));
        if (url === '/api/broker/login') idp.brokerLogins.push(JSON.parse(body));
        if (url.includes('/status')) return send(200, { connected: true, clientId: 'A1' });
        if (url.includes('/test/ltp')) {
          if (url.includes('99919000') && url.includes('exchange=BSE')) return send(200, { success: true, ltp: 80123.5 });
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
        return send(200, { ...idp.signsInAs, name: 'User', email_verified: idp.emailVerified });
      }
      if (req.url?.endsWith('/logout')) idp.logoutCalls += 1;
      return send(200, {});
    });
  });
  await new Promise<void>((r) => idpServer.listen(0, '127.0.0.1', r));
  const address = idpServer.address();
  const standIn = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  const realm = `${standIn}/realms/x/protocol/openid-connect`;

  await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
  const mail = smtp.server.address();
  const created = await createTestDatabase();
  drop = created.drop;
  db = new pg.Client({ connectionString: created.url, options: '-c search_path=app' });
  await db.connect();

  testEnv = {
    DATABASE_URL: created.url,
    CUSTOM_OIDC_TOKEN_URL: `${realm}/token`,
    PIE_REGISTRAR_CLIENT_ID: 'pie-registrar',
    PIE_REGISTRAR_CLIENT_SECRET: 's',
  };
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
      DATABASE_URL: created.url,
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(typeof mail === 'object' && mail ? mail.port : 0),
      SMTP_USER: '',
      SMTP_FROM: 'no-reply@pietrader.in',
      ANGEL_PUBLISHER_API_KEY: 'angel-key',
      ANGEL_API_URL: standIn,
      ANGEL_LOGIN_URL: `${standIn}/angel-login`,
      PIE_VAULT_KEY: 'ab'.repeat(32),
      PIE_ADMIN_EMAIL: '',
      PIE_DEMO_MODE: '',
      PIE_REGISTRAR_CLIENT_ID: 'pie-registrar',
      PIE_REGISTRAR_CLIENT_SECRET: 's',
      PIE_GATEWAY_URL: standIn,
      PIE_RISK_ENGINE_URL: standIn,
      PIE_ANALYTICS_URL: standIn,
      PIE_RISK_KEY: RISK_KEY,
      PIE_ANALYTICS_KEY: ANALYTICS_KEY,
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
  smtp.close();
  await db?.end();
  await drop?.();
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
const SEALED = /^\/api\/(account\/(register|verify)|broker\/(login|saved-login|orders\/[^/]+\/approve))$/;
/** As the browser does it: routes that carry a secret get an encrypted form. */
const call = async (url: string, cookie?: string, method = 'GET', body: unknown = {}, headers: Record<string, string> = {}) =>
  plain(url, cookie, method, method === 'POST' && SEALED.test(url) ? await sealed(body as Record<string, unknown>) : body, headers);
async function sealed(fields: Record<string, unknown>) {
  const real = globalThis.fetch;
  globalThis.fetch = ((url: string, init?: RequestInit) => real(url.startsWith('/') ? `${BASE}${url}` : url, init)) as typeof fetch;
  try {
    return await sealForm(fields);
  } finally {
    globalThis.fetch = real;
  }
}
const plain = (url: string, cookie?: string, method = 'GET', body: unknown = {}, headers: Record<string, string> = {}) =>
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
  for (const url of ['/api/desk/state', '/api/brokers']) assert.equal((await call(url, token)).status, 402, url);
  assert.equal((await call('/api/subscription', token)).status, 200);
});

test('LOGIN-4: an email that is unverified, or not stated as verified, gets the code page and no session', async () => {
  for (const value of [false, undefined]) {
    resetIdp();
    idp.emailVerified = value;
    const { state, cookie } = await startLogin();
    const resp = await callback(state, cookie);
    assert.equal(resp.headers.get('location'), '/?verify=1');
    assert.doesNotMatch(resp.headers.get('set-cookie') ?? '', /pie_session/);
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
  await giveBroker('user@example.com');
  for (const route of ['automation/run-cycle', 'orders/paper', 'basket/execute', 'reservations/r1/fill', 'positions/p1/scale', 'positions/p1/ltp']) {
    assert.equal((await call(`/api/desk/${route}`, token, 'POST')).status, 409, route);
  }
  assert.equal((await call('/api/desk/brokers/toggle', token, 'POST')).status, 501);
  assert.equal((await call('/api/desk/kill-switch', token, 'POST')).status, 200, 'the kill switch always works');
});

const person = { name: 'Asha Rao', email: 'asha@example.com', mobile: '+91 98765 43210', password: 'correct horse 42', acceptTerms: true };
const register = (patch: Record<string, unknown> = {}) => call('/api/account/register', undefined, 'POST', { ...person, ...patch });
const kcUser = (email: string) => [...idp.users.values()].find((u) => u.email === email);
const lastMail = (email: string) => inbox.filter((m) => m.to === email).at(-1)!;
const codeFor = (email: string) => /Subject: (\d{6}) is your/.exec(lastMail(email).text)![1];
const wrongCode = (email: string) => (codeFor(email) === '000000' ? '111111' : '000000');
const verify = (browser: string, code: string) => call('/api/account/verify', browser, 'POST', { code });
const resend = (browser: string) => call('/api/account/resend', browser, 'POST');
/** As if this many minutes had passed since the last code was sent. */
const wait = (email: string, minutes: number) =>
  db.query("UPDATE email_code SET sent_at = sent_at - $2 * interval '1 minute', expires_at = expires_at - $2 * interval '1 minute' WHERE email = $1", [email, minutes]);
const json = async (resp: Response) => (await resp.json()) as Record<string, unknown>;

test('REGISTER-1: a new user gets a 5-minute code, and only that code opens the account', async () => {
  resetIdp();
  const resp = await register();
  assert.equal(resp.status, 202);
  assert.deepEqual(await json(resp), { email: 'asha@example.com', codeExpiresIn: 300, resendIn: 60 });
  const user = kcUser('asha@example.com')!;
  assert.deepEqual([user.firstName, user.lastName, user.emailVerified], ['Asha', 'Rao', false]);
  assert.deepEqual(user.credentials, [{ type: 'password', value: 'correct horse 42', temporary: false }]);
  assert.ok(!('realmRoles' in user) && !('clientRoles' in user));
  const browser = cookieOf(resp);
  assert.match(resp.headers.get('set-cookie')!, /HttpOnly/);

  const stored = JSON.stringify((await db.query('SELECT * FROM email_code')).rows) + JSON.stringify((await db.query('SELECT * FROM account')).rows);
  assert.ok(!stored.includes(codeFor('asha@example.com')) && !stored.includes('correct horse'), 'neither the code nor the password is stored');

  for (const bad of ['', '12345', 'abcdef']) assert.equal((await verify(browser, bad)).status, 400);
  assert.equal((await verify('', codeFor('asha@example.com'))).status, 410, 'another browser cannot use it');
  assert.equal((await verify(browser, codeFor('asha@example.com'))).status, 200);
  assert.equal(kcUser('asha@example.com')!.emailVerified, true);
  assert.equal((await db.query("SELECT status FROM account WHERE email = 'asha@example.com'")).rows[0].status, 'active');
  assert.equal((await verify(browser, codeFor('asha@example.com'))).status, 410, 'a code works once');
});

test('REGISTER-2: an expired code is refused; a new one can be sent and the old one stays dead', async () => {
  resetIdp();
  const email = 'late@example.com';
  const browser = cookieOf(await register({ email }));
  const first = codeFor(email);
  assert.equal((await resend(browser)).status, 429, 'not within a minute');
  await wait(email, 5);
  const expired = await verify(browser, first);
  assert.deepEqual([expired.status, (await json(expired)).needsNewCode], [410, true]);
  assert.equal((await json(await call('/api/account/verification', browser))).codeExpiresIn, 0);
  assert.equal((await resend(browser)).status, 200);
  if (first !== codeFor(email)) assert.equal((await verify(browser, first)).status, 400);
  assert.equal((await verify(browser, codeFor(email))).status, 200);
});

test('REGISTER-3: three wrong codes cancel the code, with a warning each time', async () => {
  resetIdp();
  const email = 'guess@example.com';
  const browser = cookieOf(await register({ email }));
  assert.match(String((await json(await verify(browser, wrongCode(email)))).error), /2 tries left/);
  assert.match(String((await json(await verify(browser, wrongCode(email)))).error), /1 try left/);
  assert.match(String((await json(await verify(browser, wrongCode(email)))).error), /cancelled/);
  assert.equal((await verify(browser, codeFor(email))).status, 410, 'even the right one no longer works');

  for (let i = 0; i < 4; i += 1) {
    await wait(email, 2);
    assert.equal((await resend(browser)).status, 200);
  }
  await wait(email, 2);
  assert.equal((await resend(browser)).status, 429, 'five codes an hour at most');
});

test('REGISTER-4: registering somebody else\'s address gives a stranger nothing', async () => {
  resetIdp();
  const email = 'victim@example.com';
  const stranger = cookieOf(await register({ email, password: 'stranger password' }));
  await wait(email, 2);
  const victim = cookieOf(await register({ email, password: 'victims password' }));
  assert.equal((await verify(stranger, codeFor(email))).status, 410);
  assert.equal((await verify(victim, codeFor(email))).status, 200);
  assert.deepEqual((kcUser(email)!.credentials as { value: string }[])[0].value, 'victims password');

  // The other way round: the stranger comes last, so the victim's page has ended.
  const other = 'victim2@example.com';
  const first = cookieOf(await register({ email: other }));
  await wait(other, 2);
  await register({ email: other, password: 'stranger password' });
  assert.equal((await verify(first, codeFor(other))).status, 410);
  assert.equal(kcUser(other)!.emailVerified, false);
});

test('REGISTER-5: an address that has an account looks the same, and its owner is told', async () => {
  resetIdp();
  idp.users.set('kc-old', { id: 'kc-old', email: 'old@example.com', emailVerified: true, enabled: true });
  const known = await register({ email: 'old@example.com' });
  const fresh = await register({ email: 'fresh@example.com' });
  assert.equal(known.status, fresh.status);
  assert.deepEqual({ ...(await json(known)), email: '' }, { ...(await json(fresh)), email: '' });
  assert.match(lastMail('old@example.com').text, /already have/);
  assert.match(String((await json(await verify(cookieOf(known), '123456'))).error), /2 tries left/);
  assert.ok(idp.users.has('kc-old'));
});

test('REGISTER-6: the right password without a code leads to the code page, never to the dashboard', async () => {
  resetIdp();
  const email = 'nocode@example.com';
  await register({ email });
  await wait(email, 2);
  Object.assign(idp, { emailVerified: false, signsInAs: { email, sub: kcUser(email)!.id } });
  const { state, cookie } = await startLogin();
  const back = await callback(state, cookie);
  assert.equal(back.headers.get('location'), '/?verify=1');
  assert.doesNotMatch(back.headers.get('set-cookie')!, /pie_session/);
  assert.equal((await verify(cookieOf(back), codeFor(email))).status, 200);
});

test('REGISTER-7: an account nobody verifies in 24 hours is suspended, and can be created again', async () => {
  resetIdp();
  const email = 'gone@example.com';
  const browser = cookieOf(await register({ email }));
  await db.query("UPDATE account SET registered_at = now() - interval '25 hours' WHERE email = $1", [email]);
  const { suspendUnverified } = await import('../server/identity/emailVerification');
  const { closeDatabase } = await import('../server/store/db');
  Object.assign(process.env, testEnv);
  await suspendUnverified();
  await closeDatabase();
  assert.equal(kcUser(email)!.enabled, false);
  await wait(email, 2);
  assert.equal((await resend(browser)).status, 410);
  const again = await register({ email });
  assert.equal(again.status, 202);
  assert.equal((await verify(cookieOf(again), codeFor(email))).status, 200);
  assert.equal(kcUser(email)!.enabled, true);
});

test('REGISTER-8: bad details are refused', async () => {
  resetIdp();
  for (const patch of [{ name: 'A' }, { name: '<b>x</b>' }, { email: 'nope' }, { mobile: '12345' }, { mobile: '1234567890' }, { acceptTerms: false }, { email: ['a@b.co'] }, { password: 'short' }, { password: undefined }, { password: ['x'] }, { password: 'Asha@example.com' }]) {
    assert.equal((await register(patch)).status, 400, JSON.stringify(patch));
  }
});

test('REGISTER-9: when the email cannot be sent the user is told', async () => {
  resetIdp();
  const email = 'nomail@example.com';
  await db.query('INSERT INTO account (email) VALUES ($1)', [email]);
  idp.users.set('kc-nomail', { id: 'kc-nomail', email, emailVerified: false, enabled: true });
  Object.assign(idp, { emailVerified: false, signsInAs: { email, sub: 'kc-nomail' } });
  const signIn = async () => {
    const { state, cookie } = await startLogin();
    return (await callback(state, cookie)).headers.get('location');
  };
  mailDown = true;
  assert.equal(await signIn(), '/?signin=unverified');
  mailDown = false;
  assert.equal(await signIn(), '/?verify=1', 'a failed email does not use up the minute');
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
  for (const url of ['/api/broker/status', '/api/broker/prices', '/api/broker/plays', '/api/broker/past-day?day=2026-07-24']) assert.equal((await call(url, user)).status, 403);
  assert.equal((await call('/api/broker/login', user, 'POST', { totp: '123456' })).status, 403);

  idp.permissions = ['trader.read', 'trader.ops', 'trader.admin'];
  const owner = await login();
  assert.deepEqual(await (await call('/api/broker/status', owner)).json(), { connected: true, clientId: '****', endedAt: null });
  assert.equal(((await (await call('/api/broker/plays', owner)).json()) as { symbol: string }).symbol, 'NIFTY');
  const past = (query: string) => call(`/api/broker/past-day?${query}`, owner);
  assert.deepEqual(await (await past('day=2026-07-24&strike=23950&type=PE')).json(), { day: '2026-07-24', asked: ['23950', 'PE'] });
  assert.deepEqual(await (await past('day=2026-07-24')).json(), { day: '2026-07-24', asked: [null, null] });
  const missing = await past('day=2020-01-01');
  assert.equal(missing.status, 404);
  assert.match(((await missing.json()) as { error: string }).error, /No NIFTY prices/);
  for (const bad of ['', 'day=24-07-2026', 'day=2026-07-24&strike=abc&type=CE', 'day=2026-07-24&strike=23950&type=XX', 'day=2026-07-24&strike=23950'])
    assert.equal((await past(bad)).status, 400, bad);
  const { prices } = (await (await call('/api/broker/prices', owner)).json()) as { prices: { price: number | null }[] };
  assert.deepEqual(prices.map((p) => p.price), [24650.4, null, null, null, 80123.5]);
  const calls = idp.gatewayAuth.length;
  await Promise.all(Array.from({ length: 10 }, () => call('/api/broker/prices', owner)));
  assert.equal(idp.gatewayAuth.length, calls, 'prices are shared between open tabs');
  assert.equal((await call('/api/broker/login', owner, 'POST', { totp: 'abc' })).status, 400);
  assert.equal((await call('/api/broker/login', owner, 'POST', { totp: '123456' })).status, 200);
});

test('SEALED-1: a secret in plain text is refused, and an encrypted form works once', async () => {
  resetIdp();
  const secret = { ...person, email: 'plain@example.com' };
  assert.equal((await plain('/api/account/register', undefined, 'POST', secret)).status, 400);
  const form = await sealed(secret);
  assert.doesNotMatch(JSON.stringify(form), /correct|plain@/);
  const changed = { sealed: { ...form.sealed, data: form.sealed.data.slice(0, -4) + 'AAAA' } };
  assert.equal((await plain('/api/account/register', undefined, 'POST', changed)).status, 400);
  assert.equal((await plain('/api/account/register', undefined, 'POST', form)).status, 400, 'its key is gone after one try');
  const good = await sealed({ ...secret, name: '' });
  assert.match(String((await json(await plain('/api/account/register', undefined, 'POST', good))).error), /full name/);
  assert.equal((await plain('/api/account/register', undefined, 'POST', good)).status, 400);
  assert.equal(kcUser('plain@example.com'), undefined);
});

test('BROKER-LOGIN: the PIN is stored only encrypted, shown masked, and goes to the gateway with the code', async () => {
  resetIdp();
  idp.permissions = ['trader.read', 'trader.ops', 'trader.admin'];
  const owner = await login();
  const save = (patch: Record<string, unknown> = {}) => call('/api/broker/saved-login', owner, 'POST', { clientCode: 'a123456', pin: '4821', apiKey: 'smart-KEY9', ...patch });
  assert.deepEqual(await json(await call('/api/broker/saved-login', owner)), { saved: false, clientCode: '', hasApiKey: false });
  for (const bad of [{ pin: '12' }, { clientCode: 'x y' }, { apiKey: '<b>' }, { pin: 4821 }]) assert.equal((await save(bad)).status, 400);
  assert.deepEqual(await json(await save()), { saved: true, clientCode: 'A1****56', hasApiKey: true });
  assert.doesNotMatch(JSON.stringify((await db.query('SELECT * FROM broker_login')).rows), /4821|A123456|KEY9/);

  idp.brokerLogins = [];
  assert.equal((await call('/api/broker/login', owner, 'POST', { totp: '123456' })).status, 200);
  assert.deepEqual(idp.brokerLogins, [{ clientCode: 'A123456', pin: '4821', apiKey: 'smart-KEY9', totp: '123456' }]);
  await save({ pin: '9999', apiKey: '' });
  await call('/api/broker/login', owner, 'POST', { totp: '654321' });
  assert.deepEqual([idp.brokerLogins[1].pin, idp.brokerLogins[1].apiKey], ['9999', 'smart-KEY9'], 'an empty key keeps the saved one');

  await db.query("UPDATE broker_login SET sealed = 'x' || sealed");
  assert.equal((await call('/api/broker/login', owner, 'POST', { totp: '123456' })).status, 409);
  assert.equal((await json(await plain('/api/broker/saved-login', owner, 'DELETE'))).saved, false);
});

test('ORDER-1: the usual lots go straight through; more need the emailed code', async () => {
  resetIdp();
  const user = await login();
  assert.equal((await call('/api/broker/orders', user, 'POST', {})).status, 403);
  idp.permissions = ['trader.read', 'trader.ops', 'trader.admin', 'trader.manual'];
  const owner = await login();
  const buy = async (lots: unknown, strike = '25900') => call('/api/broker/orders', owner, 'POST', { symbol: 'NIFTY', strike, type: 'CE', lots });
  idp.orders = [];
  for (const bad of [0, 101, 2.5, '6', null]) assert.equal((await buy(bad)).status, 400);
  assert.match(String((await json(await buy(3, '99900'))).error), /not a listed option/);
  assert.equal((await json(await buy(6))).status, 'placed');
  assert.deepEqual(idp.orders, [{ symbol: 'NIFTY', strike: '25900 CE', direction: 'BUY', lots: '6' }]);

  type Asked = { status: string; approval: { id: string; quote: { cost: number; risk: number } } };
  const ask = async (lots: number) => (await (await buy(lots)).json()) as Asked;
  const mailed = () => /Subject: (\d{6}) approves/.exec(inbox.filter((m) => /approves/.test(m.text)).at(-1)!.text)![1];
  const approve = (id: string, code: string) => call(`/api/broker/orders/${id}/approve`, owner, 'POST', { code });
  const first = await ask(8);
  assert.deepEqual([first.status, first.approval.quote.cost, first.approval.quote.risk], ['needs-approval', 104000, 10400]);
  assert.equal(idp.orders.length, 1, 'nothing is ordered before the code');
  const wrong = mailed() === '000000' ? '111111' : '000000';
  assert.equal((await approve(first.approval.id, wrong)).status, 400);
  risk.approvals.length = 0;
  assert.equal((await json(await approve(first.approval.id, mailed()))).status, 'placed');
  assert.deepEqual([risk.approvals[0].key, JSON.parse(risk.approvals[0].body)],
    [RISK_KEY, { approvalId: first.approval.id, underlying: 'NIFTY', symbol: '25900 CE', lots: 8, maxCostInr: 106080 }]);
  assert.equal((idp.orders as Partial<Record<string, string>>[])[1].approvalId, first.approval.id);
  assert.equal((await approve(first.approval.id, mailed())).status, 410, 'once only');

  const big = await ask(17);
  const refused = await json(await approve(big.approval.id, mailed()));
  assert.equal(refused.status, 'refused');
  assert.match(String(refused.message), /limit is left/);

  const guessed = await ask(9);
  const no = mailed() === '000000' ? '111111' : '000000';
  for (const status of [400, 400, 410, 410]) assert.equal((await approve(guessed.approval.id, no)).status, status);
  const late = await ask(9);
  await db.query("UPDATE order_approval SET expires_at = now() - interval '1 second' WHERE id = $1", [late.approval.id]);
  assert.equal((await approve(late.approval.id, mailed())).status, 410);
  const replaced = await ask(9);
  const last = await ask(9);
  assert.equal((await approve(replaced.approval.id, mailed())).status, 410);
  await call(`/api/broker/orders/${last.approval.id}/cancel`, owner, 'POST');
  risk.status = 500;
  const unheard = await ask(9);
  assert.match(String((await json(await approve(unheard.approval.id, mailed()))).message), /did not take the approval/);
  risk.status = 200;
  assert.equal(idp.orders.length, 3, 'no order without the Risk Engine');
  const kept = (await (await call('/api/broker/orders', owner)).json()) as { status: string }[];
  assert.deepEqual(kept.map((o) => o.status), ['refused', 'cancelled', 'cancelled', 'expired', 'cancelled', 'refused', 'placed']);
  assert.doesNotMatch(JSON.stringify(kept), /code_hash/);
});

test('BROKER-2: the old test routes that asked the gateway with a user token are gone', async () => {
  resetIdp();
  const token = await login();
  for (const url of ['/api/backend/probe', '/api/backend/sync', '/api/ai/platform-chat', '/api/stories', '/api/product/feedback', '/api/research-brief', '/api/experience-chat'])
    assert.equal((await call(url, token, 'POST', {})).status, 404, url);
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

/** Gives a user a connected broker account, without the trip to the broker. */
const giveBroker = async (email: string) => {
  await db.query(`INSERT INTO app.broker_connection VALUES ('given', $1, 'angel', 'A1', '{NSE}', 'x', now(), now(), 'ended') ON CONFLICT DO NOTHING`, [email]);
  allowBroker(email, true);
};
const allowBroker = (email: string, allowed: boolean) => void (allowed ? java.brokerAllowed.add(email) : java.brokerAllowed.delete(email));

test('ACCESS-1: without a broker account a user can look and stop, but not trade; with one, everything opens', async () => {
  resetIdp();
  const session = await login();
  await db.query("DELETE FROM app.broker_connection WHERE email = 'user@example.com'");
  const full = async () => (await json(await call('/api/auth/session', session))).hasFullAccess;
  assert.equal(await full(), false);
  assert.equal((await call('/api/desk/state', session)).status, 200);
  assert.equal((await call('/api/desk/kill-switch', session, 'POST')).status, 200);
  for (const url of ['orders/paper', 'basket/execute', 'automation/run-cycle', 'capital/config', 'capital/allocation', 'positions/p1/scale', 'orders/paper/', 'Orders/Paper']) {
    const answer = await call(`/api/desk/${url}`, session, 'POST', { patch: {} });
    assert.deepEqual([answer.status, (await json(answer)).code], [403, 'NO_BROKER'], url);
  }
  await giveBroker('user@example.com');
  assert.equal(await full(), true);
  assert.equal((await call('/api/desk/capital/config', session, 'POST', { patch: {} })).status, 200);
  assert.equal((await call('/api/broker/status', session)).status, 403, 'the tools of the owner stay closed');
});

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
  for (const bad of [{ instruments: [] }, { instruments: 'NIFTY 50' }, { maxTradesPerDay: 0 }, { maxTradesPerDay: 2.5 }, { maxTradesPerDay: '2' }, { riskPreference: 'YOLO' }, { tradingStyle: 'YOLO' }]) {
    assert.equal((await call('/api/profile', token, 'POST', { ...profile, ...bad })).status, 400, JSON.stringify(bad));
  }
  const info = (await (await call('/api/auth/session', token)).json()) as Record<string, unknown>;
  assert.equal(info.hasProfile, true);
  // The pop-up sends three choices only; the others stay as they were.
  const short = await (await call('/api/profile', token, 'POST', { approvedCapitalInr: 200000, tradingStyle: 'SCALP', maxTradesPerDay: 1 })).json() as { profile: Record<string, unknown> };
  assert.deepEqual([short.profile.tradingStyle, short.profile.maxTradesPerDay, short.profile.aiStyle], ['SCALP', 1, 'brief']);
  assert.equal(risk.approvals.at(-1)!.body, '{"approvedInr":200000,"style":"SCALP","maxTradesPerDay":1}');
  await save({ tradingStyle: 'FULL' });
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

  for (const [amount, loss] of [[30000, 3000], [99999, 9999], [100000, 5000], [200000, 10000], [30000, 3000]] as const) {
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
  assert.deepEqual({ ...risk.approvals.at(-1), path: '' }, { path: '', key: RISK_KEY, body: '{"approvedInr":200000,"style":"FULL","maxTradesPerDay":2}' });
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
  allowBroker('user@example.com', true);
  await db.query("DELETE FROM app.broker_connection WHERE id = 'given'");
  const session = await login();
  const { start, back, result } = await connectAngel(session);
  assert.match(start.headers.get('location') ?? '', /angel-login\?api_key=angel-key&state=/);
  assert.equal(result, '/?broker=connected');
  assert.equal(back.headers.get('referrer-policy'), 'no-referrer');
  const text = await (await call('/api/brokers', session)).text();
  assert.match(text, /A1\*\*\*\*00/);
  assert.doesNotMatch(text, /A100200/, 'the client code stays on the server');
  assert.doesNotMatch(text, /angel-token|sealed/i);
  const { rows: stored } = await db.query('SELECT * FROM broker_connection');
  assert.equal(stored.length, 1);
  assert.doesNotMatch(JSON.stringify(stored), /angel-token/);

  const { prices } = (await (await call('/api/market/prices', session)).json()) as { prices: { price: number | null; source: string }[] };
  assert.deepEqual(prices.map((p) => p.price), [24650.4, null, null, null, null], 'a missing price is never invented');
  assert.equal(prices[0].source, 'angel:A1****00');
});

test('CONNECT-2: a broker reply without a matching start is refused', async () => {
  resetIdp();
  allowBroker('user@example.com', true);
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
  allowBroker('user@example.com', true);
  const session = await login();
  await connectAngel(session);
  const status = async () => {
    await call('/api/market/prices', session);
    return (await overview(session)).connections.find((c) => c.accountId === 'A1****00')?.status;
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
  allowBroker('user@example.com', true);
  const session = await login();
  await connectAngel(session);
  idp.angel.account = 'B200300';
  await connectAngel(session);
  const second = (await overview(session)).connections.find((c) => c.accountId === 'B2****00')!;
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

const OWNER_LOGIN = { permissions: ['trader.read', 'trader.ops', 'trader.admin'], signsInAs: { email: 'boss@example.com', sub: 'kc-boss' } };

test('PEOPLE-1: the owner\'s requests reach Java; nobody else\'s do', async () => {
  resetIdp();
  const trader = await login();
  java.seen = [];
  assert.equal((await call('/api/people')).status, 401);
  assert.equal((await call('/api/people', trader)).status, 403);
  for (const route of ['invite', 'change', 'remove', 'settings'])
    assert.equal((await call(`/api/people/${route}`, trader, 'POST', { email: 'x@example.net', role: 'QA', openRegistration: true })).status, 403, route);
  assert.deepEqual(java.seen, []);

  Object.assign(idp, OWNER_LOGIN);
  const owner = await login();
  const invited = await json(await call('/api/people/invite', owner, 'POST', { email: ' Dev@Example.net ', role: 'DEVELOPER', addedBy: 'somebody@else' }));
  assert.equal(invited.emailed, true);
  assert.equal(inbox.at(-1)!.to, 'dev@example.net');
  await call('/api/people/change', owner, 'POST', { email: 'dev@example.net', brokerAllowed: true });
  await call('/api/people/settings', owner, 'POST', { openRegistration: false });
  await call('/api/people/remove', owner, 'POST', { email: '../settings' });
  assert.deepEqual(java.seen, [
    'POST /api/admin/people {"email":" Dev@Example.net ","role":"DEVELOPER"}',
    'GET /api/admin/people ',
    'PATCH /api/admin/people/dev%40example.net {"brokerAllowed":true}',
    'PATCH /api/admin/settings {"openRegistration":false}',
    'DELETE /api/admin/people/..%2Fsettings ',
  ]);
  const refused = await call('/api/people/invite', owner, 'POST', { email: 'a@example.net', role: 'OWNER' });
  assert.deepEqual([refused.status, (await json(refused)).error], [400, 'Choose a role from the list.'], 'what Java says is what the owner reads');
  mailDown = true;
  const unsent = await json(await call('/api/people/invite', owner, 'POST', { email: 'dev@example.net', role: 'QA' }));
  mailDown = false;
  assert.equal(unsent.emailed, false);
});

test('PEOPLE-2: Java decides who may register, and without its answer nobody can', async () => {
  resetIdp();
  java.openRegistration = false;
  assert.equal((await register({ email: 'stranger@example.net' })).status, 403);
  java.openRegistration = true;
  java.removed.add('stranger@example.net');
  assert.equal((await register({ email: 'stranger@example.net' })).status, 403);
  java.down = true;
  assert.equal((await register({ email: 'other@example.net' })).status, 503);
  java.down = false;
  assert.equal(kcUser('stranger@example.net'), undefined);
  assert.equal(kcUser('other@example.net'), undefined);
});

test('PEOPLE-3: while testing only allowed people connect a broker; one switch opens it to everyone', async () => {
  resetIdp();
  allowBroker('user@example.com', false);
  const trader = await login();
  const may = async () => (await json(await call('/api/auth/session', trader))).mayConnectBroker;
  const connect = async () => (await call('/api/brokers/angel/connect', trader)).headers.get('location');
  assert.equal(await may(), false);
  assert.equal(await connect(), '/?broker=not-allowed');
  assert.equal((await call('/api/market/prices', trader)).status, 403);
  assert.equal((await connectAngel(trader)).result, '/?broker=not-allowed');
  allowBroker('user@example.com', true);
  assert.match((await connect()) ?? '', /angel-login/);
  java.down = true;
  assert.equal(await may(), false, 'no answer is a no');
  assert.equal((await call('/api/desk/state', trader)).status, 200, 'but looking still works');
  java.down = false;
  allowBroker('user@example.com', false);
  java.brokerForEveryone = true;
  assert.equal(await may(), true);
  java.brokerForEveryone = false;
});

test('PEOPLE-4: removing somebody who is signed in makes their next request check with Keycloak', async () => {
  resetIdp();
  const trader = await login();
  const calls = idp.refreshCalls;
  Object.assign(idp, OWNER_LOGIN);
  const owner = await login();
  assert.equal((await call('/api/people/remove', owner, 'POST', { email: 'user@example.com' })).status, 200);
  idp.refreshStatus = 400; // what Keycloak answers for a disabled user
  assert.equal((await call('/api/auth/session', trader)).status, 401);
  assert.equal(idp.refreshCalls, calls + 1);
});

test('DESK-2: the desk and "close all" are for the owner, and a position that stays open is never called closed', async () => {
  resetIdp();
  const trader = await login();
  assert.equal((await call('/api/broker/desk', trader)).status, 403);
  assert.equal((await call('/api/broker/close-all', trader, 'POST')).status, 403);
  Object.assign(idp, OWNER_LOGIN);
  const owner = await login();
  assert.equal((await json(await call('/api/broker/desk', owner))).moneyState, 'NOT_APPROVED');
  assert.equal((await call('/api/broker/close-all', owner, 'POST')).status, 200);
  java.stuck = true;
  const stuck = await call('/api/broker/close-all', owner, 'POST');
  java.stuck = false;
  assert.equal(stuck.status, 502);
  assert.match(String((await json(stuck)).error), /Not closed: NIFTY/);
});

test('HEALTH-1: Developers and QA see the state of the system, and nothing of the owner; the owner sees what became of each plan', async () => {
  resetIdp();
  const user = await login();
  assert.equal((await call('/api/system/health', user)).status, 403);
  assert.equal((await call('/api/system/health')).status, 401);
  java.team.add('user@example.com');
  assert.equal((await json(await call('/api/auth/session', user))).seesHealth, true);
  const seen = await json(await call('/api/system/health', user));
  assert.deepEqual(Object.keys(seen).sort(), ['email', 'gateway', 'websiteSince']);
  for (const url of ['/api/broker/desk', '/api/broker/paper-test', '/api/broker/events', '/api/people']) assert.equal((await call(url, user)).status, 403, url);
  assert.equal((await call('/api/broker/paper-test/start', user, 'POST')).status, 403);
  java.team.clear();
  Object.assign(idp, OWNER_LOGIN);
  const owner = await login();
  const { cards } = (await json(await call('/api/broker/plays', owner))) as unknown as { cards: { id: string; answer?: { state: string } }[] };
  assert.deepEqual(cards.map((c) => c.answer?.state), ['REFUSED', undefined]);
  assert.equal((await json(await call('/api/broker/paper-test', owner))).verdict, 'RUNNING');
});

test('CHAIN-1: the option chain comes from Java, for the owner only, and only a plain index and date are passed on', async () => {
  resetIdp();
  const trader = await login();
  assert.equal((await call('/api/broker/option-chain?symbol=NIFTY', trader)).status, 403);
  assert.equal((await call('/api/broker/funds', trader)).status, 403);
  assert.equal((await call('/api/broker/missed', trader)).status, 403);
  Object.assign(idp, OWNER_LOGIN);
  const owner = await login();
  assert.equal((await json(await call('/api/broker/option-chain?symbol=SENSEX&expiry=2026-12-24', owner))).asked, '/api/options/chain?symbol=SENSEX&expiry=2026-12-24');
  assert.equal((await json(await call('/api/broker/option-chain?symbol=NIFTY', owner))).asked, '/api/options/chain?symbol=NIFTY');
  assert.equal((await json(await call('/api/broker/funds', owner))).net, 5);
  for (const bad of ['symbol=nifty%26x', 'symbol=NIFTY&expiry=soon', '']) assert.equal((await call(`/api/broker/option-chain?${bad}`, owner)).status, 400);
});

test('DELAY-1: anyone with a plan sees the delayed day without a broker, and cannot ask for another one', async () => {
  resetIdp();
  assert.equal((await call('/api/market/delayed')).status, 401);
  const trader = await login();
  assert.equal((await call('/api/market/prices', trader)).status, 403);
  // The stand-in answers only to the bare address, so a day from the browser is never passed on.
  assert.equal((await json(await call('/api/market/delayed?day=2026-12-18', trader))).day, '2026-11-18');
});

// ---------- Broker history and results ----------

const historyCalls = (what: string) => javaHistory.calls.filter((c) => c.what === what);

test('HISTORY-1: today\u2019s trades are read for the signed-in person only, and the broker token stays here', async () => {
  resetIdp();
  javaHistory.calls.length = 0;
  allowBroker('user@example.com', true);
  await db.query('DELETE FROM app.broker_connection');
  const session = await login();
  assert.equal((await call('/api/history/read', '', 'POST')).status, 401);
  assert.equal((await call('/api/history/read', session, 'POST')).status, 409, 'nothing is connected yet');
  await connectAngel(session);
  const done = await call('/api/history/read', session, 'POST', { email: 'boss@example.com' });
  assert.equal(done.status, 200);
  const [sent] = historyCalls('POST /api/history/intake/today');
  assert.equal(sent.body.email, 'user@example.com', 'the email comes from the login, never from the request');
  assert.equal(sent.body.clientCode, 'A100200');
  assert.deepEqual([sent.body.trades.length, sent.body.orders, sent.body.positions], [1, [], []]);
  assert.doesNotMatch(JSON.stringify(sent.body), /angel-token/);
  idp.angel.ended = true;
  const ended = await call('/api/history/read', session, 'POST');
  assert.equal(ended.status, 409);
  assert.match(((await ended.json()) as { error: string }).error, /Connect again/);
  const angelCalls = idp.angel.calls;
  assert.equal((await call('/api/history/read', session, 'POST')).status, 409);
  assert.equal(idp.angel.calls, angelCalls, 'an ended connection is not asked again');
  assert.equal(historyCalls('POST /api/history/intake/today').length, 1);
  await call('/api/brokers/disconnect', session, 'POST', { id: ((await db.query('SELECT id FROM app.broker_connection')).rows[0] as { id: string }).id });
  assert.equal((await call('/api/history/read', session, 'POST')).status, 409, 'a removed connection cannot be read');
  allowBroker('user@example.com', false);
  assert.equal((await call('/api/history/read', session, 'POST')).status, 403);
});

test('HISTORY-2: a long statement goes on in parts under one number, and other files are refused in words', async () => {
  resetIdp();
  javaHistory.calls.length = 0;
  allowBroker('user@example.com', true);
  const session = await login();
  const add = (body: string | Uint8Array<ArrayBuffer>, type = 'application/octet-stream') => fetch(`${BASE}/api/history/statement`, { method: 'POST', body, headers: { cookie: session, 'Content-Type': type } });
  const done = (await (await add('a statement')).json()) as { added: number; withoutId: number };
  assert.deepEqual([done.added, done.withoutId], [2_500, 2]);
  const parts = historyCalls('POST /api/history/intake/statement').map((c) => c.body);
  assert.deepEqual(parts.map((p) => [p.email, p.page.rows.length, p.page.last, p.page.skipped]), [['user@example.com', 1_000, false, 0], ['user@example.com', 1_000, false, 0], ['user@example.com', 500, true, 2]]);
  assert.equal(new Set(parts.map((p) => p.page.importId)).size, 1);
  const bad = await add('something else');
  assert.equal(bad.status, 400);
  assert.match(((await bad.json()) as { error: string }).error, /not a readable Excel/);
  assert.equal((await add(new Uint8Array(5 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await fetch(`${BASE}/api/history/statement`, { method: 'POST', body: 'a statement', headers: { cookie: session, origin: 'https://evil.example' } })).status, 403);
  allowBroker('user@example.com', false);
});

test('HISTORY-3: results are asked with the person\u2019s own login, and only known questions are passed on', async () => {
  resetIdp();
  javaHistory.calls.length = 0;
  const session = await login();
  assert.equal((await call('/api/history/mine?by=EXTERNAL&page=2&email=boss@example.com', session)).status, 200);
  assert.equal(javaHistory.calls[0].what, 'GET /api/history/mine?by=EXTERNAL&page=2');
  assert.match(javaHistory.calls[0].who, /^Bearer /);
  assert.equal((await call('/api/history/mine/foreign', session, 'DELETE')).status, 404);
  await call('/api/history/consent', session, 'POST', { given: 'yes' });
  assert.equal(historyCalls('POST /api/history/mine/consent')[0].body.given, false, 'only a clear yes is a yes');
  for (const [path, method] of [['preview', 'GET'], ['study', 'GET'], ['open', 'POST']]) assert.equal((await call(`/api/history/${path}`, session, method)).status, 403, path);
  assert.equal((await call('/api/history/mine', '')).status, 401);
});

test('HISTORY-4: the public results need no login, stay closed until the owner opens them, and close at once', async () => {
  resetIdp();
  javaHistory.open = false;
  const look = async () => (await (await fetch(`${BASE}/api/public/performance`)).json()) as object;
  assert.deepEqual(await look(), { open: false });
  Object.assign(idp, OWNER_LOGIN);
  const owner = await login();
  assert.equal((await call('/api/history/open', owner, 'POST', { open: true })).status, 200);
  assert.deepEqual(await look(), { open: true, sections: [] });
  const before = historyCalls('GET /api/history/public').length;
  await look();
  assert.equal(historyCalls('GET /api/history/public').length, before, 'many visitors do not become many questions');
  await call('/api/history/open', owner, 'POST', { open: 'true' });
  assert.deepEqual(await look(), { open: false }, 'only a clear yes opens it');
  assert.equal((await fetch(`${BASE}/performance`)).status, 200);
});
