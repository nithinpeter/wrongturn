/**
 * What the agents of one project did, and what the rules said about it. Spans
 * are kept as they came, and put together into conversations when someone looks.
 */
import type { IncomingMessage } from 'node:http';

import { type AgentSpan, type CaseResult, conversationOf, type EvalResult, readProtobuf, resultsOf, spansOf } from 'wrongturn/spans';
import { z } from 'zod';

import { HttpError, unpack } from './http.js';
import { type Limits, overLimit } from './limits.js';
import type { Connection, Database } from './migrate.js';
import { lockProject, rows, sha256 } from './store.js';

/** In one request. The libraries send 512 unless told otherwise. */
const MAX_SPANS = 5000;
/** A real one has 32 characters. */
const TRACE_ID = /^[\w-]{1,100}$/;
/** Of one day. More than this takes too long to put together, and too much memory. */
const MAX_DAY_BYTES = 30_000_000;
/** In the list of a day. */
const MAX_LINES = 2000;
/** For putting days together in one request. What is left waits for the next. */
const REMAKE_MS = 4000;

/** Postgres refuses \u0000. */
const line = (longest: number) => z.string().max(longest).transform((text) => text.replaceAll('\u0000', ''));
const REPORTS = z.object({
  day: z.iso.date(),
  agents: z.array(z.object({
    agent: line(100),
    conversations: z.int().min(0),
    rules: z.array(z.object({
      name: line(300),
      kind: z.enum(['check', 'judge']),
      held: z.boolean(),
      applied: z.int().min(0),
      broke: z.int().min(0),
      atLeast: z.number().min(0).max(1).optional(),
      note: line(2000),
      broken: z.array(z.object({ traceId: z.string().regex(TRACE_ID), reason: line(2000) })).max(500),
    })).max(200),
  })).max(50),
});
export type Reports = z.infer<typeof REPORTS>;
export type AgentReport = Reports['agents'][number];
export type RuleReport = AgentReport['rules'][number];

export async function unpackReports(sent: Buffer): Promise<Reports> {
  const plain = await unpack(sent, undefined, true);
  try {
    return REPORTS.parse(JSON.parse(plain.toString('utf8')));
  } catch {
    throw new HttpError(400, 'That is not a report of `wrongturn check`. Is it the latest version?');
  }
}

/** Whether a request brings OTLP as JSON. If not, it is protobuf. */
export function bringsJson(request: IncomingMessage): boolean {
  const type = request.headers['content-type']?.split(';')[0]?.trim();
  if (type !== 'application/json' && type !== 'application/x-protobuf') throw new HttpError(415, 'Send OTLP as application/x-protobuf or application/json');
  return type === 'application/json';
}

export async function unpackSpans(sent: Buffer, encoding: string | undefined, isJson: boolean): Promise<AgentSpan[]> {
  const plain = await unpack(sent, encoding, isJson);
  let spans: AgentSpan[];
  try {
    spans = spansOf(isJson ? JSON.parse(plain.toString('utf8')) : readProtobuf(plain));
  } catch {
    throw new HttpError(400, 'That is not a request of OTLP with traces');
  }
  // They go into addresses.
  if (spans.some(({ traceId }) => !TRACE_ID.test(traceId))) throw new HttpError(400, 'It has a trace with an id that is not one');
  if (spans.length > MAX_SPANS) throw new HttpError(413, `Send at most ${MAX_SPANS} spans at once`);
  return spans;
}

/** A conversation in the list of its day. */
export interface Line {
  agent: string;
  title: string;
  traceId: string;
  /** Messages of the user. */
  messages: number;
  calls: number;
  ms: number;
  failed: boolean;
}

export interface Day {
  day: string;
  /** Undefined while it waits to be put together. */
  lines?: Line[];
  /** How many of each agent are not in `lines`, because there were too many. */
  left?: Record<string, number>;
  warnings: string[];
  reports: (AgentReport & { checkedAt: Date })[];
}

/** What the user said first. The id of a case has a number behind it when others began the same way. */
export function titleOf({ id, input }: CaseResult): string {
  const text = String([input].flat()[0] ?? id).replace(/\s+/g, ' ').trim();
  return text.length > 80 ? `${text.slice(0, 79)}…` : text || id;
}

const linesOf = (results: EvalResult[]): Line[] => results.flatMap(({ name, cases }) => cases.map((one) => ({ one, name })).map(({ name, one: { input, traceId, runs: [run], ...rest } }) => ({
  agent: name,
  title: titleOf({ input, traceId, runs: [], ...rest }),
  traceId: traceId!,
  messages: Array.isArray(input) ? input.length : 1,
  calls: run?.trace?.calls?.length ?? 0,
  ms: run?.durationMs ?? 0,
  failed: run?.error !== undefined,
})));

