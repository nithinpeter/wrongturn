/** The database: its tables, and every query the server makes. */
import { covers, listed, type ListedRun, type SavedRun } from 'wrongturn/viewer';

/** What `pg` and the in-process Postgres of the tests have in common. */
export interface Connection {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export interface Database extends Connection {
  /** Runs `work` on one connection, in a transaction. */
  transaction<T>(work: (connection: Connection) => Promise<T>): Promise<T>;
}

export interface ApiKey {
  id: number;
  name: string;
  /** Its first characters, to tell keys apart. The key itself is not kept. */
  prefix: string;
  /** Can fetch runs to compare with, besides sending them. */
  canRead: boolean;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export interface Member {
  email: string;
  manages: boolean;
}

export interface Activity {
  at: Date;
  who: string;
  project: string | null;
  what: string;
}

export type Access = 'view' | 'manage';

export interface Project {
  name: string;
  runs: number;
  latest: Date | null;
}

/** Each runs once, in order. Add to the end; never change one that was released. */
const MIGRATIONS = [
  `CREATE TABLE settings (name text PRIMARY KEY, value text NOT NULL);
   CREATE TABLE projects (
     id serial PRIMARY KEY,
     name text NOT NULL UNIQUE,
     created_at timestamptz NOT NULL DEFAULT now()
   );
   CREATE TABLE api_keys (
     id serial PRIMARY KEY,
     project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
     name text NOT NULL,
     hash text NOT NULL UNIQUE,
     prefix text NOT NULL,
     can_read boolean NOT NULL DEFAULT false,
     created_at timestamptz NOT NULL DEFAULT now(),
     last_used_at timestamptz
   );
   -- Text and not jsonb, which refuses the \\u0000 that a tool or a model may return.
   CREATE TABLE runs (
     project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
     id text NOT NULL,
     started_at timestamptz NOT NULL,
     branch text,
     summary text NOT NULL,
     data text NOT NULL,
     PRIMARY KEY (project_id, id)
   );
   CREATE INDEX runs_by_time ON runs (project_id, started_at DESC);
   -- email is an address, or @company.com for everyone there.
   CREATE TABLE members (
     project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
     email text NOT NULL,
     manages boolean NOT NULL DEFAULT false,
     PRIMARY KEY (project_id, email)
   );
   -- The project by name, because it may be gone by the time someone reads this.
   CREATE TABLE activity (
     id serial PRIMARY KEY,
     at timestamptz NOT NULL DEFAULT now(),
     who text NOT NULL,
     project text,
     what text NOT NULL
   );`,
];

/** Any number, the same in every copy of the server. */
const MIGRATION_LOCK = 7_709_401;

export async function migrate(db: Database): Promise<void> {
  await db.transaction(async (connection) => {
    // Copies that start together take turns.
    await connection.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
    await connection.query('CREATE TABLE IF NOT EXISTS migrations (version integer PRIMARY KEY)');
    const { rows } = await connection.query('SELECT coalesce(max(version), 0) AS version FROM migrations');
    const { version } = rows[0] as { version: number };

    for (const [index, sql] of MIGRATIONS.entries()) {
      if (index < version) continue;
      for (const statement of sql.split(';').filter((part) => part.trim() !== '')) {
        await connection.query(statement);
      }
      await connection.query('INSERT INTO migrations VALUES ($1)', [index + 1]);
    }
  });
}

/** The entries that mean `maya@acme.com`: the address, and `@acme.com`. */
function namesOf(email: string): string[] {
  return [email, email.slice(email.lastIndexOf('@'))];
}

export class Store {
  readonly #db: Connection;

  constructor(db: Connection) {
    this.#db = db;
  }

  async #rows<T>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await this.#db.query(text, values)).rows as T[];
  }

  /** The value kept under `name`, or `value` once it is kept there. */
  async setting(name: string, value: string): Promise<string> {
    await this.#rows('INSERT INTO settings VALUES ($1, $2) ON CONFLICT DO NOTHING', [name, value]);
    const [row] = await this.#rows<{ value: string }>('SELECT value FROM settings WHERE name = $1', [name]);
    return row!.value;
  }

  /** All of them, or those that `email` is a member of. */
  projects(email?: string): Promise<Project[]> {
    return this.#rows(
      `SELECT p.name, count(r.id)::int AS runs, max(r.started_at) AS latest
       FROM projects p LEFT JOIN runs r ON r.project_id = p.id
       WHERE $1::text[] IS NULL OR EXISTS (SELECT 1 FROM members m WHERE m.project_id = p.id AND m.email = ANY($1))
       GROUP BY p.id ORDER BY max(r.started_at) DESC NULLS LAST, p.name`,
      [email === undefined ? null : namesOf(email)]
    );
  }

