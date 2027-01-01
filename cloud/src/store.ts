/** People, their sessions, projects, members and keys. The only way to a project is through here. */
import { createHash, randomBytes } from 'node:crypto';

import type { Profile } from './auth.js';
import { HttpError } from './http.js';
import { type Limits, overLimit } from './limits.js';
import { type Connection, type Database, runMigrations } from './migrate.js';

/** Each runs once, in order. Add to the end; never change one that was released. No semicolons in comments. */
const MIGRATIONS = [
  `CREATE TABLE people (
     id serial PRIMARY KEY,
     -- Not unique: a Google and a GitHub account can have the same one unchecked, and are two people here.
     email text NOT NULL,
     email_verified boolean NOT NULL,
     name text NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   );
   CREATE INDEX people_by_address ON people (email) WHERE email_verified;
   -- One person can come in with Google and with GitHub.
   CREATE TABLE logins (
     uid text PRIMARY KEY,
     person_id integer NOT NULL REFERENCES people ON DELETE CASCADE,
     firebase_uid text
   );
   CREATE INDEX logins_by_person ON logins (person_id);
   CREATE TABLE sessions (
     hash text PRIMARY KEY,
     person_id integer NOT NULL REFERENCES people ON DELETE CASCADE,
     expires_at timestamptz NOT NULL
   );
   CREATE INDEX sessions_by_person ON sessions (person_id);
   CREATE TABLE projects (
     id serial PRIMARY KEY,
     -- In addresses. Made up, so that nobody can learn or take a name.
     slug text NOT NULL UNIQUE,
     name text NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   );
   CREATE TABLE members (
     project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
     person_id integer NOT NULL REFERENCES people ON DELETE CASCADE,
     role text NOT NULL CHECK (role IN ('owner', 'member')),
     PRIMARY KEY (project_id, person_id)
   );
   CREATE INDEX members_by_person ON members (person_id);
   -- They go with whoever made them, so that nobody who was removed can let themselves in again.
   CREATE TABLE invites (
     hash text PRIMARY KEY,
     project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
     created_by integer NOT NULL REFERENCES people ON DELETE CASCADE,
     expires_at timestamptz NOT NULL
   );
   CREATE INDEX invites_by_project ON invites (project_id);
   CREATE INDEX invites_by_person ON invites (created_by);
   CREATE TABLE keys (
     id serial PRIMARY KEY,
     project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
     created_by integer NOT NULL REFERENCES people ON DELETE CASCADE,
     -- send: what an agent has, which can add traces and read nothing. check: what CI has.
     kind text NOT NULL CHECK (kind IN ('send', 'check')),
     hash text NOT NULL UNIQUE,
     prefix text NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     last_used_at timestamptz
   );
   CREATE INDEX keys_by_project ON keys (project_id);
   CREATE INDEX keys_by_person ON keys (created_by);
   -- A row for each trace in a batch. The spans of one can come in several.
   CREATE TABLE trace_parts (
     project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
     trace_id text NOT NULL,
     -- Of the data, so that a batch that is sent again is there once.
     hash text NOT NULL,
     conversation text,
     -- On which the conversation began, in UTC.
     day date NOT NULL,
     received_at timestamptz NOT NULL DEFAULT now(),
     -- Text and not jsonb, which refuses the \\u0000 that a tool or a model may return.
     data text NOT NULL,
     bytes integer NOT NULL GENERATED ALWAYS AS (octet_length(data)) STORED,
     PRIMARY KEY (project_id, trace_id, hash)
   );
   CREATE INDEX trace_parts_by_day ON trace_parts (project_id, day);
   CREATE INDEX trace_parts_by_conversation ON trace_parts (project_id, conversation, day) WHERE conversation IS NOT NULL;
   CREATE INDEX trace_parts_by_size ON trace_parts (project_id) INCLUDE (bytes);
   -- The list of a day, made when someone looks, and whether spans came since.
   CREATE TABLE days (
     project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
     day date NOT NULL,
     version integer NOT NULL DEFAULT 1,
     summary text,
     summary_version integer,
     PRIMARY KEY (project_id, day)
   );
   -- What the rules said, as \`wrongturn check\` sent it. No rule runs here.
   CREATE TABLE reports (
     project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
     day date NOT NULL,
     agent text NOT NULL,
     data text NOT NULL,
     checked_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (project_id, day, agent)
   );
   CREATE TABLE cleaning (last timestamptz NOT NULL);
   INSERT INTO cleaning VALUES ('2000-01-01')`,
];

