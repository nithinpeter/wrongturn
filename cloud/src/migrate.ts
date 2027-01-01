/** Brings a database up to date. */
import { createHash } from 'node:crypto';

/** What `pg` and the in-process Postgres of the tests have in common. */
export interface Connection {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export interface Database extends Connection {
  /** Runs `work` on one connection, in a transaction. */
  transaction<T>(work: (connection: Connection) => Promise<T>): Promise<T>;
}

/** Any number, the same in every copy of the server. */
const MIGRATION_LOCK = 7_709_401;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
export const hashesOf = (migrations: readonly string[]): string[] => migrations.map(sha256);

/** Brings the tables up to date, or throws: a server on tables it does not know would fail on every page. */
export async function runMigrations(db: Database, migrations: readonly string[]): Promise<void> {
  const hashes = hashesOf(migrations);
  await db.transaction(async (connection) => {
    // Copies that start together take turns.
    await connection.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
    await connection.query('CREATE TABLE IF NOT EXISTS migrations (version integer PRIMARY KEY, hash text)');
    const done = (await connection.query('SELECT version, hash FROM migrations ORDER BY version')).rows as {
      version: number;
      hash: string | null;
    }[];
    if (done.some(({ hash }, index) => hash !== hashes[index])) {
      throw new Error('The database was made by another version of this server, and this one cannot read it. Start that version, or start with an empty database');
    }

    for (const [index, sql] of migrations.entries()) {
      if (index < done.length) continue;
      for (const statement of sql.split(';').filter((part) => part.trim() !== '')) {
        await connection.query(statement);
      }
      await connection.query('INSERT INTO migrations VALUES ($1, $2)', [index + 1, hashes[index]]);
    }
  });
}
