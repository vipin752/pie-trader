/** The owner's Angel One client code, PIN and API key, sealed in PostgreSQL and opened only for a login. */
import { rows } from '../store/db';
import { GatewayError } from './angelOne';
import { isVaultReady, open, seal } from './vault';

const PROVIDER = 'angel-one';
const owner = (email: string) => `${email}:${PROVIDER}:login`;

export interface BrokerLogin {
  clientCode: string;
  pin: string;
  apiKey: string;
}

export interface SavedLogin {
  saved: boolean;
  clientCode: string;
  hasApiKey: boolean;
}

export const mask = (code: string) => (code.length < 5 ? '****' : `${code.slice(0, 2)}****${code.slice(-2)}`);

export async function describeLogin(email: string): Promise<SavedLogin> {
  const [row] = await rows<{ client_mask: string; has_api_key: boolean }>(
    'SELECT client_mask, has_api_key FROM broker_login WHERE email = $1 AND provider = $2', [email, PROVIDER]);
  return { saved: Boolean(row), clientCode: row?.client_mask ?? '', hasApiKey: row?.has_api_key ?? false };
}

export async function saveLogin(email: string, body: Record<string, unknown>): Promise<SavedLogin> {
  if (!isVaultReady()) throw new GatewayError(503, 'PIE_VAULT_KEY is not set, so nothing can be stored safely. Run the setup script again.');
  const text = (key: string) => (typeof body[key] === 'string' ? (body[key] as string).trim() : '');
  const login: BrokerLogin = { clientCode: text('clientCode').toUpperCase(), pin: text('pin'), apiKey: text('apiKey') };
  if (!/^[A-Z0-9]{4,12}$/.test(login.clientCode)) throw new GatewayError(400, 'Enter your Angel One client code, such as A123456.');
  if (!/^\d{4,6}$/.test(login.pin)) throw new GatewayError(400, 'Enter your Angel One PIN: 4 to 6 digits.');
  if (login.apiKey && !/^[\w-]{4,64}$/.test(login.apiKey)) throw new GatewayError(400, 'That does not look like a SmartAPI key.');
  if (!login.apiKey) login.apiKey = (await openLogin(email))?.apiKey ?? ''; // Left empty: the saved one stays.
  await rows(
    `INSERT INTO broker_login (email, provider, client_mask, has_api_key, sealed) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (email, provider) DO UPDATE SET client_mask = excluded.client_mask, has_api_key = excluded.has_api_key,
       sealed = excluded.sealed, saved_at = now()`,
    [email, PROVIDER, mask(login.clientCode), Boolean(login.apiKey), seal(JSON.stringify(login), owner(email))]
  );
  return describeLogin(email);
}

/** null when nothing is saved: the gateway then uses its own settings, if it has any. */
export async function openLogin(email: string): Promise<BrokerLogin | null> {
  const [row] = await rows<{ sealed: string }>('SELECT sealed FROM broker_login WHERE email = $1 AND provider = $2', [email, PROVIDER]);
  if (!row) return null;
  const plain = open(row.sealed, owner(email));
  if (!plain) throw new GatewayError(409, 'Your saved broker details cannot be opened with the present key. Save them again.');
  return JSON.parse(plain) as BrokerLogin;
}

export async function forgetLogin(email: string): Promise<SavedLogin> {
  await rows('DELETE FROM broker_login WHERE email = $1 AND provider = $2', [email, PROVIDER]);
  return describeLogin(email);
}
