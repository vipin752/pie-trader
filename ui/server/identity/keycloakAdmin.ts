/**
 * Creates users and switches plan access on or off in Keycloak, so people
 * register on PIE Trader's own page and never see Keycloak's admin side.
 *
 * Uses the pie-registrar service client. A new user's password is handed
 * straight to Keycloak, which hashes it. It is never stored or logged here.
 */

/** The only role this service may grant. Trading and admin roles are given by
 * hand, so a bug in a payment or plan can never enable orders. */
const PLAN_ROLE = 'trader.read';
const API_CLIENT_ID = 'pie-trader-api';

export class IdentityServiceError extends Error {}

interface AdminConfig {
  adminUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  webClientId: string;
}

function readConfig(): AdminConfig | null {
  const tokenUrl = process.env.CUSTOM_OIDC_TOKEN_URL?.trim() ?? '';
  const match = /^(https?:\/\/.+)\/realms\/([^/]+)\/protocol\/openid-connect\/token$/.exec(tokenUrl);
  const clientId = process.env.PIE_REGISTRAR_CLIENT_ID?.trim() ?? '';
  const clientSecret = process.env.PIE_REGISTRAR_CLIENT_SECRET?.trim() ?? '';
  if (!match || !clientId || !clientSecret) return null;
  return {
    adminUrl: `${match[1]}/admin/realms/${match[2]}`,
    tokenUrl,
    clientId,
    clientSecret,
    webClientId: process.env.CUSTOM_OIDC_CLIENT_ID?.trim() ?? '',
  };
}

export function isRegistrationConfigured(): boolean {
  return readConfig() !== null;
}

let cachedToken: { value: string; expiresAt: number } | null = null;

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  } catch (err) {
    throw new IdentityServiceError(`Keycloak is not reachable (${err instanceof Error ? err.name : 'error'})`);
  }
}

async function adminToken(cfg: AdminConfig): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;
  const resp = await send(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
    }).toString(),
  });
  const json = (await resp.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
  if (!resp.ok || !json.access_token) {
    throw new IdentityServiceError(`Keycloak refused the ${cfg.clientId} client (HTTP ${resp.status})`);
  }
  cachedToken = { value: json.access_token, expiresAt: Date.now() + ((json.expires_in ?? 60) - 30) * 1000 };
  return cachedToken.value;
}

/** The website's own login at the Java gateway, for what is asked before or without a user. */
export async function serviceToken(): Promise<string> {
  const cfg = readConfig();
  if (!cfg) throw new IdentityServiceError('Registration is not configured (PIE_REGISTRAR_CLIENT_*).');
  return adminToken(cfg);
}

async function admin(method: string, path: string, body?: unknown, allow: number[] = []): Promise<Response> {
  const cfg = readConfig();
  if (!cfg) throw new IdentityServiceError('Registration is not configured (PIE_REGISTRAR_CLIENT_*).');
  for (let attempt = 0; ; attempt += 1) {
    const resp = await send(`${cfg.adminUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer ${await adminToken(cfg)}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (resp.status === 401 && attempt === 0) {
      cachedToken = null;
      continue;
    }
    if (!resp.ok && !allow.includes(resp.status)) {
      throw new IdentityServiceError(`Keycloak answered HTTP ${resp.status} to ${method} ${path.split('?')[0]}`);
    }
    return resp;
  }
}

export interface KeycloakUser {
  id: string;
  emailVerified?: boolean;
  enabled?: boolean;
}

export async function findUser(email: string): Promise<KeycloakUser | null> {
  const found = (await (await admin('GET', `/users?exact=true&email=${encodeURIComponent(email)}`)).json()) as KeycloakUser[];
  return found[0] ?? null;
}

/** The new user can sign in, but the website lets nobody past the code page
 * until the email is verified. Returns Keycloak's user id. */
export async function createUser(params: { email: string; password: string; firstName: string; lastName: string }): Promise<string> {
  const created = await admin('POST', '/users', {
    username: params.email,
    email: params.email,
    firstName: params.firstName,
    lastName: params.lastName,
    enabled: true,
    emailVerified: false,
    credentials: [{ type: 'password', value: params.password, temporary: false }],
  });
  const id = created.headers.get('location')?.split('/').pop();
  if (!id) throw new IdentityServiceError('Keycloak did not return the new user');
  return id;
}

export async function removeUser(userId: string): Promise<void> {
  await admin('DELETE', `/users/${encodeURIComponent(userId)}`, undefined, [404]);
}

/** False if the user no longer exists. */
async function changeUser(userId: string, change: Partial<KeycloakUser>): Promise<boolean> {
  const path = `/users/${encodeURIComponent(userId)}`;
  const found = await admin('GET', path, undefined, [404]);
  if (found.status === 404) return false;
  // Keycloak replaces the whole record, so send back everything it has.
  return (await admin('PUT', path, { ...((await found.json()) as object), ...change }, [404])).status !== 404;
}

export const markEmailVerified = (userId: string) => changeUser(userId, { emailVerified: true });
export const suspendUser = (userId: string) => changeUser(userId, { enabled: false });

/** Turns workspace access on or off for a user. Safe to repeat. */
export async function setPlanAccess(userId: string, granted: boolean): Promise<void> {
  const clients = (await (await admin('GET', `/clients?clientId=${API_CLIENT_ID}`)).json()) as { id: string }[];
  if (!clients[0]) throw new IdentityServiceError(`Keycloak has no ${API_CLIENT_ID} client`);
  const role = (await (await admin('GET', `/clients/${clients[0].id}/roles/${PLAN_ROLE}`)).json()) as { id: string; name: string };
  await admin(
    granted ? 'POST' : 'DELETE',
    `/users/${encodeURIComponent(userId)}/role-mappings/clients/${clients[0].id}`,
    [{ id: role.id, name: role.name }],
    granted ? [] : [404] // The user may have been deleted.
  );
}