const dayIn = (time: number) => new Date(Math.min(Math.max(time, 0), Date.now())).toISOString().slice(0, 10);

/** Of one project. */
export class Traces {
  readonly #db: Database;
  readonly #project: number;
  readonly #limits: Limits;

  constructor(db: Database, project: number, limits: Limits) {
    [this.#db, this.#project, this.#limits] = [db, project, limits];
  }

  add(spans: AgentSpan[]): Promise<void> {
    return this.#db.transaction(async (db) => {
      await lockProject(db, this.#project);
      if (spans.length > 0 && (await this.bytes(db)) >= this.#limits.bytes) throw overLimit.bytes(this.#limits);
      const days = new Set<string>();
      for (const [trace, part] of Map.groupBy(spans, ({ traceId }) => traceId)) {
        const data = JSON.stringify(part);
        const began = part.reduce((least, { start }) => Math.min(least, start), Infinity);
        const [added] = await rows<{ day: string }>(
          db,
          // A conversation that goes on over midnight stays on the day it began: in two halves, a check would see a
          // refund without the policy that was read before it. After a quiet hour it starts anew, as some never end.
          `INSERT INTO trace_parts (project_id, trace_id, hash, day, data, conversation)
           VALUES ($1, $2, $3, coalesce(
             (SELECT day FROM trace_parts WHERE project_id = $1 AND trace_id = $2 LIMIT 1),
             (SELECT day FROM trace_parts WHERE project_id = $1 AND conversation = $6 AND day = $4::date - 1 AND received_at > now() - interval '1 hour' LIMIT 1),
             $4::date), $5, $6)
           ON CONFLICT DO NOTHING RETURNING day::text`,
          // Cut, because an index takes no long texts.
          [this.#project, trace, sha256(data), dayIn(began), data, conversationOf(part)?.slice(0, 200).replaceAll('\u0000', '') ?? null]
        );
        if (added) days.add(added.day);
      }
      await db.query(
        'INSERT INTO days (project_id, day) SELECT $1, unnest($2::date[]) ON CONFLICT (project_id, day) DO UPDATE SET version = days.version + 1',
        [this.#project, [...days]]
      );
    });
  }

  async bytes(db: Connection = this.#db): Promise<number> {
    const [sum] = await rows<{ bytes: string | null }>(db, 'SELECT sum(bytes)::text AS bytes FROM trace_parts WHERE project_id = $1', [this.#project]);
    return Number(sum?.bytes ?? 0);
  }

  async isEmpty(): Promise<boolean> {
    return (await rows(this.#db, 'SELECT 1 FROM days WHERE project_id = $1 LIMIT 1', [this.#project])).length === 0;
  }

  /** Every conversation that began on a day. */
  async results(day: string): Promise<EvalResult[]> {
    // Whole traces, the newest first, for as long as they fit.
    const found = await rows<{ data: string | null }>(
      this.#db,
      `WITH sizes AS (
         SELECT trace_id, max(received_at) AS latest, sum(bytes) AS bytes FROM trace_parts WHERE project_id = $1 AND day = $2::date GROUP BY trace_id
       ), sized AS (SELECT trace_id, sum(bytes) OVER (ORDER BY latest DESC, trace_id) AS total FROM sizes)
       SELECT CASE WHEN s.total <= $3 THEN t.data END AS data FROM sized s JOIN trace_parts t ON t.project_id = $1 AND t.trace_id = s.trace_id
       ORDER BY t.received_at, t.trace_id, t.hash`,
      [this.#project, day, MAX_DAY_BYTES]
    );
    const results = resultsOf(found.flatMap(({ data }) => (data === null ? [] : (JSON.parse(data) as AgentSpan[]))));
    if (found.some(({ data }) => data === null)) results[0]?.warnings.push('This day has more than can be read at once, so its oldest conversations are left out.');
    return results;
  }

  /** The conversation that a trace is part of. */
  async conversation(traceId: string): Promise<{ agent: string; day: string; one: CaseResult } | undefined> {
    const found = await rows<{ day: string; data: string }>(
      this.#db,
      `WITH this AS (SELECT day, conversation FROM trace_parts WHERE project_id = $1 AND trace_id = $2 ORDER BY conversation NULLS LAST LIMIT 1),
         traces AS (SELECT t.trace_id FROM trace_parts t, this WHERE t.project_id = $1 AND t.day = this.day AND t.conversation = this.conversation UNION SELECT $2)
       SELECT day::text, data FROM trace_parts WHERE project_id = $1 AND trace_id IN (SELECT trace_id FROM traces) ORDER BY received_at, trace_id, hash LIMIT 2000`,
      [this.#project, traceId]
    );
    if (!found[0]) return undefined;
    const all = resultsOf(found.flatMap(({ data }) => JSON.parse(data) as AgentSpan[])).flatMap(({ name, cases }) => cases.map((one) => ({ agent: name, day: found[0]!.day, one })));
    return all.find(({ one }) => one.traceId === traceId) ?? all[0];
  }

  /** The days with conversations just before and just after one. */
  async near(day: string): Promise<{ before?: string; after?: string }> {
    const [found] = await rows<{ before: string | null; after: string | null }>(
      this.#db,
      `SELECT (SELECT max(day) FROM days WHERE project_id = $1 AND day < $2::date)::text AS before,
              (SELECT min(day) FROM days WHERE project_id = $1 AND day > $2::date)::text AS after`,
      [this.#project, day]
    );
    return { ...(found?.before && { before: found.before }), ...(found?.after && { after: found.after }) };
  }

  async isChecked(): Promise<boolean> {
    return (await rows(this.#db, 'SELECT 1 FROM reports WHERE project_id = $1 LIMIT 1', [this.#project])).length > 0;
  }

  /** The days that have something, the newest first. With `asIs`, those that wait to be put together keep waiting. */
  async days(from: string, to: string, asIs = false): Promise<Day[]> {
    const found = await rows<{ day: string; version: number; isFresh: boolean; summary: string | null }>(
      this.#db,
      `SELECT day::text, version, summary, summary_version IS NOT DISTINCT FROM version AS "isFresh" FROM days
       WHERE project_id = $1 AND day BETWEEN $2::date AND $3::date ORDER BY day DESC`,
      [this.#project, from, to]
    );
    const reports = Map.groupBy(
      await rows<{ day: string; data: string; checkedAt: Date }>(
        this.#db,
        'SELECT day::text, data, checked_at AS "checkedAt" FROM reports WHERE project_id = $1 AND day BETWEEN $2::date AND $3::date ORDER BY agent',
        [this.#project, from, to]
      ),
      ({ day }) => day
    );
    const until = asIs ? 0 : Date.now() + REMAKE_MS;
    const days: Day[] = [];
    for (const { day, version, isFresh, summary } of found) {
      let made = summary;
      if (!isFresh && Date.now() < until) {
        const results = await this.results(day);
        const lines = linesOf(results);
        const left = Map.groupBy(lines.slice(0, -MAX_LINES), ({ agent }) => agent);
        made = JSON.stringify({ lines: lines.slice(-MAX_LINES), ...(left.size > 0 && { left: Object.fromEntries([...left].map(([agent, some]) => [agent, some.length])) }), warnings: [...new Set(results.flatMap(({ warnings }) => warnings))] });
        await this.#db.query('UPDATE days SET summary = $3, summary_version = $4 WHERE project_id = $1 AND day = $2::date', [this.#project, day, made.replaceAll('\u0000', ''), version]);
      }
      days.push({
        day,
        ...(made === null ? { warnings: [] } : (JSON.parse(made) as Pick<Day, 'lines' | 'left' | 'warnings'>)),
        reports: (reports.get(day) ?? []).map(({ data, checkedAt }) => ({ ...(JSON.parse(data) as AgentReport), checkedAt })),
      });
    }
    return days;
  }

  /** In place of what an earlier check of the day said about the same agents. */
  async report({ day, agents }: Reports): Promise<void> {
    await this.#db.transaction(async (db) => {
      await lockProject(db, this.#project);
      if ((await rows(db, 'SELECT 1 FROM days WHERE project_id = $1 AND day = $2::date', [this.#project, day])).length === 0) throw new HttpError(404, `There is no conversation on ${day}`);
      for (const report of agents) {
        await db.query(
          `INSERT INTO reports (project_id, day, agent, data) VALUES ($1, $2::date, $3, $4)
           ON CONFLICT (project_id, day, agent) DO UPDATE SET data = excluded.data, checked_at = now()`,
          [this.#project, day, report.agent, JSON.stringify(report)]
        );
      }
    });
  }

  async deleteDay(day: string): Promise<void> {
    await this.#db.transaction(async (db) => {
      await lockProject(db, this.#project);
      for (const table of ['trace_parts', 'days', 'reports']) await db.query(`DELETE FROM ${table} WHERE project_id = $1 AND day = $2::date`, [this.#project, day]);
    });
  }
}
