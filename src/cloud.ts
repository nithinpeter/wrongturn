/** What `check` and `add-case` ask the cloud, and tell it. */
import { type AgentReport, hasHeld } from './checks.js';
import { getJson } from './http.js';
import type { CaseResult } from './types.js';
import { UsageError } from './usage-error.js';

export const CLOUD = 'https://app.wrongturn.westringia.com';
/** Of one rule on one day. The cloud takes no more. */
const MOST_BROKEN = 500;
const MAX_REASON = 2000;

const addressOf = (env: NodeJS.ProcessEnv): string => {
  const url = env.WRONGTURN_URL || CLOUD;
  if (!/^https?:\/\//.test(url)) throw new UsageError(`WRONGTURN_URL needs https:// or http://, got "${url}"`);
  return url.replace(/\/+$/, '');
};

/** With `send`, it posts that. `project` comes back as the address of the project's page. */
export async function askCloud(path: string, send?: unknown): Promise<Record<string, any> & { project: string }> {
  const base = addressOf(process.env);
  const key = process.env.WRONGTURN_API_KEY;
  if (!key) throw new UsageError(`WRONGTURN_API_KEY is not set. Make a key for checks in the settings of your project on ${base}`);
  const { status, body, said } = await getJson(base + path, { authorization: `Bearer ${key}` }, send);
  if (status !== 200) throw new UsageError(`${base} answered ${status}. ${body?.error ?? said}`);
  return { ...body, project: `${base}${body?.project ?? ''}` };
}

/** Puts what the rules said about a day on the dashboard. The rules themselves stay here. */
export async function sendReports(day: string, reports: AgentReport[]): Promise<string> {
  const { project } = await askCloud('/api/reports', {
    day,
    agents: reports.map(({ agent, conversations, rules }) => ({
      agent,
      conversations,
      rules: rules.filter(({ isSkipped }) => !isSkipped).map((rule) => ({
        name: rule.name,
        kind: rule.isJudge ? 'judge' : 'check',
        held: hasHeld(rule),
        applied: rule.applied,
        broke: rule.broken.length,
        broken: rule.broken.slice(0, MOST_BROKEN).flatMap(({ traceId, reason }) => (traceId === undefined ? [] : [{ traceId, reason: reason.slice(0, MAX_REASON) }])),
        note: [...rule.misspelled, ...(rule.unjudged ? [`${rule.unjudged.count} not judged: ${rule.unjudged.reason}`] : [])].join(' ').slice(0, MAX_REASON),
        ...(rule.atLeast === undefined ? {} : { atLeast: rule.atLeast }),
      })),
    })),
  });
  return `${project}/day/${day}`;
}

/** Takes the link to a conversation, or the id at its end. */
export async function conversationAt(link: string): Promise<{ one: CaseResult; agent: string; page: string }> {
  const id = URL.canParse(link) ? decodeURIComponent(new URL(link).pathname.split('/').at(-1) ?? '') : link;
  if (!/^[\w-]{1,100}$/.test(id)) throw new UsageError(`"${link}" is not the link to a conversation. Open one on your dashboard and copy its address`);
  const { conversation, agent, project } = await askCloud(`/api/conversations/${id}`);
  return { one: conversation, agent, page: `${project}/c/${id}` };
}