export const migrate = (db: Database): Promise<void> => runMigrations(db, MIGRATIONS);

const SESSION_DAYS = 30;
/** Any number, the same in every copy of the server. */
const NEW_LOGIN_LOCK = 7_709_402;
const CLEANING_HOURS = 6;

export type Role = 'owner' | 'member';
export type KeyKind = 'send' | 'check';

export interface Person {
  id: number;
  email: string;
  name: string;
  firebaseUids: string[];
}
export interface Project {
  id: number;
  slug: string;
  name: string;
}
export interface Member {
  id: number;
  name: string;
  email: string;
  emailVerified: boolean;
  role: Role;
}
export interface Key {
  id: number;
  kind: KeyKind;
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  by: string;
}

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
/** Long enough that nobody guesses one, and a name says what it is for when it turns up in a log. */
const newKey = (kind: KeyKind) => `wt_${kind}_${randomBytes(32).toString('base64url')}`;
/** Without letters that look alike. */
const newSlug = () => [...randomBytes(10)].map((byte) => 'abcdefghjkmnpqrstuvwxyz23456789'[byte % 31]).join('');

export async function rows<T>(db: Connection, text: string, values: unknown[] = []): Promise<T[]> {
  return (await db.query(text, values)).rows as T[];
}

/** Changes to one project wait for each other here. Read what a decision depends on after this. */
export async function lockProject(db: Connection, id: number): Promise<void> {
  if ((await rows(db, 'SELECT 1 FROM projects WHERE id = $1 FOR NO KEY UPDATE', [id])).length === 0) throw new HttpError(404, 'This project is not here any more');
}

/** Whoever also locks a project does this first, so that no two wait for each other. */
async function lockPerson(db: Connection, id: number): Promise<void> {
  if ((await rows(db, 'SELECT 1 FROM people WHERE id = $1 FOR UPDATE', [id])).length === 0) throw new HttpError(401, 'This account was deleted. Sign in again');
}

export class Store {
  readonly db: Database;
  readonly #limits: Limits;

