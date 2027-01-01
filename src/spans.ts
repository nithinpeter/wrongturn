/**
 * What an agent did in production, from its OpenTelemetry traces. It reads the
 * names of the GenAI conventions, which any language and framework can send.
 * They are not final: https://github.com/open-telemetry/semantic-conventions-genai
 */
import { conversationRun, sentRecorder } from './trace.js';
import type { AgentTrace, CaseResult, EvalResult, Sent, ToolCall } from './types.js';

export { readProtobuf } from './otlp.js';
export type { CaseResult, CaseRun, Conversation, EvalResult, PathStop } from './types.js';

/** The part of a span that says something about an agent. */
export interface AgentSpan {
  traceId: string;
  id: string;
  parent?: string;
  service: string;
  /** In milliseconds since 1970. */
  start: number;
  end: number;
  /** Why it failed. */
  error?: string;
  attributes: Record<string, unknown>;
}

type Fields = Record<string, any>;
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = (value: unknown): Fields[] => (Array.isArray(value) ? value.filter(isFields) : []);

const MODEL_CALLS = new Set(['chat', 'text_completion', 'generate_content']);
/** The AI SDK puts one between the agent and the model. It repeats what those two say. */
const REPEATS = new Set(['agent_step']);
/** Long, the same in every span, and not shown. */
const LEFT_OUT = new Set(['gen_ai.tool.definitions']);
const CONVERSATION = ['gen_ai.conversation.id', 'session.id'];
/** What an agent is called that does not say its name. */
export const NO_SERVICE = 'your agent';
const TITLE_LENGTH = 80;
/** What providers call the same two endings. The scorers know the names of the AI SDK. */
const ENDINGS: Record<string, string> = {
  end_turn: 'stop', stop_sequence: 'stop', completed: 'stop',
  tool_call: 'tool-calls', tool_calls: 'tool-calls', tool_use: 'tool-calls', function_call: 'tool-calls',
};

