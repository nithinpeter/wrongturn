/** The database: its tables, and every query the server makes. */
import { createHash } from 'node:crypto';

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
  /** Its runs are what others are compared with. */
  makesBaselines: boolean;
  expiresAt: Date | null;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export interface Member {
  /** `maya@acme.com`, `@acme.com` or `group:evals`. */
  name: string;
  manages: boolean;
}

export interface Activity {
  at: Date;
  who: string;
  project: string | null;
  what: string;
}

export interface Session {
  id: number;
  who: string;
  createdAt: Date;
  expiresAt: Date;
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
     makes_baselines boolean NOT NULL DEFAULT false,
     expires_at timestamptz,
     created_at timestamptz NOT NULL DEFAULT now(),
     last_used_at timestamptz
   );
   -- Text and not jsonb, which refuses the \\u0000 that a tool or a model may return.
   CREATE TABLE runs (
     project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
     id text NOT NULL,
     started_at timestamptz NOT NULL,
     received_at timestamptz NOT NULL DEFAULT now(),
     branch text,
     -- There were uncommitted changes, so it is not what the branch does.
     dirty boolean NOT NULL,
     -- Sent with a key that makes baselines.
     baseline boolean NOT NULL DEFAULT false,
     summary text NOT NULL,
     data text NOT NULL,
     PRIMARY KEY (project_id, id)
   );
   CREATE INDEX runs_by_time ON runs (project_id, started_at DESC);
   -- name is an address, @company.com for everyone there, or group:name.
   CREATE TABLE members (
     project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
     name text NOT NULL,
     manages boolean NOT NULL DEFAULT false,
     PRIMARY KEY (project_id, name)
   );
   CREATE TABLE sessions (
     id serial PRIMARY KEY,
     hash text NOT NULL UNIQUE,
     who text NOT NULL,
     names text[] NOT NULL,
     -- Of the password it was made with, so that changing the password ends it.
     password_mark text,
     created_at timestamptz NOT NULL DEFAULT now(),
     expires_at timestamptz NOT NULL
   );
   -- The project by name, because it may be gone by the time someone reads this.
   CREATE TABLE activity (
     id serial PRIMARY KEY,
     at timestamptz NOT NULL DEFAULT now(),
     who text NOT NULL,
     project text,
     what text NOT NULL
   );`,
  // 0.5.1. Kept when old runs are deleted.
  'ALTER TABLE runs ADD COLUMN kept boolean NOT NULL DEFAULT false',
];

/** Any number, the same in every copy of the server. */
const MIGRATION_LOCK = 7_709_401;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** So that a change to one that is out in the world is noticed, here and in the tests. */
export const MIGRATION_HASHES = MIGRATIONS.map(sha256);

/** Brings the tables up to date, or throws: a server on tables it does not know would fail on every page. */
export async function migrate(db: Database, upTo = MIGRATIONS.length): Promise<void> {
  await db.transaction(async (connection) => {
    // Copies that start together take turns.
    await connection.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
    await connection.query('CREATE TABLE IF NOT EXISTS migrations (version integer PRIMARY KEY)');
    await connection.query('ALTER TABLE migrations ADD COLUMN IF NOT EXISTS hash text');
    const done = (await connection.query('SELECT version, hash FROM migrations ORDER BY version')).rows as {
      version: number;
      hash: string | null;
    }[];
    if (done.length > MIGRATIONS.length) {
      throw new Error('The database was made by a newer version of this server. Start that version, or restore a backup from before it');
    }
    if (done.some(({ hash }, index) => hash !== MIGRATION_HASHES[index])) {
      throw new Error('The database was made by a version of this server that was never released. Start with an empty database');
    }

    for (const [index, sql] of MIGRATIONS.entries()) {
      if (index < done.length || index >= upTo) continue;
      for (const statement of sql.split(';').filter((part) => part.trim() !== '')) {
        await connection.query(statement);
      }
      await connection.query('INSERT INTO migrations VALUES ($1, $2)', [index + 1, MIGRATION_HASHES[index]]);
    }
  });
}

const DAY = `interval '1 day'`;
/** Of one list. A page with more than this takes too long to load, and too much memory to make. */
const MAX_LIST_CHARACTERS = 20_000_000;
/** What the list needs of one run. A normal one is a few thousand. */
const MAX_SUMMARY_CHARACTERS = 100_000;

export interface KeyedProject {
  id: number;
  name: string;
  /** The key's name. */
  key: string;
  canRead: boolean;
  makesBaselines: boolean;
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

  /** All of them, or those that someone with these names is a member of. */
  projects(names?: string[]): Promise<Project[]> {
    return this.#rows(
      `SELECT p.name, count(r.id)::int AS runs, max(r.started_at) AS latest
       FROM projects p LEFT JOIN runs r ON r.project_id = p.id
       WHERE $1::text[] IS NULL OR EXISTS (SELECT 1 FROM members m WHERE m.project_id = p.id AND m.name = ANY($1))
       GROUP BY p.id ORDER BY max(r.started_at) DESC NULLS LAST, p.name`,
      [names ?? null]
    );
  }

  async isMember(names: string[]): Promise<boolean> {
    return (await this.#rows('SELECT 1 FROM members WHERE name = ANY($1) LIMIT 1', [names])).length > 0;
  }

  async access(project: number, names: string[]): Promise<Access | undefined> {
    const rows = await this.#rows<Member>('SELECT name, manages FROM members WHERE project_id = $1 AND name = ANY($2)', [
      project,
      names,
    ]);
    if (rows.length === 0) return undefined;
    return rows.some(({ manages }) => manages) ? 'manage' : 'view';
  }

  members(project: number): Promise<Member[]> {
    return this.#rows('SELECT name, manages FROM members WHERE project_id = $1 ORDER BY name', [project]);
  }

  async setMember(project: number, name: string, manages: boolean): Promise<void> {
    await this.#rows(
      'INSERT INTO members VALUES ($1, $2, $3) ON CONFLICT (project_id, name) DO UPDATE SET manages = excluded.manages',
      [project, name, manages]
    );
  }

  async removeMember(project: number, name: string): Promise<void> {
    await this.#rows('DELETE FROM members WHERE project_id = $1 AND name = $2', [project, name]);
  }

  async addSession(session: { hash: string; who: string; names: string[]; mark: string | null; hours: number }): Promise<void> {
    await this.#rows(`DELETE FROM sessions WHERE expires_at < now()`);
    await this.#rows(
      `INSERT INTO sessions (hash, who, names, password_mark, expires_at) VALUES ($1, $2, $3, $4, now() + $5 * interval '1 hour')`,
      [session.hash, session.who, session.names, session.mark, session.hours]
    );
  }

  async session(hash: string): Promise<{ who: string; names: string[]; mark: string | null } | undefined> {
    const [row] = await this.#rows<{ who: string; names: string[]; mark: string | null }>(
      'SELECT who, names, password_mark AS mark FROM sessions WHERE hash = $1 AND expires_at > now()',
      [hash]
    );
    return row;
  }

  sessions(): Promise<Session[]> {
    return this.#rows(
      `SELECT id, who, created_at AS "createdAt", expires_at AS "expiresAt" FROM sessions
       WHERE expires_at > now() ORDER BY id DESC LIMIT 500`
    );
  }

  async endSession(hash: string): Promise<void> {
    await this.#rows('DELETE FROM sessions WHERE hash = $1', [hash]);
  }

  /** Every session of the same person as this one. Returns who that is. */
  async endSessionsLike(id: number): Promise<string | undefined> {
    const [row] = await this.#rows<{ who: string }>(
      'DELETE FROM sessions WHERE who = (SELECT who FROM sessions WHERE id = $1) RETURNING who',
      [id]
    );
    return row?.who;
  }

  async note(who: string, project: string | null, what: string): Promise<void> {
    // Once an hour is enough of the same, or anyone with a key could push everything else off the page.
    await this.#rows(
      `INSERT INTO activity (who, project, what) SELECT $1::text, $2::text, $3::text WHERE NOT EXISTS (
         SELECT 1 FROM activity WHERE who = $1 AND project IS NOT DISTINCT FROM $2 AND what = $3
           AND what LIKE 'was refused%' AND at > now() - interval '1 hour'
       )`,
      [who, project, what]
    );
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
      `SELECT id, name, prefix, can_read AS "canRead", makes_baselines AS "makesBaselines", expires_at AS "expiresAt", created_at AS "createdAt", last_used_at AS "lastUsedAt"
       FROM api_keys WHERE project_id = $1 ORDER BY id`,
      [project]
    );
  }

  async addKey(
    project: number,
    key: { name: string; hash: string; prefix: string; canRead: boolean; makesBaselines: boolean; days?: number }
  ): Promise<void> {
    await this.#rows(
      `INSERT INTO api_keys (project_id, name, hash, prefix, can_read, makes_baselines, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, now() + $7::int * ${DAY})`,
      [project, key.name, key.hash, key.prefix, key.canRead, key.makesBaselines, key.days ?? null]
    );
  }

  async deleteKey(project: number, id: number): Promise<void> {
    await this.#rows('DELETE FROM api_keys WHERE project_id = $1 AND id = $2', [project, id]);
  }

  /** The project a key belongs to, unless the key has expired. */
  async projectOfKey(hash: string): Promise<KeyedProject | undefined> {
    const [row] = await this.#rows<KeyedProject>(
      `UPDATE api_keys k SET last_used_at = now() FROM projects p
       WHERE k.hash = $1 AND p.id = k.project_id AND (k.expires_at IS NULL OR k.expires_at > now())
       RETURNING p.id, p.name, k.name AS key, k.can_read AS "canRead", k.makes_baselines AS "makesBaselines"`,
      [hash]
    );
    return row;
  }

  /** A run never changes: sending the same one again is fine, and another with its id is refused. */
  async addRun(project: number, run: SavedRun, key: Pick<KeyedProject, 'key' | 'makesBaselines'>): Promise<'added' | 'there' | 'differs' | 'too large'> {
    const { version: _version, ...info } = listed(run) as ListedRun & { version?: number };
    const evals = info.evals.map((one) => ({ ...one, summary: { ...one.summary, errors: [], flips: [], unjudged: [] } }));
    const summary = JSON.stringify({ ...info, by: info.by ?? `key ${key.key}`, evals });
    if (summary.length > MAX_SUMMARY_CHARACTERS) return 'too large';

    const data = JSON.stringify(run);
    const added = await this.#rows(
      `INSERT INTO runs (project_id, id, started_at, branch, baseline, summary, data, dirty)
       VALUES ($1, $2, least($3::timestamptz, now()), $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING RETURNING id`,
      [project, run.id, new Date(run.startedAt).toISOString(), run.git?.branch ?? null, key.makesBaselines, summary, data, run.git?.dirty ?? false]
    );
    if (added.length > 0) return 'added';
    const [same] = await this.#rows('SELECT 1 FROM runs WHERE project_id = $1 AND id = $2 AND data = $3', [project, run.id, data]);
    return same ? 'there' : 'differs';
  }

  async runs(project: number, limit: number): Promise<{ runs: ListedRun[]; more: boolean }> {
    const rows = await this.#rows<{ summary: string; total: number }>(
      `SELECT summary, total::int FROM (
         SELECT summary, started_at, id, sum(length(summary)) OVER (ORDER BY started_at DESC, id DESC) AS total
         FROM (SELECT summary, started_at, id FROM runs WHERE project_id = $1 ORDER BY started_at DESC, id DESC LIMIT $2) latest
       ) sized WHERE total <= $3 ORDER BY started_at DESC, id DESC`,
      [project, limit, MAX_LIST_CHARACTERS]
    );
    const [{ count }] = (await this.#rows<{ count: number }>('SELECT count(*)::int AS count FROM runs WHERE project_id = $1', [project])) as [{ count: number }];
    return { runs: rows.map(({ summary }) => JSON.parse(summary) as ListedRun), more: count > rows.length };
  }

  async run(project: number, id: string): Promise<SavedRun | undefined> {
    const [row] = await this.#rows<{ data: string }>('SELECT data FROM runs WHERE project_id = $1 AND id = $2', [
      project,
      id,
    ]);
    return row && (JSON.parse(row.data) as SavedRun);
  }

  /**
   * The newest run of a branch that has all these evals on this model, over all
   * their cases, from code that was committed.
   * Once the project has a key that makes baselines, only runs sent with one count.
   */
  async baseline(project: number, branch: string, evals: string[], model: string): Promise<SavedRun | undefined> {
    const rows = await this.#rows<{ id: string }>(
      `SELECT id FROM runs r WHERE project_id = $1 AND branch = $2 AND NOT dirty AND (
         baseline OR NOT EXISTS (SELECT 1 FROM api_keys WHERE project_id = $1 AND makes_baselines)
           AND NOT EXISTS (SELECT 1 FROM runs WHERE project_id = $1 AND baseline)
       ) ORDER BY started_at DESC, id DESC LIMIT 50`,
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

  /** Keeps a run however old it gets, or stops keeping it. False when there is no such run. */
  async keepRun(project: number, id: string, kept: boolean): Promise<boolean> {
    return (await this.#rows('UPDATE runs SET kept = $3 WHERE project_id = $1 AND id = $2 RETURNING id', [project, id, kept])).length > 0;
  }

  async keptRuns(project: number): Promise<string[]> {
    return (await this.#rows<{ id: string }>('SELECT id FROM runs WHERE project_id = $1 AND kept ORDER BY id DESC', [project])).map(({ id }) => id);
  }

  /** By when they arrived: that is the server's own clock. */
  async deleteOlderThan(days: number): Promise<number> {
    const rows = await this.#rows(`DELETE FROM runs WHERE NOT kept AND received_at < now() - $1::int * ${DAY} RETURNING id`, [days]);
    return rows.length;
  }
}
