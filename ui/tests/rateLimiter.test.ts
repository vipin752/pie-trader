import assert from 'node:assert/strict';
import test from 'node:test';

import { RateLimiter } from '../server/auth/rateLimiter';

test('LIMIT-1: blocks after the limit and recovers after the window', () => {
  const limiter = new RateLimiter(2, 1_000);
  assert.deepEqual([0, 1, 2, 999].map((t) => limiter.allow('ip', t)), [true, true, false, false]);
  assert.equal(limiter.allow('other', 5), true);
  assert.equal(limiter.allow('ip', 1_001), true);
});

test('LIMIT-2: memory stays bounded under many addresses', () => {
  const limiter = new RateLimiter(2, 60_000, 100);
  for (let i = 0; i < 10_000; i += 1) limiter.allow(`ip-${i}`, i);
  assert.equal(limiter.size, 100);
});