  constructor(db: Database, limits: Limits) {
    [this.db, this.#limits] = [db, limits];
  }

  /**
   * Someone who comes in another way for the first time gets the account they have, when
   * both ways checked the address. Without that, anyone could claim someone else's.
   */
  signIn({ uid, firebaseUid, email, emailVerified, name }: Profile, session: string): Promise<number> {
    return this.db.transaction(async (db) => {
      const known = () => rows<{ id: number }>(db, 'UPDATE logins SET firebase_uid = $2 WHERE uid = $1 RETURNING person_id AS id', [uid, firebaseUid]);
      let [person] = await known();
      if (!person) {
        // Two at once would make two accounts.
        await db.query('SELECT pg_advisory_xact_lock($1)', [NEW_LOGIN_LOCK]);
        [person] = await known();
      }
      if (!person) {
        if (emailVerified) [person] = await rows<{ id: number }>(db, 'SELECT id FROM people WHERE email = $1 AND email_verified ORDER BY id LIMIT 1 FOR KEY SHARE', [email]);
        person ??= (await rows<{ id: number }>(db, 'INSERT INTO people (email, email_verified, name) VALUES ($1, $2, $3) RETURNING id', [email, emailVerified, name]))[0]!;
        await db.query('INSERT INTO logins (uid, person_id, firebase_uid) VALUES ($1, $2, $3)', [uid, person.id, firebaseUid]);
      }
      // What Google or GitHub says now is kept, but no address that was not checked in place of one that was.
      await db.query(
        'UPDATE people SET name = $2, email = CASE WHEN $4 OR NOT email_verified THEN $3 ELSE email END, email_verified = $4 OR email_verified WHERE id = $1',
        [person.id, name, email, emailVerified]
      );
      await db.query(`INSERT INTO sessions (hash, person_id, expires_at) VALUES ($1, $2, now() + $3 * interval '1 day')`, [session, person.id, SESSION_DAYS]);
      return person.id;
    });
  }

  async person(session: string): Promise<Person | undefined> {
    const [found] = await rows<Person>(
      this.db,
      `SELECT p.id, p.email, p.name, ARRAY(SELECT l.firebase_uid FROM logins l WHERE l.person_id = p.id AND l.firebase_uid IS NOT NULL ORDER BY l.uid) AS "firebaseUids"
       FROM sessions s JOIN people p ON p.id = s.person_id WHERE s.hash = $1 AND s.expires_at > now()`,
      [session]
    );
    return found;
  }

  async endSession(session: string): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE hash = $1', [session]);
  }

