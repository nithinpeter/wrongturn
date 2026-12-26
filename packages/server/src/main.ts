import pg from 'pg';

import { createApp } from './app.js';
import { type Database, Store } from './db.js';
import type { SsoSettings } from './sso.js';

const MIN_PASSWORD = 12;
const CLEANING_MS = 6 * 60 * 60 * 1000;

function required(name: string, purpose: string): string {
  const value = process.env[name];
  if (value) return value;
  console.error(`Set ${name}: ${purpose}`);
  process.exit(1);
}

const list = (name: string) =>
  (process.env[name] ?? '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);

function wholeNumber(name: string): number | undefined {
  if (!process.env[name]) return undefined;
  const value = Number(process.env[name]);
  if (Number.isInteger(value) && value > 0) return value;
  console.error(`${name} needs a whole number above 0`);
  process.exit(1);
}

function ssoSettings(): SsoSettings | undefined {
  if (!process.env.OIDC_ISSUER) return undefined;
  return {
    issuer: process.env.OIDC_ISSUER,
    clientId: required('OIDC_CLIENT_ID', 'from the application you registered with your provider'),
    clientSecret: required('OIDC_CLIENT_SECRET', 'from the application you registered with your provider'),
    scopes: list('OIDC_SCOPES'),
    groupsClaim: process.env.OIDC_GROUPS_CLAIM || undefined,
    publicUrl: required('PUBLIC_URL', 'where people reach this server, such as https://evals.example.com').replace(/\/+$/, ''),
  };
}

const sso = ssoSettings();
const password = sso ? process.env.WRONGTURN_PASSWORD || undefined : required('WRONGTURN_PASSWORD', 'what people sign in with');
if (password !== undefined && password.length < MIN_PASSWORD) {
  console.error(`WRONGTURN_PASSWORD needs at least ${MIN_PASSWORD} characters: anyone who has it can read every run`);
  process.exit(1);
}

const keepDays = wholeNumber('KEEP_RUNS_DAYS');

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
const server = await createApp({
  db,
  password,
  sso,
  admins: list('WRONGTURN_ADMINS'),
  domains: list('WRONGTURN_DOMAINS'),
  proxies: wholeNumber('TRUSTED_PROXIES') ?? 0,
  audit: (event) => console.log(JSON.stringify({ time: new Date().toISOString(), ...event })),
}).catch((error: Error) => {
  console.error('Could not prepare the database:', error.message || error);
  process.exit(1);
});
// Every address by default, because in a container nothing else can be reached.
server.listen(port, process.env.HOST || undefined, () => console.log(`wrongturn is listening on port ${port}`));

async function deleteOld(days: number): Promise<void> {
  try {
    const deleted = await new Store(db).deleteOlderThan(days);
    if (deleted > 0) console.log(`Deleted ${deleted} runs older than ${days} days`);
  } catch (error) {
    console.error('Could not delete old runs:', error instanceof Error ? error.message : error);
  }
}
if (keepDays !== undefined) {
  void deleteOld(keepDays);
  setInterval(() => void deleteOld(keepDays), CLEANING_MS).unref();
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close(() => void pool.end());
    server.closeIdleConnections();
  });
}
