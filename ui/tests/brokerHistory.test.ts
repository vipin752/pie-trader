import assert from 'node:assert/strict';
import test from 'node:test';
import { dayIsOver } from '../server/history/brokerHistory';

test('a market day is over at 15:46 in India, whatever the clock of the server says', () => {
  assert.equal(dayIsOver(new Date('2026-12-18T10:15:00Z')), false, 'Friday 15:45');
  assert.equal(dayIsOver(new Date('2026-12-18T10:16:00Z')), true, 'Friday 15:46');
  assert.equal(dayIsOver(new Date('2026-12-18T18:29:00Z')), true, 'Friday 23:59');
  assert.equal(dayIsOver(new Date('2026-12-18T18:31:00Z')), false, 'Saturday 00:01 in India');
  assert.equal(dayIsOver(new Date('2026-12-20T20:00:00Z')), false, 'Monday 01:30 in India');
});