  async endSessions({ id }: Person): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE person_id = $1', [id]);
  }

  projects({ id }: Person): Promise<Project[]> {
    return rows(this.db, 'SELECT p.id, p.slug, p.name FROM projects p JOIN members m ON m.project_id = p.id WHERE m.person_id = $1 ORDER BY p.name, p.id', [id]);
  }

  async project({ id }: Person, slug: string): Promise<(Project & { role: Role }) | undefined> {
    const [found] = await rows<Project & { role: Role }>(
      this.db,
      'SELECT p.id, p.slug, p.name, m.role FROM projects p JOIN members m ON m.project_id = p.id WHERE p.slug = $1 AND m.person_id = $2',
      [slug, id]
    );
    return found;
  }

  async projectOfKey(key: string, kind: KeyKind): Promise<Project | undefined> {
    const [found] = await rows<Project>(
      this.db,
      'UPDATE keys k SET last_used_at = now() FROM projects p WHERE k.hash = $1 AND k.kind = $2 AND p.id = k.project_id RETURNING p.id, p.slug, p.name',
      [sha256(key), kind]
    );
    return found;
  }

  /** With a key of each kind. */
  createProject(person: Person, name: string): Promise<{ slug: string; keys: Record<KeyKind, string> }> {
    return this.db.transaction(async (db) => {
      await lockPerson(db, person.id);
      if ((await this.#owned(db, person.id)) >= this.#limits.projects) throw overLimit.projects(this.#limits);
      const slug = newSlug();
      const [{ id }] = (await rows<{ id: number }>(db, 'INSERT INTO projects (slug, name) VALUES ($1, $2) RETURNING id', [slug, name])) as [{ id: number }];
      await db.query(`INSERT INTO members (project_id, person_id, role) VALUES ($1, $2, 'owner')`, [id, person.id]);
      return { slug, keys: { send: await this.#addKey(db, id, person.id, 'send'), check: await this.#addKey(db, id, person.id, 'check') } };
    });
  }

  async #owned(db: Connection, person: number): Promise<number> {
    const [owned] = await rows<{ count: number }>(db, `SELECT count(*)::int AS count FROM members WHERE person_id = $1 AND role = 'owner'`, [person]);
    return owned!.count;
  }

  async #addKey(db: Connection, project: number, person: number, kind: KeyKind): Promise<string> {
    const key = newKey(kind);
    await db.query('INSERT INTO keys (project_id, created_by, kind, hash, prefix) VALUES ($1, $2, $3, $4, $5)', [project, person, kind, sha256(key), key.slice(0, kind.length + 8)]);
    return key;
  }

  /** While nobody else changes the project. They may have lost their role since they were let in. */
  #while<T>(person: Person, project: Project, needs: Role, work: (db: Connection) => Promise<T>): Promise<T> {
    return this.db.transaction(async (db) => {
      await db.query('SELECT 1 FROM people WHERE id = $1 FOR KEY SHARE', [person.id]);
      await lockProject(db, project.id);
      const [me] = await rows<{ role: Role }>(db, 'SELECT role FROM members WHERE project_id = $1 AND person_id = $2', [project.id, person.id]);
      if (!me || (needs === 'owner' && me.role !== 'owner')) throw new HttpError(403, 'You cannot do that in this project any more');
      return work(db);
    });
  }

  addKey(person: Person, project: Project, kind: KeyKind): Promise<string> {
    return this.#while(person, project, 'member', async (db) => {
      const [there] = await rows<{ count: number }>(db, 'SELECT count(*)::int AS count FROM keys WHERE project_id = $1', [project.id]);
      if (there!.count >= this.#limits.keys) throw overLimit.keys(this.#limits);
      return this.#addKey(db, project.id, person.id, kind);
    });
  }

  async revokeKey(project: Project, id: number): Promise<void> {
    await this.db.query('DELETE FROM keys WHERE project_id = $1 AND id = $2', [project.id, id]);
  }

  keys(project: Project): Promise<Key[]> {
    return rows(
      this.db,
      `SELECT k.id, k.kind, k.prefix, k.created_at AS "createdAt", k.last_used_at AS "lastUsedAt", p.name AS by
       FROM keys k JOIN people p ON p.id = k.created_by WHERE k.project_id = $1 ORDER BY k.id`,
      [project.id]
    );
  }

  members(project: Project): Promise<Member[]> {
    return rows(
      this.db,
      `SELECT p.id, p.name, p.email, p.email_verified AS "emailVerified", m.role FROM members m JOIN people p ON p.id = m.person_id WHERE m.project_id = $1 ORDER BY p.name, p.id`,
      [project.id]
    );
  }

  async rename(person: Person, project: Project, name: string): Promise<void> {
    await this.#while(person, project, 'owner', (db) => db.query('UPDATE projects SET name = $2 WHERE id = $1', [project.id, name]));
  }

  async deleteProject(person: Person, project: Project): Promise<void> {
    await this.#while(person, project, 'owner', (db) => db.query('DELETE FROM projects WHERE id = $1', [project.id]));
  }

  /** Gives what goes at the end of the invite's address. */
  invite(person: Person, project: Project): Promise<string> {
    return this.#while(person, project, 'owner', async (db) => {
      const [open] = await rows<{ count: number }>(db, 'SELECT count(*)::int AS count FROM invites WHERE project_id = $1 AND expires_at > now()', [project.id]);
      if (open!.count >= this.#limits.invites) throw overLimit.invites(this.#limits);
      const token = randomBytes(24).toString('base64url');
      await db.query(`INSERT INTO invites (hash, project_id, created_by, expires_at) VALUES ($1, $2, $3, now() + $4 * interval '1 day')`, [sha256(token), project.id, person.id, this.#limits.inviteDays]);
      return token;
    });
  }

  async invitedTo(token: string): Promise<Project | undefined> {
    const [found] = await rows<Project>(this.db, 'SELECT p.id, p.slug, p.name FROM invites i JOIN projects p ON p.id = i.project_id WHERE i.hash = $1 AND i.expires_at > now()', [sha256(token)]);
    return found;
  }

  /** Each invite lets one person in. Someone who is in already does not use it up. */
  acceptInvite(person: Person, token: string): Promise<Project | undefined> {
    return this.db.transaction(async (db) => {
      await lockPerson(db, person.id);
      const [found] = await rows<Project>(db, 'SELECT p.id, p.slug, p.name FROM invites i JOIN projects p ON p.id = i.project_id WHERE i.hash = $1 AND i.expires_at > now()', [sha256(token)]);
      if (!found) return undefined;
      await lockProject(db, found.id);
      if ((await rows(db, 'SELECT 1 FROM members WHERE project_id = $1 AND person_id = $2', [found.id, person.id])).length > 0) return found;
      // Of two people at once, one gets the row.
      if ((await rows(db, 'DELETE FROM invites WHERE hash = $1 RETURNING 1', [sha256(token)])).length === 0) return undefined;
      await db.query(`INSERT INTO members (project_id, person_id, role) VALUES ($1, $2, 'member')`, [found.id, person.id]);
      return found;
    });
  }

  /** With the keys and invites they made. The last owner stays. */
  async removeMember(person: Person, project: Project, id: number): Promise<void> {
    await this.#while(person, project, person.id === id ? 'member' : 'owner', async (db) => {
      const owners = await rows<{ id: number }>(db, `SELECT person_id AS id FROM members WHERE project_id = $1 AND role = 'owner'`, [project.id]);
      if (owners.length === 1 && owners[0]!.id === id) throw new HttpError(409, 'The only owner cannot leave. Make someone else an owner first, or delete the project');
      await db.query('DELETE FROM members WHERE project_id = $1 AND person_id = $2', [project.id, id]);
      await db.query('DELETE FROM keys WHERE project_id = $1 AND created_by = $2', [project.id, id]);
      await db.query('DELETE FROM invites WHERE project_id = $1 AND created_by = $2', [project.id, id]);
    });
  }

  async makeOwner(person: Person, project: Project, id: number): Promise<void> {
    await this.#while(person, project, 'owner', (db) => db.query(`UPDATE members SET role = 'owner' WHERE project_id = $1 AND person_id = $2`, [project.id, id]));
  }

  /** With the projects nobody else is in. Refused while others are in a project that only they own. */
  deleteAccount(person: Person): Promise<void> {
    return this.db.transaction(async (db) => {
      await lockPerson(db, person.id);
      await db.query('SELECT 1 FROM projects WHERE id IN (SELECT project_id FROM members WHERE person_id = $1) ORDER BY id FOR UPDATE', [person.id]);
      const mine = await rows<{ id: number; name: string; members: number; owners: number }>(
        db,
        `SELECT p.id, p.name, count(*)::int AS members, count(*) FILTER (WHERE m.role = 'owner')::int AS owners
         FROM members me JOIN projects p ON p.id = me.project_id JOIN members m ON m.project_id = p.id WHERE me.person_id = $1 AND me.role = 'owner' GROUP BY p.id`,
        [person.id]
      );
      const stuck = mine.find(({ members, owners }) => members > 1 && owners === 1);
      if (stuck) throw new HttpError(409, `You are the only owner of ${stuck.name}, and others are in it. Make one of them an owner first, or delete it`);
      await db.query('DELETE FROM projects WHERE id = ANY($1)', [mine.filter(({ members }) => members === 1).map(({ id }) => id)]);
      await db.query('DELETE FROM people WHERE id = $1', [person.id]);
    });
  }

  /** Deletes what is too old, in one copy of the server and at most every few hours. */
  async clean(): Promise<void> {
    await this.db.transaction(async (db) => {
      if ((await rows(db, `UPDATE cleaning SET last = now() WHERE last < now() - $1 * interval '1 hour' RETURNING 1`, [CLEANING_HOURS])).length === 0) return;
      for (const table of ['trace_parts', 'days', 'reports']) await db.query(`DELETE FROM ${table} WHERE day < (now() AT TIME ZONE 'UTC')::date - $1::int`, [this.#limits.keepDays]);
      await db.query('DELETE FROM sessions WHERE expires_at < now()');
      await db.query('DELETE FROM invites WHERE expires_at < now()');
    });
  }
}
