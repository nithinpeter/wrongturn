/**
 * `wrongturn/send`: sends what the agents of this process do to a server, as
 * OpenTelemetry traces. For version 7 of the Vercel AI SDK, which announces it.
 * It loads nothing of OpenTelemetry, and it never throws into the program.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

import { type CaughtLoop, listen } from './channel.js';
import { messageOf } from './message-of.js';
import { originalFetch } from './originals.js';
import { withoutBytes } from './trace.js';
import type { ToolCall } from './types.js';

const TIMEOUT_MS = 10_000;
/** Before the second try, and the third. */
const WAITS_MS = [1000, 3000];
const LONGEST_WAIT_MS = 10_000;
/** The server takes 10 MB, and 50 MB once unpacked. */
const MAX_REQUEST = 4_000_000;
/** What waits while the server does not answer. */
const MAX_WAITING = 50_000_000;
const MAX_ERROR = 2000;
/** When someone leaves while a tool runs, nothing more is heard. Longer than a slow tool, and short enough to still tell. */
const QUIET_MS = 10 * 60_000;
/** A stream reports its end a moment after its last text was read. */
const GRACE_MS = 1000;
/** Someone pressed stop, or left. That is no failure of the agent. */
const STOPPED = new Set(['AbortError', 'ResponseAborted']);

interface Scope {
  conversation: string;
  traceId: string;
}

/** How far the sending of a loop is. */
interface Sending {
  traceId: string;
  /** Of the span around the loop. */
  id: string;
  parent?: string;
  conversation?: string;
  start: number;
  /** The call of the model that has not been answered yet. */
  asked?: { start: number; system: string; messages: string };
  hasAsked: boolean;
  /** Up to the last step that ended. */
  used: { inputTokens: number; cachedInputTokens: number; outputTokens: number };
  calls: Set<ToolCall>;
}

interface Sender {
  scope: AsyncLocalStorage<Scope>;
  flush(): Promise<void>;
}

type Attributes = Record<string, string | number | string[] | undefined>;
type Part = Record<string, any>;

/** Milliseconds since 1970, with a fraction: an agent and the one that it starts can ask their models in the same millisecond. */
let offset = Date.now() - performance.now();
function clock(): number {
  // Set again when the clock of the machine was, or after it slept.
  if (Math.abs(Date.now() - offset - performance.now()) > 100) offset = Date.now() - performance.now();
  return offset + performance.now();
}
const nanos = (millis: number) => `${Math.round(millis * 1000)}000`;

const id = (bytes: number) => randomBytes(bytes).toString('hex');

function json(value: unknown): string {
  try {
    return JSON.stringify(value, (key, one) => (typeof one === 'bigint' ? String(one) : withoutBytes(key, one))) ?? 'null';
  } catch {
    // It holds itself.
    return JSON.stringify(String(value));
  }
}

/** Files in the answer of a tool come as long text. */
const withoutFile = (part: Part) => (typeof part?.data === 'string' ? { ...part, data: `[${part.data.length} characters]` } : part);

function answerOf(output: Part | undefined): unknown {
  if (output?.type === 'execution-denied') return { denied: true, reason: output.reason };
  if (output?.type === 'content' && Array.isArray(output.value)) return output.value.map(withoutFile);
  return output && 'value' in output ? output.value : output;
}

/** In the names of the conventions. Files are only mentioned. */
function partOf(part: Part): Part {
  if (part.type === 'text' || part.type === 'reasoning') return { type: part.type, content: part.text };
  if (part.type === 'tool-call') return { type: 'tool_call', id: part.toolCallId, name: part.toolName, arguments: part.input };
  if (part.type === 'tool-result') return { type: 'tool_call_response', id: part.toolCallId, response: answerOf(part.output) };
  return { type: part.type, ...(part.mediaType ? { mime_type: part.mediaType } : {}) };
}

const partsOf = (content: unknown): Part[] => (Array.isArray(content) ? content.map(partOf) : [{ type: 'text', content: String(content ?? '') }]);

/** What the model said. What a tool answered has a span of its own. */
const saidIn = (content: readonly Part[]) => content.filter(({ type }) => type === 'text' || type === 'reasoning' || type === 'tool-call').map(partOf);

const valueOf = (value: string | number | string[]): object => {
  if (Array.isArray(value)) return { arrayValue: { values: value.map((stringValue) => ({ stringValue })) } };
  return typeof value === 'number' ? { intValue: String(value) } : { stringValue: value };
};

interface Destination {
  url: string;
  headers: Record<string, string>;
}

