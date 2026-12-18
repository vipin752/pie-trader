import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { answer, byRules, forReader, unknownFigures } from '../server/ai/companion';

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
  for (const q of ['Why is there no trade?', 'my limits', 'results after charges', 'how will Monday open', 'positions', 'explain the liquidity', 'which plan and why not 1:10', 'has this worked before', 'what evidence is missing']) {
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

test('the plan, the evidence and the past are explained from the facts', () => {
  const card = { score: 33, card: { traded: true, selector: { plan: 3, why: 'The standard plan; no bigger plan is proven better.', plans: { 3: { fits: true, against: [] }, 6: { fits: false, against: ['No room for 1:6.', 'Not proven better.'] } } } },
    detail: { coverage: 67, items: [{ name: 'daily_trend', state: 'CONFLICTING' }, { name: 'volume_spread', state: 'MISSING' }] } };
  const f = { ...facts, plays: { ...facts.plays, cards: [card] }, history: { state: 'READY', sum: { taken: 14, rejected: 108, wins: 1, losses: 9, even: 4, average_r: -0.53, range_r: 0.3 } } };
  assert.match(byRules('Why not 1:10?', f), /1:3\. The standard plan.*1:6: Not proven better.*Risk Engine decides/s);
  assert.match(byRules('What evidence is missing?', f), /33 of 100.*67%.*daily trend.*volume spread.*not a permission/s);
  assert.match(byRules('Has it worked before?', f), /14 trades.*lost money, by more than chance/s);
  assert.match(byRules('Has it worked before?', { ...f, history: { state: 'READY', sum: { ...f.history.sum, average_r: 0.1 } } }), /neither a profit nor a loss/);
});

test('the profile changes the words, never the facts', async () => {
  const text = byRules('explain the liquidity', { charts: { day: '2026-12-18', structure: { 15: 'higher highs' }, levels: [], events: [], targets: { CE: [], PE: [] } } });
  assert.equal(forReader(text, { experience: 'advanced', aiStyle: 'brief' }), text);
  assert.ok(forReader(text, { experience: 'beginner', aiStyle: 'brief' }).startsWith(text));
  assert.match(forReader(text, { experience: 'beginner', aiStyle: 'brief' }), /A sweep: price goes/);
  await withModel('Nothing more.', async () => {
    assert.equal((await answer('my limits', facts, { experience: 'beginner', aiStyle: 'coach' })).from, 'MODEL');
  });
});
