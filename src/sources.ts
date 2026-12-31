/** Where the conversations of a day come from. */
import { getJson } from './http.js';
import { langfuseFrom, langfuseSpans } from './langfuse.js';
import { type AgentSpan, conversationOf, resultsOf } from './spans.js';
import type { EvalResult } from './types.js';
import { UsageError } from './usage-error.js';

const SOURCES = ['langfuse', 'wrongturn'] as const;
const DAY_MS = 86_400_000;
/** Read before and after the day, so that a conversation over midnight is whole. */
const MARGIN_MS = 3 * 3_600_000;

/** `traces` in `wrongturn.yaml`. Keys are never in it: they are in the environment. */
export interface TracesFrom {
  from: (typeof SOURCES)[number];
  /** Only what this environment sent. */
  environment?: string;
}

export interface Found {
  results: EvalResult[];
  /** Where people read a conversation. */
  linkOf: (traceId: string) => string | undefined;
}

export function tracesFrom(value: unknown): TracesFrom | undefined {
  if (value === undefined) return undefined;
  const fields = typeof value === 'string' ? { from: value } : value;
  const wrong = new UsageError(`\`traces\` says where your traces are: ${SOURCES.join(' or ')}. To read one environment of Langfuse: \`traces: { from: langfuse, environment: production }\``);
  if (typeof fields !== 'object' || fields === null) throw wrong;
  const { from, environment, ...others } = fields as Record<string, unknown>;
  const source = SOURCES.find((one) => one === from);
  if (source === undefined || Object.keys(others).length > 0) throw wrong;
  if (environment === undefined) return { from: source };
  if (source !== 'langfuse' || typeof environment !== 'string' || environment === '') throw wrong;
  return { from: source, environment };
}

/** Whole conversations, each on the day it began. */
export function begunBetween(spans: AgentSpan[], from: number, to: number): AgentSpan[] {
  const traces = Map.groupBy(spans, ({ traceId }) => traceId);
  const conversations = Map.groupBy(traces.values(), (trace) => conversationOf(trace) ?? trace);
  return [...conversations.values()].map((all) => all.flat()).filter((all) => {
    const start = all.reduce((first, span) => Math.min(first, span.start), Infinity);
    return start >= from && start < to;
  }).flat();
}

async function fromLangfuse(day: string, environment: string | undefined): Promise<Found> {
  const project = langfuseFrom(process.env, environment);
  const from = Date.parse(day);
  const { spans, linkOf } = await langfuseSpans(project, new Date(from - MARGIN_MS), new Date(from + DAY_MS + MARGIN_MS));
  return { results: resultsOf(begunBetween(spans, from, from + DAY_MS)), linkOf };
}

/** Our server keeps each day as a run, with the conversations put together already. */
async function fromWrongturn(day: string): Promise<Found> {
  const { WRONGTURN_URL: url, WRONGTURN_API_KEY: key } = process.env;
  if (!url || !key) throw new UsageError('wrongturn needs WRONGTURN_URL and WRONGTURN_API_KEY, from the settings of your project there');
  if (!/^https?:\/\//.test(url)) throw new UsageError(`WRONGTURN_URL needs https:// or http://, got "${url}"`);
  const base = url.replace(/\/+$/, '');
  const id = `traces-${day}`;
  const { status, body, said, headers } = await getJson(`${base}/api/baseline?run=${id}`, { authorization: `Bearer ${key}` });
  if (status === 404) return { results: [], linkOf: () => undefined };
  if (status !== 200) throw new UsageError(`${base} answered ${status}. ${body?.error ?? said}`);
  if (!Array.isArray(body?.results)) throw new UsageError(`${base} did not send conversations. Is WRONGTURN_URL right?`);
  const path = headers.get('content-location');
  const page = path?.endsWith(`/run/${id}`) ? `${base}${path.slice(0, -`run/${id}`.length)}#/case/${id}/` : undefined;
  return { results: body.results, linkOf: (traceId) => (page === undefined ? undefined : page + encodeURIComponent(traceId)) };
}

export const readDay = ({ from, environment }: TracesFrom, day: string): Promise<Found> => (from === 'langfuse' ? fromLangfuse(day, environment) : fromWrongturn(day));
