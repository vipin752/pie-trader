/**
 * Proves that a new user owns the email address they typed, with a 6-digit code.
 *
 * A code belongs to one address, one Keycloak user and one browser. So a
 * stranger who registers your address gets nothing: the code reaches you, and
 * it does not fit the account or the browser they used.
 */
import crypto from 'node:crypto';
import { sendMail } from '../mail/mailer';
import { rows, transaction, type Sql } from '../store/db';
import { createUser, findUser, IdentityServiceError, markEmailVerified, removeUser, suspendUser } from './keycloakAdmin';

export const CODE_MINUTES = 5;
export const MAX_WRONG_CODES = 3;
export const RESEND_AFTER_SECONDS = 60;
const MAX_CODES_PER_HOUR = 5;
export const VERIFY_WITHIN_HOURS = 24;

export class VerificationError extends Error {
  constructor(public readonly statusCode: number, message: string, public readonly needsNewCode = false) {
    super(message);
  }
}

export interface VerificationState {
  email: string;
  /** Seconds, so a wrong clock on the user's device does not matter. 0: ask for a new code. */
  codeExpiresIn: number;
  resendIn: number;
}

interface CodeRow {
  id: string;
  email: string;
  kc_user_id: string | null;
  token_hash: string;
  code_hash: string;
  wrong_tries: number;
  closed: boolean;
  expires_in: number;
  resend_in: number;
}

const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
// Keyed, so a stolen copy of the table cannot be searched for the six digits.
const hashCode = (id: string, code: string) =>
  crypto.createHmac('sha256', process.env.PIE_SESSION_SECRET ?? '').update(`${id}:${code}`).digest('hex');

export const newBrowserToken = () => crypto.randomBytes(32).toString('base64url');

const CODE_COLUMNS = `id, email, kc_user_id, token_hash, code_hash, wrong_tries, closed_at IS NOT NULL AS closed,
  greatest(0, ceil(extract(epoch FROM expires_at - now())))::int AS expires_in,
  greatest(0, ceil(extract(epoch FROM sent_at - now()) + ${RESEND_AFTER_SECONDS}))::int AS resend_in`;

/** The newest code of an address, if this browser asked for it. */
async function currentCode(sql: Sql, token: string | undefined): Promise<CodeRow> {
  const found = token
    ? await sql.query<CodeRow>(
        `SELECT ${CODE_COLUMNS} FROM email_code WHERE email = (SELECT email FROM email_code WHERE token_hash = $1 LIMIT 1)
         ORDER BY sent_at DESC LIMIT 1 FOR UPDATE`, [hash(token)])
    : { rows: [] as CodeRow[] };
  const row = found.rows[0];
  if (!row || row.token_hash !== hash(token!)) throw new VerificationError(410, 'This verification has ended. Sign in, or create your account again.');
  return row;
}

const toState = (row: CodeRow): VerificationState => ({
  email: row.email,
  codeExpiresIn: row.closed ? 0 : row.expires_in,
  resendIn: row.resend_in,
});

async function checkSendLimit(sql: Sql, email: string): Promise<void> {
  await sql.query('SELECT 1 FROM account WHERE email = $1 FOR UPDATE', [email]);
  const { rows: found } = await sql.query<{ sent: number; wait: number }>(
    `SELECT count(*)::int AS sent, COALESCE(greatest(0, ceil(extract(epoch FROM max(sent_at) - now()) + ${RESEND_AFTER_SECONDS})), 0)::int AS wait
     FROM email_code WHERE email = $1 AND sent_at > now() - interval '1 hour'`, [email]);
  if (found[0].wait > 0) throw new VerificationError(429, `Please wait ${found[0].wait} seconds before asking for another code.`);
  if (found[0].sent >= MAX_CODES_PER_HOUR) throw new VerificationError(429, 'Too many codes were sent to this email. Try again in an hour.');
}

const closeCodes = (sql: Sql, email: string) =>
  sql.query('UPDATE email_code SET closed_at = now() WHERE email = $1 AND closed_at IS NULL', [email]);

/** `kcUserId` null: the address already has an account. The owner is told by
 * email; the visitor sees the same page as everybody else. */
async function sendCode(email: string, kcUserId: string | null, token: string): Promise<VerificationState> {
  const id = crypto.randomUUID();
  const code = String(crypto.randomInt(1_000_000)).padStart(6, '0');
  const row = await transaction(async (sql) => {
    await checkSendLimit(sql, email);
    await closeCodes(sql, email);
    const added = await sql.query<CodeRow>(
      `INSERT INTO email_code (id, email, kc_user_id, token_hash, code_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + interval '${CODE_MINUTES} minutes') RETURNING ${CODE_COLUMNS}`,
      [id, email, kcUserId, hash(token), hashCode(id, code)]
    );
    return added.rows[0];
  });
  try {
    if (kcUserId) {
      await sendMail(email, `${code} is your PIE Trader code`, [
        `Enter this code on PIE Trader to verify your email. It works for ${CODE_MINUTES} minutes.`,
        `Accounts that are not verified within ${VERIFY_WITHIN_HOURS} hours are suspended.`,
        'PIE Trader never asks for this code by phone or message. If you did not register, ignore this email: without the code nobody can use your address.',
      ], code);
    } else {
      await sendMail(email, 'You already have a PIE Trader account', [
        'Someone tried to create a PIE Trader account with this email, but you already have one.',
        'If it was you, sign in. If you forgot your password, choose Forgot password on the sign-in page. If it was not you, you can ignore this email.',
      ]);
    }
  } catch (err) {
    // No email left, so it must not count as one.
    await rows("UPDATE email_code SET closed_at = now(), sent_at = sent_at - interval '2 hours' WHERE id = $1", [id]);
    console.error('The code could not be emailed:', err instanceof Error ? err.message : err);
    throw new VerificationError(503, 'We could not send the email. Please try again shortly.');
  }
  return toState(row);
}

