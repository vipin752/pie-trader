/** Gives each test file a database of its own, and removes it afterwards. */
import pg from 'pg';

const ADMIN_URL = process.env.PIE_TEST_DATABASE_URL?.trim();

export async function createTestDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  if (!ADMIN_URL) {
    throw new Error(
      'Set PIE_TEST_DATABASE_URL to a PostgreSQL user that may create databases, such as postgresql://pietrader:PASSWORD@localhost:5432/postgres'
    );
  }
  const name = `pie_test_${process.pid}_${Date.now()}`;
  const admin = async (sql: string) => {
    const client = new pg.Client({ connectionString: ADMIN_URL });
    await client.connect();
    await client.query(sql).finally(() => client.end());
  };
  await admin(`CREATE DATABASE ${name}`);
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  return { url: url.toString(), drop: () => admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`) };
}
