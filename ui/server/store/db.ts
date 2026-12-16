/** The PostgreSQL connection, and the tables' versions. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const SCHEMA = 'app';
const here = path.dirname(fileURLToPath(import.meta.url));
// Next to this file in development, and under server/ beside the built server.js.
const MIGRATIONS = [path.join(here, 'migrations'), path.join(here, 'server/store/migrations')];

let pool: pg.Pool | null = null;

/** Read on first use: server.ts loads ui/.env after its imports. */
function getPool(): pg.Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL?.trim();
    if (!connectionString) throw new Error('DATABASE_URL is not set in ui/.env. Run: bash scripts/setup-keycloak.sh');
    pool = new pg.Pool({ connectionString, options: `-c search_path=${SCHEMA}`, max: 10, connectionTimeoutMillis: 5_000 });
    // An idle connection that drops is replaced on the next query.
    pool.on('error', (err) => console.error('PostgreSQL connection lost:', err.message));
  }
  return pool;
}

export type Sql = Pick<pg.PoolClient, 'query'>;

export async function rows<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
  return (await getPool().query<T>(text, values)).rows;
}

/** Runs several statements as one: all of them are kept, or none. */
export async function transaction<T>(work: (sql: Sql) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Creates or updates the tables. Each file runs once, in order. */
export async function migrate(): Promise<void> {
  const folder = MIGRATIONS.find((dir) => fs.existsSync(dir));
  if (!folder) throw new Error('The database migrations are missing.');
  await transaction(async (sql) => {
    await sql.query('SELECT pg_advisory_xact_lock(7304)'); // Two servers may start together.
    // The setup script makes the schema, because this login may not.
    const found = await sql.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [SCHEMA]);
    if (!found.rowCount) await sql.query(`CREATE SCHEMA ${SCHEMA}`);
    await sql.query('CREATE TABLE IF NOT EXISTS schema_version (file TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    const { rows: done } = await sql.query<{ file: string }>('SELECT file FROM schema_version');
    const applied = new Set(done.map((row) => row.file));
    for (const file of fs.readdirSync(folder).filter((name) => name.endsWith('.sql')).sort()) {
      if (applied.has(file)) continue;
      await sql.query(fs.readFileSync(path.join(folder, file), 'utf8'));
      await sql.query('INSERT INTO schema_version (file) VALUES ($1)', [file]);
    }
  });
}

export async function closeDatabase(): Promise<void> {
  await pool?.end();
  pool = null;
}
