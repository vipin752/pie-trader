import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { isSignInPath, signInPages } from '../server/auth/signInPages';

test('only the sign-in pages of Keycloak can be reached', () => {
  for (const path of ['/realms/pie-trader/protocol/openid-connect/auth?x=1', '/resources/abc/login/pie-trader/css/a.css'])
    assert.equal(isSignInPath(path), true, path);
  for (const path of [
    '/admin/', '/admin/master/console/', '/realms/master/protocol/openid-connect/token', '/realms/pie-trader-2/x',
    '/resources/../admin/', '/resources/%2e%2e/admin/', '/resources/..%2fadmin/', '/resources/..;/admin/', '/resources//admin',
    '/realms/pie-trader/../master/x', '/realms/pie-trader/%252e%252e/master', '/Realms/pie-trader/x', '/metrics',
  ]) assert.equal(isSignInPath(path), false, path);
});

test('requests reach Keycloak with our public address and the real visitor', async () => {
  const seen: http.IncomingMessage[] = [];
  const keycloak = http.createServer((req, res) => {
    seen.push(req);
    let body = '';
    req.on('data', (part) => (body += part)).on('end', () => res.writeHead(302, { location: '/next', 'set-cookie': ['a=1', 'b=2'] }).end(body));
  });
  await new Promise<void>((done) => keycloak.listen(0, '127.0.0.1', done));
  const app = express();
  app.set('trust proxy', 1);
  app.use(signInPages(`http://127.0.0.1:${(keycloak.address() as AddressInfo).port}`, 'https://pc.example.ts.net'));
  app.use((_req, res) => void res.send('website'));
  const site = app.listen(0, '127.0.0.1');
  await new Promise((done) => site.once('listening', done));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  try {
    const answer = await fetch(`${base}/realms/pie-trader/login?x=1`, {
      method: 'POST', body: 'name=a', redirect: 'manual', headers: { 'x-forwarded-for': '1.1.1.1, 203.0.113.9', 'x-forwarded-host': 'evil.example' },
    });
    assert.equal(answer.status, 302);
    assert.equal(await answer.text(), 'name=a');
    assert.deepEqual(answer.headers.getSetCookie(), ['a=1', 'b=2']);
    assert.equal(seen[0].url, '/realms/pie-trader/login?x=1');
    assert.equal(seen[0].headers['x-forwarded-for'], '203.0.113.9');
    assert.equal(seen[0].headers['x-forwarded-host'], 'pc.example.ts.net');
    assert.equal(seen[0].headers['x-forwarded-proto'], 'https');
    assert.equal((await fetch(`${base}/admin/`)).status, 404);
    assert.equal((await fetch(`${base}/realms/master/x`)).status, 404);
    assert.equal(await (await fetch(`${base}/`)).text(), 'website');
    assert.equal(seen.length, 1);
  } finally {
    site.close();
    keycloak.close();
  }
});