/** From the variables that every OpenTelemetry library reads. Undefined when they are not set, as on a laptop. */
function destination(env: NodeJS.ProcessEnv = process.env): Destination | undefined {
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const url = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || (base && `${base.replace(/\/+$/, '')}/v1/traces`);
  if (!url || env.OTEL_SDK_DISABLED === 'true') return undefined;
  const headers: Record<string, string> = {};
  for (const pair of (env.OTEL_EXPORTER_OTLP_TRACES_HEADERS || env.OTEL_EXPORTER_OTLP_HEADERS || '').split(',')) {
    const at = pair.indexOf('=');
    if (at < 1) continue;
    const value = pair.slice(at + 1).trim();
    try {
      headers[pair.slice(0, at).trim().toLowerCase()] = decodeURIComponent(value);
    } catch {
      headers[pair.slice(0, at).trim().toLowerCase()] = value;
    }
  }
  return { url, headers };
}

function startSending(): Sender {
  const scope = new AsyncLocalStorage<Scope>();
  const loops = new WeakMap<CaughtLoop, Sending>();
  const running = new Set<CaughtLoop>();
  let waiting: string[] = [];
  let size = 0;
  let posting: Promise<void> | undefined;
  let lastComplaint = '';

  /** Once for each reason, because a busy agent would fill its log. */
  function complain(why: string): void {
    if (why === lastComplaint) return;
    lastComplaint = why;
    console.error(`wrongturn: traces were not sent. ${why}`);
  }

  /** Whether to try again, and why it did not work. */
  async function post({ url, headers }: Destination, body: Uint8Array<ArrayBuffer>): Promise<{ why: string; again: boolean; waitMs?: number } | undefined> {
    try {
      const response = await originalFetch(url, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json', 'content-encoding': 'gzip' },
        body,
        // Following a redirect would turn a POST into a GET, or take the key to another host.
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const text = await response.text().catch(() => '');
      if (response.ok) return undefined;
      let said = '';
      try {
        said = String(JSON.parse(text).error ?? '');
      } catch {}
      const seconds = Number(response.headers.get('retry-after') ?? NaN);
      return {
        why: `${url} answered ${response.status}${said ? `: ${said}` : ''}`,
        again: [429, 502, 503, 504].includes(response.status),
        ...(seconds >= 0 ? { waitMs: seconds * 1000 } : {}),
      };
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
      return { why: `${url} did not answer: ${(cause as { code?: string }).code ?? messageOf(cause)}`, again: true };
    }
  }

  async function sendAll(): Promise<void> {
    while (waiting.length > 0) {
      let length = 0;
      const upTo = waiting.findIndex((span, index) => (length += span.length) > MAX_REQUEST && index > 0);
      const spans = waiting.splice(0, upTo < 0 ? waiting.length : upTo);
      size -= spans.reduce((sum, span) => sum + span.length, 0);

      const to = destination();
      if (!to) continue;
      const service = json({ attributes: [{ key: 'service.name', value: { stringValue: process.env.OTEL_SERVICE_NAME || 'agent' } }] });
      const body = new Uint8Array(await promisify(gzip)(`{"resourceSpans":[{"resource":${service},"scopeSpans":[{"scope":{"name":"wrongturn"},"spans":[${spans.join(',')}]}]}]}`));
      let failed = await post(to, body);
      for (const usual of WAITS_MS) {
        const wait = failed?.waitMs ?? usual;
        if (!failed?.again || wait > LONGEST_WAIT_MS) break;
        await new Promise((resolve) => setTimeout(resolve, wait));
        failed = await post(to, body);
      }
      if (failed) complain(failed.why);
      else lastComplaint = '';
    }
  }

  function add(sending: Sending, name: string, start: number, end: number, attributes: Attributes, error?: string, spanId = id(8)): void {
    const parent = spanId === sending.id ? sending.parent : sending.id;
    const all = { ...attributes, 'gen_ai.conversation.id': sending.conversation };
    const span = json({
      traceId: sending.traceId, spanId, ...(parent ? { parentSpanId: parent } : {}), name, kind: 1,
      startTimeUnixNano: nanos(start), endTimeUnixNano: nanos(Math.max(start, end)),
      attributes: Object.entries(all).flatMap(([key, value]) => (value === undefined ? [] : [{ key, value: valueOf(value) }])),
      ...(error !== undefined ? { status: { code: 2, message: error.slice(0, MAX_ERROR) } } : {}),
    });
    if (size + span.length > MAX_WAITING) return complain('The server is too slow, and too many wait');
    size += span.length;
    waiting.push(span);
    // At once, and not every few seconds: a function can be frozen after its answer, and a process can be killed.
    posting ??= Promise.resolve().then(sendAll).catch((error) => complain(messageOf(error))).finally(() => {
      posting = undefined;
    });
  }

  function addTool(sending: Sending, call: ToolCall, start: number): void {
    if (sending.calls.has(call)) return;
    sending.calls.add(call);
    add(sending, `execute_tool ${call.name}`, start, start + (call.durationMs ?? 0), {
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': call.name,
      'gen_ai.tool.call.id': call.id,
      'gen_ai.tool.call.arguments': call.input === undefined ? undefined : json(call.input),
      'gen_ai.tool.call.result': call.output === undefined ? undefined : json(call.output),
    }, call.error);
  }

  function addModelCall(sending: Sending, end: number, attributes: Attributes, error?: string): void {
    const { asked } = sending;
    sending.asked = undefined;
    add(sending, 'chat', asked?.start ?? end, end, {
      'gen_ai.operation.name': 'chat',
      'gen_ai.system_instructions': asked?.system,
      'gen_ai.input.messages': asked?.messages,
      ...attributes,
    }, error);
  }

  listen({
    quietMs: QUIET_MS,
    every: {
      started(loop, outer) {
        if (!destination()) return;
        const around = outer && loops.get(outer);
        const own = scope.getStore();
        loops.set(loop, {
          traceId: around?.traceId ?? own?.traceId ?? id(16),
          id: id(8),
          parent: around?.id,
          conversation: around ? around.conversation : own?.conversation,
          start: clock(),
          hasAsked: false,
          used: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          calls: new Set(),
        });
        running.add(loop);
      },

      asked(loop, instructions, messages) {
        const sending = loops.get(loop);
        if (!sending) return;
        const system = [instructions ?? []].flat().flatMap((one) => partsOf(typeof one === 'string' ? one : (one as { content: unknown }).content));
        sending.hasAsked = true;
        // As text now: a tool can go on to change what it returned. A second try of the same call keeps its start.
        sending.asked = {
          start: sending.asked?.start ?? clock(),
          system: json(system),
          messages: json(messages.map(({ role, content }) => ({ role, parts: partsOf(content) }))),
        };
      },

      stepped(loop, content) {
        const sending = loops.get(loop);
        if (!sending) return;
        const { trace } = loop;
        const calls = trace.toolCalls.filter((call) => call.step === trace.steps);
        // Tools run after the model has answered, side by side.
        const answered = Math.max(sending.asked?.start ?? 0, clock() - Math.max(0, ...calls.map(({ durationMs = 0 }) => durationMs)));
        const { inputTokens, cachedInputTokens = 0, outputTokens } = trace.usage ?? { inputTokens: 0, outputTokens: 0 };
        const before = sending.used;
        sending.used = { inputTokens, cachedInputTokens, outputTokens };
        addModelCall(sending, answered, {
          'gen_ai.output.messages': json([{ role: 'assistant', parts: saidIn(content) }]),
          'gen_ai.response.model': trace.modelId,
          'gen_ai.response.finish_reasons': trace.finishReason ? [trace.finishReason.replace('tool-calls', 'tool_call')] : undefined,
          'gen_ai.usage.input_tokens': inputTokens - before.inputTokens,
          'gen_ai.usage.cache_read.input_tokens': cachedInputTokens - before.cachedInputTokens,
          'gen_ai.usage.output_tokens': outputTokens - before.outputTokens,
        });
        for (const call of calls) {
          // One without an answer waits for a person or a browser. What the model said has it.
          if (call.durationMs !== undefined || call.output !== undefined || call.error !== undefined) addTool(sending, call, answered);
        }
      },

      ended(loop, cause) {
        running.delete(loop);
        const sending = loops.get(loop);
        if (!sending) return;
        const now = clock();
        const isStopped = cause instanceof Error && STOPPED.has(cause.name);
        const error = isStopped ? undefined : loop.error;
        // Tools of a step that did not end were started all the same. The model asked for them first.
        const cut = loop.trace.toolCalls.filter((call) => call.step > loop.trace.steps && !sending.calls.has(call));
        if (sending.asked) addModelCall(sending, now, {}, cut.length > 0 ? undefined : error);
        for (const call of cut) addTool(sending, call, now);
        add(sending, 'invoke_agent', sending.start, now, {
          'gen_ai.operation.name': 'invoke_agent',
          'gen_ai.input.messages': sending.hasAsked || !loop.messages ? undefined : json(loop.messages.map(({ role, content }) => ({ role, parts: partsOf(content) }))),
        }, error, sending.id);
      },
    },
  });

  return {
    scope,
    async flush() {
      const until = Date.now() + GRACE_MS;
      const before = [...running];
      while (before.some((loop) => running.has(loop)) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 20));
      while (posting) await posting;
    },
  };
}

// One for the process. A bundler such as that of Next.js puts a copy of this file into every route.
const shared = globalThis as { [key: symbol]: Sender | undefined };
const KEY = Symbol.for('wrongturn.send');
const sender = (shared[KEY] ??= startSending());

/**
 * Runs what answers one message of a user, and keeps it together with the
 * other messages of the same conversation. Returns what `answer` returns, also
 * when that is a stream.
 */
export function inConversation<T>(conversationId: string, answer: () => T): T {
  return sender.scope.run({ conversation: String(conversationId), traceId: id(16) }, answer);
}

/**
 * Waits until what the agents did has been sent. Call it before the process
 * ends, or before a serverless function is frozen. It never rejects.
 */
export function flush(): Promise<void> {
  return sender.flush();
}
