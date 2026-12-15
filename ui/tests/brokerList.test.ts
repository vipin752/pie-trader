import assert from 'node:assert/strict';
import test from 'node:test';
import { listProviders } from '../server/broker/connections';

test('every broker shows its API fee, and only Angel One can be connected', () => {
  const providers = listProviders();
  assert.equal(new Set(providers.map((p) => p.id)).size, 14);
  for (const provider of providers) {
    assert.ok(provider.apiFee, provider.name);
    if (provider.id !== 'angel') assert.equal(provider.status, 'planned', provider.name);
  }
});
