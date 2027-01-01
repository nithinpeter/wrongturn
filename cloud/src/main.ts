import pg from 'pg';

import { createApp, type SignIn } from './app.js';
import { addressesIn, firebase, forgetIn } from './auth.js';
import type { Database } from './migrate.js';

function stop(why: string): never {
  console.error(why);
  process.exit(1);
}

const required = (name: string, purpose: string): string => process.env[name] || stop(`Set ${name}: ${purpose}`);

const production = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT || 4848);
const publicUrl = (process.env.PUBLIC_URL || (production ? required('PUBLIC_URL', 'where people reach this server, such as https://app.example.com') : `http://localhost:${port}`)).replace(/\/+$/, '');
if (production && !publicUrl.startsWith('https://')) stop('PUBLIC_URL has to start with https://, or anyone on the way could read the sessions');

function signIn(): SignIn {
  if (process.env.DEV_LOGIN === '1') {
    // Anyone could sign in as anyone, so nothing that looks like the real server may start with it.
    if (production || publicUrl.startsWith('https://')) stop('DEV_LOGIN lets anyone in as anyone. Unset it: it is for local work only');
    return 'any address';
  }
  const project = required('FIREBASE_PROJECT_ID', 'the id of the Firebase project');
  const apiKey = required('FIREBASE_API_KEY', 'from the web app in the Firebase project');
  return {
    verify: firebase(project, { addresses: addressesIn(apiKey) }),
    apiKey,
    // Where Firebase has its pages for signing in. On another site than this one, Safari and Firefox let it work only in a popup.
    authDomain: process.env.FIREBASE_AUTH_DOMAIN || `${project}.firebaseapp.com`,
    forget: production ? forgetIn(project) : undefined,
  };
}

const pool = new pg.Pool({
  // Cloud SQL's socket goes in the query: postgres://user:password@/name?host=/cloudsql/project:region:instance
  connectionString: required('DATABASE_URL', 'where Postgres is, such as postgres://user:password@host:5432/wrongturn'),
  max: 10,
  connectionTimeoutMillis: 10_000,
  // One question that never ends would stop everyone who waits for their turn.
  statement_timeout: 60_000,
  lock_timeout: 5_000,
  // The two above are Postgres's own, and it may not be there any more to keep them.
  query_timeout: 65_000,
});
// A connection dropped while idle is replaced on the next query.
pool.on('error', (error) => console.error('Lost a database connection:', error.message));

const db: Database = {
  query: (text, values) => pool.query(text, values),
  async transaction(work) {
    const client = await pool.connect();
    let isBroken = false;
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => (isBroken = true));
      throw error;
    } finally {
      client.release(isBroken);
    }
  },
};

const server = await createApp({
  db,
  signIn: signIn(),
  publicUrl,
  // Google's front end adds the address it was called from. Locally nobody does, and anyone could claim any.
  proxies: production ? 1 : 0,
  audit: (event) => console.log(JSON.stringify({ time: new Date().toISOString(), ...event })),
}).catch((error: Error) => stop(`Could not prepare the database: ${error.message || error}`));
// A request line and headers take no time. Bodies have limits of their own.
server.headersTimeout = 15_000;
server.listen(port, process.env.HOST || undefined, () => console.log(`wrongturn cloud is listening on port ${port}`));

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close(() => void pool.end());
    server.closeIdleConnections();
  });
}
