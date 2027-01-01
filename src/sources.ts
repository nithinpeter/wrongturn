/** Where the conversations of a day come from. */
import { askCloud } from './cloud.js';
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

async function fromWrongturn(day: string): Promise<Found> {
  const { results, project } = await askCloud(`/api/days/${day}`);
  if (!Array.isArray(results)) throw new UsageError('The cloud did not send conversations. Is WRONGTURN_URL right?');
  return { results, linkOf: (traceId) => `${project}/c/${encodeURIComponent(traceId)}` };
}

export const readDay = ({ from, environment }: TracesFrom, day: string): Promise<Found> => (from === 'langfuse' ? fromLangfuse(day, environment) : fromWrongturn(day));
