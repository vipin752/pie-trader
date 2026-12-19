import assert from 'node:assert/strict';
import test from 'node:test';
import { alertPost, type Post } from '../server/audit/record';

const TEN = Date.parse('2026-12-21T10:00:00+05:30'), MIN = 60_000;

function rig() {
  const mails: { to: string; subject: string; lines: string[] }[] = [], sent: number[][] = [];
  const state = { events: [] as { id: number; at: string; message: string }[], down: false, sentFails: false, mailFails: false };
  const post: Post = {
    alerts: async () => { if (state.down) throw new Error('not reachable'); return { owner: 'owner@example.com', events: state.events }; },
    sent: async (ids) => { if (state.sentFails) throw new Error('no'); sent.push(ids); state.events = state.events.filter((e) => !ids.includes(e.id)); },
    mail: async (to, subject, lines) => { if (state.mailFails) throw new Error('smtp'); mails.push({ to, subject, lines }); },
    ready: () => true,
  };
  const add = (id: number) => state.events.push({ id, at: '2026-12-21T04:30:00Z', message: `alert ${id}` });
  return { mails, sent, state, add, look: alertPost(post) };
}

test('an alert is emailed once, and later ones wait five minutes and come together', async () => {
  const r = rig();
  await r.look(TEN);
  assert.equal(r.mails.length, 0);
  r.add(1);
  await r.look(TEN + MIN);
  assert.equal(r.mails[0].to, 'owner@example.com');
  assert.match(r.mails[0].lines[0], /10:00.*alert 1/);
  r.add(2); r.add(3);
  await r.look(TEN + 2 * MIN);
  assert.equal(r.mails.length, 1);
  await r.look(TEN + 6 * MIN);
  assert.equal(r.mails.length, 2);
  assert.match(r.mails[1].subject, /2 alerts/);
  assert.deepEqual(r.sent, [[1], [2, 3]]);
});

test('no second email when Java could not be told, and a new try when the email failed', async () => {
  const r = rig();
  r.add(1);
  r.state.mailFails = true;
  await assert.rejects(r.look(TEN));
  r.state.mailFails = false;
  r.state.sentFails = true;
  await assert.rejects(r.look(TEN + MIN));
  assert.equal(r.mails.length, 1);
  r.state.sentFails = false;
  await r.look(TEN + 10 * MIN);
  assert.equal(r.mails.length, 1);
  assert.deepEqual(r.sent, [[1]]);
});

test('a silent gateway is told once, only in market hours, and again after it came back', async () => {
  const r = rig();
  await r.look(TEN);
  r.state.down = true;
  for (let i = 1; i <= 8; i++) await r.look(TEN + i * 30_000);
  assert.equal(r.mails.length, 1);
  assert.match(r.mails[0].subject, /does not answer/);
  r.state.down = false;
  await r.look(TEN + 10 * MIN);
  r.state.down = true;
  for (let i = 1; i <= 4; i++) await r.look(TEN + 20 * MIN + i * 30_000);
  assert.equal(r.mails.length, 2);

  const evening = rig();
  await evening.look(TEN);
  evening.state.down = true;
  for (let i = 1; i <= 8; i++) await evening.look(TEN + 8 * 60 * MIN + i * 30_000);
  assert.equal(evening.mails.length, 0);
});
