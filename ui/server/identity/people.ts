/** Who may use PIE Trader. The owner decides on the dashboard. */
import { renewAccessNow } from '../auth/authService';
import { isMailConfigured, sendMail } from '../mail/mailer';
import { rows } from '../store/db';
import { VerificationError } from './emailVerification';
import { allowUser, suspendUser } from './keycloakAdmin';

export const ROLES = ['user', 'developer', 'qa'] as const;
export type Role = (typeof ROLES)[number];

export interface Person {
  email: string;
  name: string;
  /** A tag for now. It opens nothing by itself. */
  role: Role;
  brokerAllowed: boolean;
  /** joining: registered, code not entered yet. */
  state: 'invited' | 'joining' | 'active' | 'removed';
}

interface Setting {
  open_registration: boolean;
  broker_for_everyone: boolean;
}

/** What the owner's screen shows. */
export async function describePeople(): Promise<{ openRegistration: boolean; brokerForEveryone: boolean; people: Person[] }> {
  const [setting] = await rows<Setting>('SELECT open_registration, broker_for_everyone FROM site_setting');
  const people = await rows<Person>(
    `SELECT COALESCE(a.email, m.email) AS email, COALESCE(a.name, '') AS name, COALESCE(m.role, 'user') AS role,
       COALESCE(m.broker_allowed, false) AS "brokerAllowed",
       CASE WHEN m.removed_at IS NOT NULL THEN 'removed' WHEN a.status = 'active' THEN 'active'
            WHEN a.status = 'pending' THEN 'joining' ELSE 'invited' END AS state
     FROM member m FULL JOIN account a ON a.email = m.email
     WHERE m.email IS NOT NULL OR a.status <> 'suspended'
     ORDER BY m.removed_at IS NOT NULL, COALESCE(a.registered_at, m.added_at) DESC LIMIT 200`
  );
  return { openRegistration: setting.open_registration, brokerForEveryone: setting.broker_for_everyone, people };
}

export async function changeSettings(change: { openRegistration?: unknown; brokerForEveryone?: unknown }, owner: string): Promise<void> {
  const choice = (value: unknown) => (typeof value === 'boolean' ? value : null);
  await rows(
    `UPDATE site_setting SET open_registration = COALESCE($1, open_registration),
       broker_for_everyone = COALESCE($2, broker_for_everyone), changed_by = $3, changed_at = now()`,
    [choice(change.openRegistration), choice(change.brokerForEveryone), owner]
  );
}

/** Anyone, or only people the owner added, as the owner chose. Never somebody removed. */
export async function mayRegister(email: string): Promise<boolean> {
  const [found] = await rows<{ open_registration: boolean; removed: boolean | null }>(
    'SELECT open_registration, (SELECT removed_at IS NOT NULL FROM member WHERE email = $1) AS removed FROM site_setting',
    [email]
  );
  return found.removed === null ? found.open_registration : !found.removed;
}

/** While testing, only people the owner allowed may connect a broker account. */
export async function mayConnectBroker(email: string): Promise<boolean> {
  const [found] = await rows<{ allowed: boolean }>(
    'SELECT broker_for_everyone OR EXISTS (SELECT 1 FROM member WHERE email = $1 AND broker_allowed) AS allowed FROM site_setting',
    [email]
  );
  return found.allowed;
}

function roleOf(value: unknown): Role {
  const role = ROLES.find((r) => r === value);
  if (!role) throw new VerificationError(400, 'Choose a role.');
  return role;
}

function checked(email: unknown): string {
  const value = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (value.length > 254 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(value)) throw new VerificationError(400, 'Enter a valid email address.');
  return value;
}

const keycloakIdOf = async (email: string) =>
  (await rows<{ kc_user_id: string | null }>("SELECT kc_user_id FROM account WHERE email = $1 AND status <> 'suspended'", [email]))[0]?.kc_user_id;

/** Lets somebody in, or back in. False: saved, but the email could not be sent. */
export async function invite(typed: unknown, typedRole: unknown, owner: string, siteUrl: string): Promise<boolean> {
  const email = checked(typed);
  const role = roleOf(typedRole);
  const userId = await keycloakIdOf(email);
  if (userId) await allowUser(userId);
  await rows(
    `INSERT INTO member (email, role, added_by) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET role = excluded.role, added_by = excluded.added_by, added_at = now(), removed_at = NULL`,
    [email, role, owner]
  );
  if (!isMailConfigured()) return false;
  try {
    await sendMail(email, 'You are invited to PIE Trader', [
      `${owner} has invited you to PIE Trader, an educational demo. It places no real orders.`,
      `Open ${siteUrl} and ${userId ? 'sign in' : 'register'} with this email address.`,
      'If you do not know the sender, ignore this email.',
    ]);
    return true;
  } catch (err) {
    console.error('The invitation could not be emailed:', err instanceof Error ? err.message : err);
    return false;
  }
}

/** Ends somebody's access at once. Their data is kept. */
export async function removePerson(typed: unknown, owner: string): Promise<void> {
  const email = checked(typed);
  if (email === owner) throw new VerificationError(400, 'You cannot remove yourself.');
  await rows(
    `INSERT INTO member (email, added_by, removed_at) VALUES ($1, $2, now())
     ON CONFLICT (email) DO UPDATE SET removed_at = now(), broker_allowed = false`,
    [email, owner]
  );
  const userId = await keycloakIdOf(email);
  if (userId) await suspendUser(userId);
  renewAccessNow(email);
}

export async function changePerson(typed: unknown, change: { role?: unknown; brokerAllowed?: unknown }, owner: string): Promise<void> {
  const email = checked(typed);
  const role = change.role === undefined ? null : roleOf(change.role);
  const allowed = typeof change.brokerAllowed === 'boolean' ? change.brokerAllowed : null;
  const known = await rows('SELECT 1 FROM account WHERE email = $1 UNION SELECT 1 FROM member WHERE email = $1', [email]);
  if (!known.length) throw new VerificationError(404, 'Nobody with that email is on the list.');
  await rows(
    `INSERT INTO member (email, role, broker_allowed, added_by) VALUES ($1, COALESCE($2, 'user'), COALESCE($3, false), $4)
     ON CONFLICT (email) DO UPDATE SET role = COALESCE($2, member.role), broker_allowed = COALESCE($3, member.broker_allowed)`,
    [email, role, allowed, owner]
  );
}
