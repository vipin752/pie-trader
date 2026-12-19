/**
 * Who may use PIE Trader. The rules and the data are in the Java gateway
 * (com.pietrader.access). This passes the owner's requests on, asks what a
 * user may do, and sends the invitation email.
 */
import { renewAccessNow } from '../auth/authService';
import { GatewayError, gatewayUrl } from '../broker/angelOne';
import { isMailConfigured, sendMail } from '../mail/mailer';
import { serviceToken } from './keycloakAdmin';

export async function ask<T>(path: string, token: string, method = 'GET', body?: unknown): Promise<T> {
  let resp: Response;
  try {
    resp = await fetch(`${gatewayUrl()}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new GatewayError(503, 'The Java gateway is not running or not reachable.');
  }
  const answer = (await resp.json().catch(() => ({}))) as { error?: unknown };
  if (resp.ok) return answer as T;
  if (resp.status === 401) throw new GatewayError(502, 'The Java gateway did not accept this login. Check its JWT_ISSUER_URI, and restart it after running setup-keycloak.sh.');
  throw new GatewayError(resp.status, typeof answer.error === 'string' ? answer.error : `The Java gateway answered HTTP ${resp.status}.`);
}

const personPath = (email: unknown) => `/api/admin/people/${encodeURIComponent(String(email ?? '').trim().toLowerCase())}`;

export const listPeople = (token: string) => ask<object>('/api/admin/people', token);
export const changePerson = (token: string, email: unknown, change: { role?: unknown; brokerAllowed?: unknown }) =>
  ask<object>(personPath(email), token, 'PATCH', { role: change.role, brokerAllowed: change.brokerAllowed });
export const changeSettings = (token: string, change: { openRegistration?: unknown; brokerForEveryone?: unknown }) =>
  ask<object>('/api/admin/settings', token, 'PATCH', { openRegistration: change.openRegistration, brokerForEveryone: change.brokerForEveryone });

export async function removePerson(token: string, email: unknown): Promise<object> {
  const list = await ask<object>(personPath(email), token, 'DELETE');
  renewAccessNow(String(email).trim().toLowerCase()); // their open pages end at the next click
  return list;
}

/** False: added, but the email could not be sent. */
export async function addPerson(token: string, person: { email?: unknown; role?: unknown }, owner: string, siteUrl: string): Promise<boolean> {
  const { registered } = await ask<{ registered: boolean }>('/api/admin/people', token, 'POST', { email: person.email, role: person.role });
  if (!isMailConfigured()) return false;
  const email = String(person.email).trim().toLowerCase();
  try {
    await sendMail(email, 'You are invited to PIE Trader', [
      `${owner} has invited you to PIE Trader, an educational demo. It places no real orders.`,
      `Open ${siteUrl} and ${registered ? 'sign in' : 'register'} with this email address.`,
      'If you do not know the sender, ignore this email.',
    ]);
    return true;
  } catch (err) {
    console.error('The invitation could not be emailed:', err instanceof Error ? err.message : err);
    return false;
  }
}

export interface UserAccess {
  mayRegister: boolean;
  mayConnectBroker: boolean;
  /** Missing from an older gateway: then no. */
  seesHealth?: boolean;
}

export const accessOf = async (email: string) => ask<UserAccess>(`/api/access/${encodeURIComponent(email)}`, await serviceToken());

/** When Java cannot be asked, the answer is no: the user can still look around. */
export const mayConnectBroker = (email: string) =>
  accessOf(email).then((access) => access.mayConnectBroker, (err) => {
    console.error('Broker permission unknown, so refused:', err instanceof Error ? err.message : err);
    return false;
  });
