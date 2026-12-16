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

/**
 * Registers a user, or re-sends the email to one who never finished. The
 * second time the password is chosen from the emailed link instead: otherwise
 * someone could register another person's address first and know its password.
 * An already verified account is left alone, and the caller is not told, so
 * this cannot be used to find out who has an account.
 */
export async function registerUser(params: { email: string; firstName: string; lastName: string; password: string; returnUrl: string }): Promise<void> {
  const created = await admin(
    'POST',
    '/users',
    {
      username: params.email,
      email: params.email,
      firstName: params.firstName,
      lastName: params.lastName,
      enabled: true,
      emailVerified: false,
      requiredActions: ['VERIFY_EMAIL'],
      credentials: [{ type: 'password', value: params.password, temporary: false }],
    },
    [409]
  );
  let actions = ['VERIFY_EMAIL'];
  let userId = created.headers.get('location')?.split('/').pop() ?? '';
  if (created.status === 409) {
    const found = (await (
      await admin('GET', `/users?exact=true&email=${encodeURIComponent(params.email)}`)
    ).json()) as { id: string; emailVerified?: boolean; enabled?: boolean }[];
    if (!found[0] || found[0].emailVerified || !found[0].enabled) return;
    userId = found[0].id;
    actions = ['VERIFY_EMAIL', 'UPDATE_PASSWORD'];
  }
  const query = new URLSearchParams({
    client_id: readConfig()!.webClientId,
    redirect_uri: params.returnUrl,
    lifespan: String(24 * 60 * 60),
  });
  await admin('PUT', `/users/${encodeURIComponent(userId)}/execute-actions-email?${query}`, actions);
}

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