function plain(value: unknown): unknown {
  if (!isFields(value)) return undefined;
  if ('stringValue' in value) return value.stringValue;
  if ('intValue' in value) return Number(value.intValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('boolValue' in value) return value.boolValue;
  if ('arrayValue' in value) return listOf(value.arrayValue?.values).map(plain);
  if ('kvlistValue' in value) return named(value.kvlistValue?.values);
  return undefined;
}

const named = (attributes: unknown): Fields => Object.fromEntries(listOf(attributes).map(({ key, value }) => [String(key), plain(value)]));

const millis = (nanos: unknown): number => {
  const value = Number(nanos) / 1e6;
  return Number.isFinite(value) ? value : 0;
};

function errorOf({ status, events }: Fields, attributes: Fields): string | undefined {
  // Its number, or in some JSON its name.
  if (status?.code !== 2 && status?.code !== 'STATUS_CODE_ERROR') return undefined;
  const thrown = listOf(events).findLast(({ name }) => name === 'exception');
  const said = status.message || (thrown && named(thrown.attributes)['exception.message']) || attributes['error.type'] || 'It failed, and the trace does not say why';
  return String(said).slice(0, 2000);
}

/** The spans about an agent in an OTLP request. Those of the web server and the database around it are left out. */
export function spansOf(request: unknown): AgentSpan[] {
  if (!isFields(request) || !Array.isArray(request.resourceSpans)) throw new Error('Not OTLP: there are no resourceSpans');
  return listOf(request.resourceSpans).flatMap(({ resource, scopeSpans }) => {
    const service = String(named(resource?.attributes)['service.name'] || NO_SERVICE).slice(0, 100);
    return listOf(scopeSpans)
      .flatMap(({ spans }) => listOf(spans))
      .flatMap((span): AgentSpan[] => {
        const all = named(span.attributes);
        const kept = Object.entries(all).filter(([name]) => (name.startsWith('gen_ai.') || CONVERSATION.includes(name)) && !LEFT_OUT.has(name));
        const [traceId, id] = [span.traceId, span.spanId];
        if (kept.length === 0 || REPEATS.has(all['gen_ai.operation.name']) || typeof traceId !== 'string' || typeof id !== 'string' || !traceId || !id) return [];
        const error = errorOf(span, all);
        const start = millis(span.startTimeUnixNano);
        return [{
          traceId: traceId.toLowerCase(), id: id.toLowerCase(), service, start, end: Math.max(start, millis(span.endTimeUnixNano)),
          ...(span.parentSpanId ? { parent: String(span.parentSpanId).toLowerCase() } : {}),
          ...(error !== undefined ? { error } : {}),
          attributes: Object.fromEntries(kept),
        }];
      });
  });
}

/** Attributes hold lists and objects as JSON. */
function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

interface Part {
  type?: string;
  [field: string]: unknown;
}

const partsOf = ({ parts, content }: Fields): Part[] => (Array.isArray(parts) ? listOf(parts) : typeof content === 'string' ? [{ type: 'text', content }] : listOf(content));
const textOf = (parts: Part[]) => parts.filter(({ type }) => type === 'text').map((part) => String(part.content ?? part.text ?? '')).join('');
const answerIn = (part: Part) => part.response ?? part.result;

/** A message in the form that the viewer and `wrongturn record` know. */
function messageOf(message: Fields): Sent['messages'][number] {
  const parts = partsOf(message);
  // Pydantic AI has the user say what a tool answered.
  const role = parts.length > 0 && parts.every(({ type }) => type === 'tool_call_response') ? 'tool' : String(message.role ?? 'user');
  if (parts.length > 0 && parts.every(({ type }) => type === 'text')) return { role, content: textOf(parts) };
  return {
    role,
    content: parts.map((part) => {
      if (part.type === 'text' || part.type === 'reasoning') return { type: part.type, text: part.content ?? part.text };
      if (part.type === 'tool_call') return { type: 'tool-call', toolCallId: part.id, toolName: part.name, input: parsed(part.arguments) };
      if (part.type === 'tool_call_response') return { type: 'tool-result', toolCallId: part.id, output: parsed(answerIn(part)) };
      return part;
    }),
  };
}

const messagesIn = (span: AgentSpan, name: string) => listOf(parsed(span.attributes[name]));
const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const byTime = (a: AgentSpan, b: AgentSpan) => a.start - b.start || a.end - b.end;

/**
 * Calls of the model in the order they were made. Two can start in the same
 * millisecond, with a stand-in for the model. Then the later one was sent more,
 * or is the one that did not ask for a tool.
 */
const byStep = (a: AgentSpan, b: AgentSpan) => {
  const read = (span: AgentSpan) => messagesIn(span, 'gen_ai.input.messages').length;
  const isLast = ({ attributes }: AgentSpan) => Number(endingOf(attributes['gen_ai.response.finish_reasons']) !== 'tool-calls');
  return a.start - b.start || read(a) - read(b) || isLast(a) - isLast(b) || a.end - b.end;
};

/** The conversation that spans belong to, when they say so. */
export function conversationOf(spans: AgentSpan[]): string | undefined {
  const id = CONVERSATION.flatMap((name) => spans.map(({ attributes }) => attributes[name])).find((one) => one !== undefined && one !== '');
  return id === undefined ? undefined : String(id);
}

function endingOf(reasons: unknown): string | null {
  // Some write the list as JSON.
  const list = parsed(reasons);
  const reason = Array.isArray(list) ? String(list[0] ?? '').toLowerCase() : '';
  return (ENDINGS[reason] ?? reason) || null;
}

interface TurnTrace {
  traceId: string;
  start: number;
  end: number;
  /** Messages that the model was sent first. */
  read: number;
  conversation?: string;
  service: string;
  /** What the user said last. */
  asked?: string;
  trace: AgentTrace;
  /** Calls that the model asked for and nothing in this trace answered. */
  open: string[];
  /** Calls whose answer the model read in this trace. */
  answered: string[];
  /** Conversations that lie side by side in it. More than one means that something joined them. */
  conversations: number;
  error?: string;
}

/** One trace: usually one message of a user, and all that the agent did about it. */
function turnOf(spans: AgentSpan[]): TurnTrace {
  const operation = (span: AgentSpan) => span.attributes['gen_ai.operation.name'];
  const calls = new Map(spans.filter((span) => MODEL_CALLS.has(String(operation(span)))).map((span) => [span.id, span]));
  // Anthropic's client reports its own calls, inside the span of whatever library reports them too.
  const models = [...calls.values()].filter(({ parent }) => parent === undefined || !calls.has(parent)).sort(byStep);
  const tools = spans.filter((span) => operation(span) === 'execute_tool').sort(byTime);
  const ids = new Set(spans.map(({ id }) => id));
  const roots = spans.filter(({ parent }) => parent === undefined || !ids.has(parent)).sort(byTime);

  const { sent, add } = sentRecorder();
  const asked: ToolCall[] = [];
  const answers = new Map<unknown, Pick<ToolCall, 'output' | 'error'>>();
  models.forEach((span, index) => {
    const input = messagesIn(span, 'gen_ai.input.messages');
    const system = textOf(listOf(parsed(span.attributes['gen_ai.system_instructions'])) as Part[]);
    add(index + 1, [...(system ? [{ role: 'system', content: system }] : []), ...input.map(messageOf)]);
    for (const part of input.flatMap(partsOf)) if (part.type === 'tool_call_response') answers.set(part.id, part.is_error === true ? { error: String(answerIn(part)) } : { output: parsed(answerIn(part)) });
    for (const part of messagesIn(span, 'gen_ai.output.messages').flatMap(partsOf)) {
      if (part.type === 'tool_call') asked.push({ id: String(part.id ?? ''), step: index + 1, name: String(part.name ?? 'unknown'), input: parsed(part.arguments) });
    }
  });

  const idOf = ({ attributes }: AgentSpan) => attributes['gen_ai.tool.call.id'];
  const seen = new Set(tools.map(idOf));
  const inputs = new Map(asked.map((call) => [call, JSON.stringify(call.input)]));
  /** What the model asked for when a tool ran. OpenAI's Agents SDK does not say which of its calls that was. */
  const requestFor = (span: AgentSpan, name: string, input: unknown, step: number): ToolCall | undefined => {
    if (idOf(span) !== undefined) return asked.find(({ id }) => id === idOf(span));
    const given = JSON.stringify(input);
    const open = asked.filter((call) => call.name === name && call.step <= step && !seen.has(call.id));
    const latest = open.filter((call) => call.step === open.at(-1)?.step);
    const request = latest.find((call) => inputs.get(call) === given) ?? latest[0];
    if (request) seen.add(request.id);
    return request;
  };

  // Some trace their tools and not their model. One that started when another had ended was asked for later.
  const inferred = new Map<AgentSpan, number>();
  let [guessed, busyUntil] = [0, -Infinity];
  if (models.length === 0) {
    for (const span of tools) {
      if (span.start >= busyUntil) guessed++;
      busyUntil = Math.max(busyUntil, span.end);
      inferred.set(span, guessed);
    }
  }

  const ran = tools.map((span): ToolCall => {
    const { attributes } = span;
    const result = parsed(attributes['gen_ai.tool.call.result']);
    const name = String(attributes['gen_ai.tool.name'] ?? 'unknown');
    const input = parsed(attributes['gen_ai.tool.call.arguments']);
    const clock = inferred.get(span) ?? Math.max(1, models.filter(({ start }) => start <= span.start).length);
    const request = requestFor(span, name, input, clock);
    return {
      id: String(idOf(span) ?? request?.id ?? span.id),
      // By who asked for it. The clock is second best: a fast tool can start in the same millisecond as the next step.
      step: request?.step ?? clock,
      name,
      // Some write down the arguments as text that is no JSON. What the model asked for is the same, and can be read.
      input: isFields(input) ? input : (request?.input ?? input),
      durationMs: Math.round(span.end - span.start),
      ...(span.error !== undefined ? { error: span.error } : result !== undefined ? { output: result } : {}),
    };
  });
  // Not every library reports its tools. What the model asked for, and read afterwards, says nearly as much.
  const unreported = asked.filter(({ id }) => !seen.has(id)).map((call) => (answers.has(call.id) ? { ...call, ...answers.get(call.id) } : call));

  const last = models.at(-1);
  const outer = roots.find((span) => operation(span) === 'invoke_agent') ?? spans.find((span) => operation(span) === 'invoke_agent');
  const reply = [last, outer].map((span) => (span ? textOf(messagesIn(span, 'gen_ai.output.messages').flatMap(partsOf)) : '')).find(Boolean) ?? '';
  const question = [...models, ...(outer ? [outer] : [])].map((span) => messagesIn(span, 'gen_ai.input.messages').findLast(({ role }) => role === 'user')).find(Boolean);
  const reasons = last?.attributes['gen_ai.response.finish_reasons'];
  const usage = (name: string) => models.reduce((sum, { attributes }) => sum + count(attributes[`gen_ai.usage.${name}`]), 0);
  // A tool that failed is part of the path. The agent failed when nothing around it caught that.
  const error = roots.find((span) => span.error !== undefined && operation(span) !== 'execute_tool')?.error ?? outer?.error;

  return {
    traceId: spans[0]!.traceId,
    start: Math.min(...spans.map(({ start }) => start)),
    end: Math.max(...spans.map(({ end }) => end)),
    read: models[0] ? messagesIn(models[0], 'gen_ai.input.messages').length : 0,
    conversation: conversationOf(spans),
    service: spans[0]!.service,
    asked: question && textOf(partsOf(question)),
    trace: {
      toolCalls: [...ran, ...unreported].sort((a, b) => a.step - b.step),
      sent,
      text: reply,
      steps: models.length || guessed,
      finishReason: endingOf(reasons),
      timedOut: false,
      usage: { inputTokens: usage('input_tokens'), cachedInputTokens: usage('cache_read.input_tokens'), outputTokens: usage('output_tokens') },
      modelId: last && String(last.attributes['gen_ai.response.model'] ?? last.attributes['gen_ai.request.model'] ?? '') || undefined,
    },
    ...(error !== undefined ? { error } : {}),
    open: unreported.filter(({ id }) => id && !answers.has(id)).map(({ id }) => id),
    answered: [...answers.keys()].map(String),
    conversations: sideBySide(spans),
  };
}

/** How many ids the outermost spans that have one give. An agent inside another may have its own. */
function sideBySide(spans: AgentSpan[]): number {
  const byId = new Map(spans.map((span) => [span.id, span]));
  const idOf = ({ attributes }: AgentSpan) => attributes[CONVERSATION[0]!];
  const outer = spans.filter((span) => {
    if (idOf(span) === undefined) return false;
    const seen = new Set([span.id]);
    for (let above = byId.get(span.parent ?? ''); above && !seen.has(above.id); above = byId.get(above.parent ?? '')) {
      if (idOf(above) !== undefined) return false;
      seen.add(above.id);
    }
    return true;
  });
  return new Set(outer.map(idOf)).size;
}

/** Whether there is anything in it that a rule could look at. */
export const canRead = ({ steps, calls, text }: { steps: number; calls: number; text: string }): boolean => steps > 0 || calls > 0 || text.trim() !== '';

/** What makes the rules see less than the agent did, and what to do about it. */
function warningsOf(turns: TurnTrace[]): string[] {
  const unread = turns.filter(({ trace, error }) => error === undefined && !canRead({ steps: trace.steps, calls: trace.toolCalls.length, text: trace.text }));
  const silent = turns.filter((turn) => !unread.includes(turn) && turn.asked === undefined && turn.trace.text === '');
  const joined = turns.filter(({ conversations }) => conversations > 1);
  const cut = turns.filter(({ open }, index) => open.length > 0 && turns.some(({ answered }, other) => other !== index && open.some((id) => answered.includes(id))));
  return [
    ...(unread.length > 0 ? [`${unread.length} trace(s) have no call of a model or a tool that wrongturn can read, so no rule was held against them. See https://wrongturn.westringia.com/send/`] : []),
    ...(silent.length > 0 ? [`${silent.length} trace(s) do not say what was asked and answered. Many libraries leave that out until you turn it on. In Python: OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT=SPAN_ONLY`] : []),
    ...(joined.length > 0 ? [`${joined.length} trace(s) hold more than one conversation, and each was read as one. Often a second tracer joins them, such as Langfuse's CallbackHandler. Take that out, or start a new trace for each message of a user`] : []),
    ...(cut.length > 0 ? [`${cut.length} trace(s) stop where the agent calls a tool, and another trace goes on from there. Put one span around everything that a message of a user leads to, or rules see only pieces`] : []),
  ];
}

const inOneLine = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1)}…` : line;
};

/** Groups in the order in which they first come. */
function groups<T>(all: T[], keyOf: (one: T) => string): T[][] {
  const found = new Map<string, T[]>();
  for (const one of all) {
    const key = keyOf(one);
    const group = found.get(key);
    if (group) group.push(one);
    else found.set(key, [one]);
  }
  return [...found.values()];
}

/** Every conversation as a case with one run, and every service as an eval, so that they can be looked at and checked like one. */
export function resultsOf(spans: AgentSpan[]): EvalResult[] {
  // A batch can be sent twice.
  const once = [...new Map(spans.map((span) => [`${span.traceId} ${span.id}`, span])).values()];
  const turns = groups(once, ({ traceId }) => traceId).map((trace, index) => ({ ...turnOf(trace), index }))
    // With a stand-in for the model, two turns can start in the same millisecond. The later one was sent more.
    .sort((a, b) => a.start - b.start || a.read - b.read);

  return groups(turns, ({ service }) => service).map((ofService): EvalResult => {
    const titles = new Set<string>();
    const cases = groups(ofService, ({ conversation, index }) => (conversation === undefined ? `trace ${index}` : `conversation ${conversation}`)).map((conversation): CaseResult => {
      const said = conversation.flatMap(({ asked }) => asked ?? []);
      const title = inOneLine(said[0] ?? '') || 'no message in the trace';
      let id = title;
      for (let next = 2; titles.has(id); next++) id = `${title} (${next})`;
      titles.add(id);
      const failed = conversation.find(({ error }) => error !== undefined);
      const { output, trace } = conversationRun(conversation.map(({ asked, trace }) => ({ asked, loops: [trace], reply: trace })));
      return {
        id,
        input: said.length > 1 ? said : said[0],
        expected: undefined,
        traceId: conversation[0]!.traceId,
        runs: [{
          run: 0,
          // Without the time in which the user read and wrote.
          durationMs: Math.round(conversation.reduce((sum, { start, end }) => sum + end - start, 0)),
          output,
          ...(failed ? { error: failed.error } : {}),
          trace,
          scores: [],
        }],
      };
    });
    return {
      name: ofService[0]!.service,
      startedAt: new Date(ofService[0]!.start).toISOString(),
      model: 'production',
      cases,
      skippedJudges: [],
      warnings: warningsOf(ofService),
    };
  });
}
