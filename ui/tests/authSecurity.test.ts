import assert from 'node:assert/strict';
import test from 'node:test';

import { beginLogin, readCookie, sessionCookie, signSessionToken, verifySessionToken } from '../server/auth/authService';
import { open, seal } from '../server/broker/vault';

const user = {
  email: 'a@x.in', displayName: 'A', role: 'Trader', riskProfile: 'Conservative' as const,
  mfaVerified: false, sessionMode: 'PAPER_DESK' as const, authProvider: 'oidc' as const,
};

test('AUTH-1: changed, cut or expired sessions are rejected', () => {
  const { token } = signSessionToken(user);
  assert.equal(verifySessionToken(token)?.email, 'a@x.in');
  const [payload, signature] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ ...user, email: 'b@x.in', sid: '1', expiresAt: Date.now() + 1e6 })).toString('base64url');
  for (const bad of [undefined, '', payload, `${payload}.`, `${forged}.${signature}`, `${token}.x`, signSessionToken(user, -1).token]) {
    assert.equal(verifySessionToken(bad), null);
  }
});

test('AUTH-2: over https the session cookie is Secure and locked to this host', () => {
  assert.match(sessionCookie('t', true), /^__Host-pie_session=t; HttpOnly; SameSite=Lax; Path=\/; Max-Age=\d+; Secure$/);
  assert.equal(readCookie('a=1; pie_session=x.y=; b=2', 'pie_session'), 'x.y=');
  assert.equal(readCookie('not_pie_session=x', 'pie_session'), undefined);
});

test('AUTH-3: login uses PKCE, and cannot start without Keycloak settings', () => {
  const names = ['CLIENT_ID', 'CLIENT_SECRET', 'AUTH_URL', 'TOKEN_URL', 'USERINFO_URL'].map((n) => `CUSTOM_OIDC_${n}`);
  for (const name of names) delete process.env[name];
  assert.equal(beginLogin('https://x.in'), null);
  for (const name of names) process.env[name] = 'https://kc.in/x';
  const url = new URL(beginLogin('https://x.in')!.url);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok((url.searchParams.get('state') ?? '').length >= 32);
  assert.equal(url.searchParams.get('redirect_uri'), 'https://x.in/api/auth/oauth/oidc/callback');
});

test('VAULT-1: a broker token opens only for its owner, unaltered, with the same key', () => {
  process.env.PIE_VAULT_KEY = 'ab'.repeat(32);
  const sealed = seal('secret-token', 'asha');
  assert.ok(!sealed.includes('secret-token'));
  assert.notEqual(sealed, seal('secret-token', 'asha'));
  assert.equal(open(sealed, 'asha'), 'secret-token');
  assert.equal(open(sealed, 'ravi'), null);
  assert.equal(open(sealed.slice(0, -2) + (sealed.endsWith('AA') ? 'BB' : 'AA'), 'asha'), null);
  assert.equal(open('junk', 'asha'), null);
  process.env.PIE_VAULT_KEY = 'cd'.repeat(32);
  assert.equal(open(sealed, 'asha'), null);
  process.env.PIE_VAULT_KEY = 'short';
  assert.throws(() => seal('x', 'asha'));
});