/** Creates the account. It cannot be used until the code is entered. */
export async function register(
  person: { email: string; name: string; mobile: string; password: string; consentVersion: string },
  token: string
): Promise<VerificationState> {
  const { email } = person;
  const existing = await findUser(email);
  const [account] = await rows<{ status: string }>('SELECT status FROM account WHERE email = $1', [email]);
  const unfinished = !existing || (!existing.emailVerified && account !== undefined && account.status !== 'active');
  await transaction(async (sql) => {
    await sql.query('INSERT INTO account (email) VALUES ($1) ON CONFLICT DO NOTHING', [email]);
    await checkSendLimit(sql, email);
    await closeCodes(sql, email);
  });
  if (!unfinished) return sendCode(email, null, token);

  // Nobody has proved they own this address yet, so the latest registration
  // replaces the earlier one, with its password.
  if (existing) await removeUser(existing.id);
  const [firstName, ...rest] = person.name.split(' ');
  const userId = await createUser({ email, password: person.password, firstName, lastName: rest.join(' ') || firstName });
  await rows(
    `UPDATE account SET kc_user_id = $2, name = $3, mobile = $4, consent_version = $5, status = 'pending',
       registered_at = now(), suspended_at = NULL, verified_at = NULL WHERE email = $1`,
    [email, userId, person.name, person.mobile, person.consentVersion]
  );
  return sendCode(email, userId, token);
}

/** Someone signed in with the right password but never entered a code. */
export async function resumeVerification(user: { email: string; name: string; userId: string }, token: string): Promise<void> {
  await rows(
    `INSERT INTO account (email, name, kc_user_id) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET kc_user_id = excluded.kc_user_id, status = 'pending',
       registered_at = CASE WHEN account.status = 'pending' THEN account.registered_at ELSE now() END`,
    [user.email, user.name, user.userId]
  );
  // A code sent moments ago still works: hand it to this browser.
  const moved = await rows(
    `UPDATE email_code SET token_hash = $3 WHERE kc_user_id = $2 AND closed_at IS NULL AND expires_at > now() + interval '1 minute'
       AND id = (SELECT id FROM email_code WHERE email = $1 ORDER BY sent_at DESC LIMIT 1) RETURNING id`,
    [user.email, user.userId, hash(token)]
  );
  if (!moved.length) await sendCode(user.email, user.userId, token);
}

export const verificationState = (token: string | undefined) => transaction(async (sql) => toState(await currentCode(sql, token)));

export async function resendCode(token: string | undefined): Promise<VerificationState> {
  const row = await transaction((sql) => currentCode(sql, token));
  const [account] = await rows<{ status: string }>('SELECT status FROM account WHERE email = $1', [row.email]);
  if (account.status === 'suspended') throw new VerificationError(410, 'This account is suspended because it was not verified in time. Create it again.');
  return sendCode(row.email, row.kc_user_id, token!);
}

export async function enterCode(token: string | undefined, code: string): Promise<void> {
  // The wrong try has to be saved, so it is returned from the transaction, not thrown in it.
  const result = await transaction(async (sql): Promise<VerificationError | CodeRow> => {
    const row = await currentCode(sql, token);
    if (row.closed || row.expires_in === 0) return new VerificationError(410, 'This code has expired. Choose Resend code.', true);
    const right = crypto.timingSafeEqual(Buffer.from(hashCode(row.id, code)), Buffer.from(row.code_hash));
    if (right && row.kc_user_id) return row;
    const left = MAX_WRONG_CODES - row.wrong_tries - 1;
    await sql.query('UPDATE email_code SET wrong_tries = wrong_tries + 1, closed_at = CASE WHEN $2 THEN now() END WHERE id = $1', [row.id, left <= 0]);
    return left > 0
      ? new VerificationError(400, `Wrong code. ${left} ${left === 1 ? 'try' : 'tries'} left.`)
      : new VerificationError(410, `That was ${MAX_WRONG_CODES} wrong codes, so this code is cancelled. Choose Resend code.`, true);
  });
  if (result instanceof VerificationError) throw result;
  if (!(await markEmailVerified(result.kc_user_id!))) {
    throw new VerificationError(410, 'This verification has ended. Create your account again.');
  }
  await transaction(async (sql) => {
    await sql.query("UPDATE account SET status = 'active', verified_at = now(), suspended_at = NULL WHERE email = $1 AND kc_user_id = $2", [result.email, result.kc_user_id]);
    await closeCodes(sql, result.email);
  });
}

/** Suspends accounts nobody verified in time, and forgets old codes. */
export async function suspendUnverified(): Promise<void> {
  const late = await rows<{ email: string; kc_user_id: string | null }>(
    `SELECT email, kc_user_id FROM account WHERE status = 'pending' AND registered_at < now() - interval '${VERIFY_WITHIN_HOURS} hours'`
  );
  for (const account of late) {
    try {
      if (account.kc_user_id) await suspendUser(account.kc_user_id);
      await rows("UPDATE account SET status = 'suspended', suspended_at = now() WHERE email = $1 AND status = 'pending'", [account.email]);
    } catch (err) {
      console.error('Could not suspend an unverified account, will retry:', err instanceof IdentityServiceError ? err.message : err);
    }
  }
  await rows("DELETE FROM email_code WHERE sent_at < now() - interval '7 days'");
}
