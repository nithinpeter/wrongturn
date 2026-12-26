import pg from 'pg';

import { createApp } from './app.js';
import type { Database } from './db.js';

const MIN_PASSWORD = 12;

function required(name: string, purpose: string): string {
  const value = process.env[name];
  if (value) return value;
  console.error(`Set ${name}: ${purpose}`);
  process.exit(1);
}

const password = required('WRONGTURN_PASSWORD', 'the password people sign in with');
if (password.length < MIN_PASSWORD) {
  console.error(`WRONGTURN_PASSWORD needs at least ${MIN_PASSWORD} characters: anyone who has it can read every run`);
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString: required('DATABASE_URL', 'where Postgres is, such as postgres://user:password@host:5432/wrongturn'),
  max: 10,
  connectionTimeoutMillis: 10_000,
});
// A connection dropped while idle is replaced on the next query.
pool.on('error', (error) => console.error('Lost a database connection:', error.message));

const db: Database = {
  query: (text, values) => pool.query(text, values),
  async transaction(work) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  },
};

const port = Number(process.env.PORT || 4747);
const server = await createApp({ db, password }).catch((error: Error) => {
  console.error('Could not prepare the database:', error.message || error);
  process.exit(1);
});
// Every address by default, because in a container nothing else can be reached.
server.listen(port, process.env.HOST || undefined, () => console.log(`wrongturn is listening on port ${port}`));

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close(() => void pool.end());
    server.closeIdleConnections();
  });
}