  /** Whether the address, or everyone at its company, is a member of any project. */
  async isMember(email: string): Promise<boolean> {
    return (await this.#rows('SELECT 1 FROM members WHERE email = ANY($1) LIMIT 1', [namesOf(email)])).length > 0;
  }

  async access(project: number, email: string): Promise<Access | undefined> {
    const rows = await this.#rows<Member>('SELECT email, manages FROM members WHERE project_id = $1 AND email = ANY($2)', [
      project,
      namesOf(email),
    ]);
    if (rows.length === 0) return undefined;
    return rows.some(({ manages }) => manages) ? 'manage' : 'view';
  }

  members(project: number): Promise<Member[]> {
    return this.#rows('SELECT email, manages FROM members WHERE project_id = $1 ORDER BY email', [project]);
  }

  async setMember(project: number, email: string, manages: boolean): Promise<void> {
    await this.#rows(
      'INSERT INTO members VALUES ($1, $2, $3) ON CONFLICT (project_id, email) DO UPDATE SET manages = excluded.manages',
      [project, email, manages]
    );
  }

  async removeMember(project: number, email: string): Promise<void> {
    await this.#rows('DELETE FROM members WHERE project_id = $1 AND email = $2', [project, email]);
  }

  async note(who: string, project: string | null, what: string): Promise<void> {
    await this.#rows('INSERT INTO activity (who, project, what) VALUES ($1, $2, $3)', [who, project, what]);
  }

  activity(limit: number): Promise<Activity[]> {
    return this.#rows('SELECT at, who, project, what FROM activity ORDER BY id DESC LIMIT $1', [limit]);
  }

  /** False when the name is taken. */
  async createProject(name: string): Promise<boolean> {
    const rows = await this.#rows('INSERT INTO projects (name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id', [name]);
    return rows.length > 0;
  }

  async projectId(name: string): Promise<number | undefined> {
    const [row] = await this.#rows<{ id: number }>('SELECT id FROM projects WHERE name = $1', [name]);
    return row?.id;
  }

  /** With its runs and keys. */
  async deleteProject(project: number): Promise<void> {
    await this.#rows('DELETE FROM projects WHERE id = $1', [project]);
  }

  keys(project: number): Promise<ApiKey[]> {
    return this.#rows(
      `SELECT id, name, prefix, can_read AS "canRead", created_at AS "createdAt", last_used_at AS "lastUsedAt"
       FROM api_keys WHERE project_id = $1 ORDER BY id`,
      [project]
    );
  }

  async addKey(project: number, key: { name: string; hash: string; prefix: string; canRead: boolean }): Promise<void> {
    await this.#rows('INSERT INTO api_keys (project_id, name, hash, prefix, can_read) VALUES ($1, $2, $3, $4, $5)', [
      project,
      key.name,
      key.hash,
      key.prefix,
      key.canRead,
    ]);
  }

  async deleteKey(project: number, id: number): Promise<void> {
    await this.#rows('DELETE FROM api_keys WHERE project_id = $1 AND id = $2', [project, id]);
  }

  /** The project a key belongs to. */
  async projectOfKey(hash: string): Promise<{ id: number; name: string; canRead: boolean } | undefined> {
    const [row] = await this.#rows<{ id: number; name: string; canRead: boolean }>(
      `UPDATE api_keys k SET last_used_at = now() FROM projects p
       WHERE k.hash = $1 AND p.id = k.project_id RETURNING p.id, p.name, k.can_read AS "canRead"`,
      [hash]
    );
    return row;
  }

  /** Sending a run again replaces it. */
  async saveRun(project: number, run: SavedRun): Promise<void> {
    const { version: _version, ...summary } = listed(run) as ListedRun & { version?: number };
    await this.#rows(
      `INSERT INTO runs (project_id, id, started_at, branch, summary, data) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (project_id, id)
       DO UPDATE SET started_at = excluded.started_at, branch = excluded.branch, summary = excluded.summary, data = excluded.data`,
      [project, run.id, new Date(run.startedAt).toISOString(), run.git?.branch ?? null, JSON.stringify(summary), JSON.stringify(run)]
    );
  }

  async runs(project: number, limit: number): Promise<{ runs: ListedRun[]; more: boolean }> {
    const rows = await this.#rows<{ summary: string }>(
      'SELECT summary FROM runs WHERE project_id = $1 ORDER BY started_at DESC, id DESC LIMIT $2',
      [project, limit + 1]
    );
    return {
      runs: rows.slice(0, limit).map(({ summary }) => JSON.parse(summary) as ListedRun),
      more: rows.length > limit,
    };
  }

  async run(project: number, id: string): Promise<SavedRun | undefined> {
    const [row] = await this.#rows<{ data: string }>('SELECT data FROM runs WHERE project_id = $1 AND id = $2', [
      project,
      id,
    ]);
    return row && (JSON.parse(row.data) as SavedRun);
  }
  /** The newest run of a branch that has all these evals on this model, over all their cases. */
  async baseline(project: number, branch: string, evals: string[], model: string): Promise<SavedRun | undefined> {
    const rows = await this.#rows<{ id: string }>(
      'SELECT id FROM runs WHERE project_id = $1 AND branch = $2 ORDER BY started_at DESC, id DESC LIMIT 50',
      [project, branch]
    );
    // One at a time: they are large, and the first is nearly always the one.
    for (const { id } of rows) {
      const run = await this.run(project, id);
      if (run && covers(run, evals, model)) return run;
    }
    return undefined;
  }

  async deleteRun(project: number, id: string): Promise<boolean> {
    return (await this.#rows('DELETE FROM runs WHERE project_id = $1 AND id = $2 RETURNING id', [project, id])).length > 0;
  }

  async deleteOlderThan(days: number): Promise<number> {
    const rows = await this.#rows(`DELETE FROM runs WHERE started_at < now() - $1 * interval '1 day' RETURNING id`, [days]);
    return rows.length;
  }
}
