/**
 * Boots the real server.ts and drives login over HTTP, against a stand-in
 * identity provider. Covers who may enter the workspace and who may not.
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
};
function resetIdp() {
  Object.assign(idp, { permissions: ['trader.read'], emailVerified: true, expiresIn: 300, refreshStatus: 200, refreshCalls: 0, logoutCalls: 0 });
}

const jwt = () => {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ permissions: idp.permissions, n: Math.random() })}.sig`;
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
  const realm = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/realms/x/protocol/openid-connect`;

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
const call = (url: string, token?: string, method = 'GET') =>
  fetch(`${BASE}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { 'x-pie-session': token } : {}) },
    body: method === 'POST' ? '{}' : undefined,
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

test('LOGIN-3: a registered user without the role waits for approval', async () => {
  resetIdp();
  idp.permissions = [];
  const { state, cookie } = await startLogin();
  const resp = await callback(state, cookie);
  const html = await resp.text();
  assert.equal(resp.status, 403);
  assert.match(html, /not approved yet/);
  assert.doesNotMatch(html, /"token"/);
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
  assert.equal((await call('/api/desk/state', demoted)).status, 401);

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
