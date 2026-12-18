import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { answer, byRules, unknownFigures } from '../server/ai/companion';

const facts = {
  desk: { market: { state: 'CLOSED' }, positions: [], money: { approved: 200000, lossLimit: 10000, canStillLose: 6100, trades: 1, maxTrades: 3, lots: 6 } },
  plays: { view: { day: '2026-12-18', side: 'CE', confidence: { charts: 4, of: 5, larger: 2, larger_against: 1, opening: null } }, cards: [] },
  outlook: { day: '2026-12-18', close: 25728.55, change_pct: 0.27, kind: 'UP', measured: { days: 707, period: 'June 2021 to December 2026', opens_higher: 66, rises_after_open: 47 } },
  journal: null, charts: null,
};

async function withModel(reply: string, work: () => Promise<void>): Promise<void> {
  let sent = '';
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      sent = body || sent;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(req.url === '/api/tags' ? { models: [{ name: 'small:1b' }] } : { message: { content: reply } }));
    });
  });
  await new Promise<void>((done) => server.listen(0, done));
  process.env.PIE_AI_URL = `http://localhost:${(server.address() as { port: number }).port}`;
  try {
    await work();
    assert.match(sent, /never tell the owner to buy or sell/);
  } finally {
    delete process.env.PIE_AI_URL;
    server.close();
  }
}

test('without a model the answer comes from the facts and says so', async () => {
  process.env.PIE_AI_URL = 'http://localhost:1';
  const a = await answer('How much can I still lose today?', facts);
  delete process.env.PIE_AI_URL;
  assert.equal(a.from, 'RULES');
  assert.match(a.text, /₹6,100/);
  assert.match(a.note ?? '', /No AI model/);
  assert.deepEqual(a.facts, ['desk', 'plays', 'outlook']);
});

test('every topic answers, also with nothing to go on', () => {
  for (const q of ['Why is there no trade?', 'my limits', 'results after charges', 'how will Monday open', 'positions', 'explain the liquidity']) {
    assert.ok(byRules(q, facts).length > 10, q);
    assert.doesNotMatch(byRules(q, {}), /undefined|NaN|null/, q);
  }
  assert.match(byRules('how will Monday open', facts), /66%.*no reason for a trade/s);
});

test('a model may speak, but not with figures of its own', async () => {
  await withModel('NIFTY closed at 25,728.55, and 66% of such days opened higher.', async () => {
    const a = await answer('How will it open?', facts);
    assert.deepEqual([a.from, a.model], ['MODEL', 'small:1b']);
  });
  await withModel('Buy now, the target is 26,400.', async () => {
    const a = await answer('What should I do?', facts);
    assert.equal(a.from, 'RULES');
    assert.match(a.note ?? '', /26400/);
    assert.doesNotMatch(a.text, /Buy now/);
  });
  assert.deepEqual(unknownFigures('2 of 3 checks, 0.27% and 25729', facts, ''), []);
});
