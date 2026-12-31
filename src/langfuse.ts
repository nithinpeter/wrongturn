/** Reads a day of conversations from Langfuse, and changes nothing there. */
import { type Fields, inputMessages, isFields, outputMessages, parsed, toolInput, toolOutput } from './chat.js';
import { getJson } from './http.js';
import { type AgentSpan, NO_SERVICE } from './spans.js';
import { UsageError } from './usage-error.js';

const CLOUD = 'https://cloud.langfuse.com';
const PER_PAGE = 1000;
/** An answer has a limit in bytes too, and long conversations reach it first. */
const LEAST_PER_PAGE = 10;
const GROUPS = 'core,basic,io,metadata,model,usage';
/** Without this, Langfuse cuts every value after 200 characters. */
const IN_FULL = 'attributes,resourceAttributes';
/** What Langfuse's own judges did. It is not the agent. */
const OWN = /^langfuse-/;
const OPERATIONS: Record<string, string> = { GENERATION: 'chat', AGENT: 'invoke_agent', TOOL: 'execute_tool' };

export interface LangfuseProject {
  url: string;
  publicKey: string;
  secretKey: string;
  environment?: string;
}

/** The names that Langfuse's own libraries read. */
export function langfuseFrom(env: NodeJS.ProcessEnv, environment?: string): LangfuseProject {
  const { LANGFUSE_PUBLIC_KEY: publicKey, LANGFUSE_SECRET_KEY: secretKey } = env;
  if (!publicKey || !secretKey) throw new UsageError('Langfuse needs LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY, from the settings of your project there. Outside the EU, or on your own server, set LANGFUSE_BASE_URL too');
  const url = (env.LANGFUSE_BASE_URL || env.LANGFUSE_HOST || CLOUD).replace(/\/+$/, '');
  if (!/^https?:\/\//.test(url)) throw new UsageError(`LANGFUSE_BASE_URL needs https:// or http://, got "${url}"`);
  return { url, publicKey, secretKey, ...(environment === undefined ? {} : { environment }) };
}

const HINTS: Record<number, string> = {
  401: 'It does not know these keys. They belong to one region: for the US, set LANGFUSE_BASE_URL=https://us.cloud.langfuse.com',
  403: 'These keys may not read traces',
  404: 'It has no v2 API to read from. A server of your own needs version 4 of Langfuse',
};

/** Every observation that started in this time. */
async function observations({ url, publicKey, secretKey, environment }: LangfuseProject, from: Date, to: Date): Promise<Fields[]> {
  const headers = { authorization: `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString('base64')}` };
  const all: Fields[] = [];
  let [limit, cursor]: [number, string | undefined] = [PER_PAGE, undefined];
  for (;;) {
    const query = new URLSearchParams({ fields: GROUPS, expandMetadata: IN_FULL, limit: String(limit), fromStartTime: from.toISOString(), toStartTime: to.toISOString() });
    if (environment !== undefined) query.set('environment', environment);
    if (cursor !== undefined) query.set('cursor', cursor);
    const { status, body, said } = await getJson(`${url}/api/public/v2/observations?${query}`, headers);
    if (status !== 200) {
      // Too much for one answer, or too slow to put together.
      if ((status === 413 || status === 422 || status >= 500) && limit > LEAST_PER_PAGE) {
        limit = Math.max(LEAST_PER_PAGE, Math.floor(limit / 5));
        continue;
      }
      throw new UsageError(`Langfuse at ${url} answered ${status}. ${HINTS[status] ?? said}`);
    }
    if (!isFields(body) || !Array.isArray(body.data)) throw new UsageError(`${url} did not answer like Langfuse. Is LANGFUSE_BASE_URL right?`);
    for (const one of body.data) if (isFields(one)) all.push(one);
    const next: unknown = body.meta?.cursor;
    // A page can be empty and still not be the last.
    if (typeof next !== 'string' || next === '') return all;
    if (next === cursor) throw new UsageError('Langfuse gave the same page twice');
    cursor = next;
  }
}

function serviceOf(metadata: Fields): string {
  const name = isFields(metadata.resourceAttributes) ? metadata.resourceAttributes['service.name'] : undefined;
  // What OpenTelemetry says when nobody gave it a name.
  return typeof name === 'string' && name !== '' && !name.startsWith('unknown_service') ? name : NO_SERVICE;
}

/** One observation, as the span that the same thing would have been with the GenAI conventions. */
export function spanOf(one: Fields): AgentSpan | undefined {
  const { id, traceId, type } = one;
  if (typeof id !== 'string' || typeof traceId !== 'string' || OWN.test(String(one.environment ?? ''))) return undefined;
  const metadata = Object.fromEntries(Object.entries(isFields(one.metadata) ? one.metadata : {}).map(([key, value]) => [key, parsed(value)]));
  const told = isFields(metadata.attributes) ? metadata.attributes : {};
  const start = Date.parse(one.startTime);
  const attributes: Record<string, unknown> = {};
  const set = (name: string, value: unknown) => {
    if (value !== undefined && value !== null && value !== '') attributes[name] = value;
  };
  set('gen_ai.operation.name', OPERATIONS[type]);
  set('gen_ai.conversation.id', one.sessionId);

  let error = one.level === 'ERROR' ? String(one.statusMessage || 'It failed, and the trace does not say why') : undefined;
  if (type === 'TOOL') {
    const { output, id: callId, error: failed } = toolOutput(one.output);
    set('gen_ai.tool.name', told['gen_ai.tool.name'] ?? String(one.name ?? '').replace(/^execute_tool /, ''));
    set('gen_ai.tool.call.id', told['gen_ai.tool.call.id'] ?? told['ai.toolCall.id'] ?? callId);
    set('gen_ai.tool.call.arguments', toolInput(one.input));
    set('gen_ai.tool.call.result', output);
    error ??= failed;
  } else if (type === 'GENERATION' || type === 'AGENT') {
    const { messages, ending } = outputMessages(one.output);
    set('gen_ai.input.messages', inputMessages(one.input));
    set('gen_ai.output.messages', messages);
    if (type === 'GENERATION') {
      const asksForTool = messages.some(({ parts }) => parts.some((part) => part.type === 'tool_call'));
      set('gen_ai.response.finish_reasons', told['gen_ai.response.finish_reasons'] ?? (ending !== undefined ? [ending] : asksForTool ? ['tool_calls'] : undefined));
      set('gen_ai.response.model', one.model);
      set('gen_ai.usage.input_tokens', one.usageDetails?.input);
      set('gen_ai.usage.output_tokens', one.usageDetails?.output);
    }
  }
  return {
    traceId, id, service: serviceOf(metadata).slice(0, 100),
    start, end: Math.max(start, Date.parse(one.endTime ?? '') || start),
    ...(one.parentObservationId ? { parent: String(one.parentObservationId) } : {}),
    ...(error === undefined ? {} : { error: error.slice(0, 2000) }),
    attributes,
  };
}

export async function langfuseSpans(project: LangfuseProject, from: Date, to: Date): Promise<{ spans: AgentSpan[]; linkOf: (traceId: string) => string | undefined }> {
  const all = await observations(project, from, to);
  const projectId = all.find(({ projectId }) => typeof projectId === 'string')?.projectId as string | undefined;
  return {
    spans: all.flatMap((one) => spanOf(one) ?? []),
    linkOf: (traceId) => (projectId === undefined ? undefined : `${project.url}/project/${encodeURIComponent(projectId)}/traces/${encodeURIComponent(traceId)}`),
  };
}
