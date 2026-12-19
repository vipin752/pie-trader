/**
 * The record of the trading days (com.pietrader.audit in Java): the paper test, the events, and an email to the owner
 * when something critical happened, because nobody looks at the page all day.
 */
import { serviceToken } from '../identity/keycloakAdmin';
import { ask } from '../identity/people';
import { isMailConfigured, sendMail } from '../mail/mailer';

export const paperTest = (token: string) => ask<object>('/api/audit/paper-test', token);
export const startPaperTest = (token: string) => ask<object>('/api/audit/paper-test/start', token, 'POST');
export const recordedEvents = (token: string) => ask<object[]>('/api/audit/events', token);

export interface PlanAnswer { state: 'OPENED' | 'REFUSED' | 'UNREADABLE'; message: string }
/** What Java did with each of today's plans. Null: not known, so the page must not guess. */
export const planAnswers = (token: string) => ask<Record<string, PlanAnswer>>('/api/audit/plans', token).catch(() => null);

/** The state of every part, without money, positions or prices. */
export async function teamHealth(): Promise<object> {
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  return { websiteSince: started, email: isMailConfigured(), gateway: await ask<object>('/api/team-health', await serviceToken()).catch(() => null) };
}

interface Alert { id: number; at: string; message: string }
export interface Post {
  alerts(): Promise<{ owner: string; events: Alert[] }>;
  sent(ids: number[]): Promise<unknown>;
  mail(to: string, subject: string, lines: string[]): Promise<void>;
  ready(): boolean;
}
const real: Post = {
  alerts: async () => ask('/api/audit/alerts', await serviceToken()),
  sent: async (ids) => ask('/api/audit/alerts/sent', await serviceToken(), 'POST', { ids }),
  mail: sendMail,
  ready: isMailConfigured,
};

const clock = (at: string | number) => new Date(at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const PAUSE_MS = 5 * 60 * 1000, SILENT_CHECKS = 4;

/** Looks every 30 seconds. At most one email in five minutes, with everything since the last one. */
export function alertPost(post: Post = real): (now?: number) => Promise<void> {
  const mailed = new Set<number>(); // told, also when Java could not be told that they were
  let owner = '', lastMail = -Infinity, silent = 0, toldSilent = false, toldNoMail = false;

  return async (now = Date.now()) => {
    if (!post.ready()) {
      if (!toldNoMail) console.warn('Alerts are not emailed: SMTP_HOST and SMTP_FROM are not set.');
      toldNoMail = true;
      return;
    }
    let events: Alert[];
    try {
      const answer = await post.alerts();
      owner = answer.owner;
      events = answer.events;
      silent = 0;
      toldSilent = false;
    } catch (err) {
      // Java holds the stops. If it falls silent during the market, only this website can say so.
      silent += 1;
      if (silent < SILENT_CHECKS || toldSilent || !owner.includes('@') || !marketHours(now)) return;
      await post.mail(owner, 'PIE Trader: the trading service does not answer', [
        `Since about ${clock(now - (SILENT_CHECKS - 1) * 30_000)} the Java gateway does not answer (${err instanceof Error ? err.message : err}).`,
        'While it is down, no stop and no target of a paper trade is watched, and nothing is bought. Start it again.',
      ]);
      toldSilent = true;
      return;
    }
    const known = events.filter((e) => mailed.has(e.id)), fresh = events.filter((e) => !mailed.has(e.id));
    if (known.length) await post.sent(known.map((e) => e.id));
    if (!fresh.length || !owner.includes('@') || now - lastMail < PAUSE_MS) return;
    await post.mail(owner, fresh.length === 1 ? 'PIE Trader needs you' : `PIE Trader needs you: ${fresh.length} alerts`, [
      ...fresh.slice(0, 15).map((e) => `${clock(e.at)}: ${e.message}`),
      ...(fresh.length > 15 ? [`And ${fresh.length - 15} more.`] : []),
      'All of them are on the Performance page, under Paper test.',
    ]);
    lastMail = now;
    fresh.forEach((e) => mailed.add(e.id));
    await post.sent(fresh.map((e) => e.id));
  };
}

const marketHours = (now: number) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((x) => [x.type, x.value]));
  const minutes = Number(p.hour) * 60 + Number(p.minute);
  return p.weekday !== 'Sat' && p.weekday !== 'Sun' && minutes >= 9 * 60 && minutes <= 15 * 60 + 45;
};
