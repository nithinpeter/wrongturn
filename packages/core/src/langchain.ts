/**
 * The LangChain and LangGraph adapter: a run of any runnable as an
 * `AgentTrace`, and a judge. It listens through LangChain's callbacks, so it
 * sees every model call, tool and graph node, also those that leave nothing in
 * the final state. It imports nothing from LangChain.
 */
import type { StandardSchemaV1 } from '@standard-schema/spec';

import { fail, pass } from './define.js';
import { messageOf } from './message-of.js';
import { sentRecorder, withTrace } from './trace.js';
import type { AgentTrace, GraphNode, Judge, TokenUsage, ToolCall } from './types.js';

interface Message {
  content?: unknown;
  text?: unknown;
  tool_calls?: { id?: string; name: string; args: unknown }[];
  usage_metadata?: { input_tokens?: number; output_tokens?: number; input_token_details?: { cache_read?: number } };
  status?: string;
  tool_call_id?: string;
}

type Metadata = Record<string, unknown> | undefined;

/** What to pass on to `invoke`, `stream` or `streamEvents`. */
export interface RecordingConfig {
  // LangChain's own type for these cannot be named without depending on it.
  callbacks: any[];
  signal?: AbortSignal;
}

export interface RecordOptions {
  /** In milliseconds. A run that is cut off returns what it did until then. */
  timeout?: number;
}

function snapshot(value: unknown): unknown {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? undefined : JSON.parse(json);
  } catch {
    return String(value);
  }
}

function textOf(message: Message | undefined): string {
  if (typeof message?.content === 'string') return message.content;
  return typeof message?.text === 'string' ? message.text : '';
}

const isMessage = (value: unknown): value is Message =>
  typeof value === 'object' && value !== null && 'content' in value && 'tool_call_id' in value;

function parsed(input: unknown): unknown {
  if (typeof input !== 'string') return snapshot(input);
  try {
    return JSON.parse(input);
  } catch {
    return input;
  }
}

/** Messages are long and hold LangChain's own fields. Their text and calls are what a person reads. */
function readableState(state: unknown): unknown {
  if (Array.isArray(state)) return state.map(readableState);
  if (typeof state !== 'object' || state === null) return state;
  const message = state as Message & { getType?: () => string; _getType?: () => string };
  const type = message.getType ?? message._getType;
  if (typeof type === 'function' && 'content' in message) {
    return {
      type: type.call(message),
      content: message.content,
      ...(message.tool_calls?.length ? { tool_calls: message.tool_calls.map(({ name, args }) => ({ name, args })) } : {}),
    };
  }
  return Object.fromEntries(Object.entries(state).map(([key, value]) => [key, readableState(value)]));
}

/**
 * Runs `run` and records it. Pass the config on to the graph, chain or agent:
 * `recordRun((config) => graph.invoke(input, config))`. `result` is what `run` returned.
 */
export async function recordRun<Result>(
  run: (config: RecordingConfig) => PromiseLike<Result>,
  { timeout }: RecordOptions = {}
): Promise<AgentTrace & { result?: Result }> {
  const usage: TokenUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
  const calls: ToolCall[] = [];
  const nodes: GraphNode[] = [];
  const { sent, add } = sentRecorder();
  let steps = 0;
  let counted = false;
  let modelId: string | undefined;
  let last: Message | undefined;
  let done = false;

  const startedAt = new Map<string, number>();
  const stepOf = new Map<string, number>();
  const structured = new Set<string>();
  const callOf = new Map<string, ToolCall>();
  const nodeOf = new Map<string, GraphNode>();
  const elapsed = (runId: string) => Math.round(performance.now() - (startedAt.get(runId) ?? performance.now()));

  const listener = {
    name: 'wrongturn',
    awaitHandlers: true,

    handleChatModelStart(_model: unknown, batches: any, runId: string, _parent?: string, extra?: any, _tags?: string[], metadata?: Metadata) {
      if (done) return;
      stepOf.set(runId, ++steps);
      const messages = (batches?.[0] ?? []) as (Message & { getType?: () => string })[];
      add(steps, messages.map((message) => ({
        role: message.getType?.() ?? 'message',
        content: message.tool_calls?.length ? { text: message.content, calls: message.tool_calls.map(({ name, args }) => ({ name, args })) } : message.content,
      })));
      const named = metadata?.ls_model_name ?? extra?.invocation_params?.model;
      if (typeof named === 'string') modelId = named;
      // `withStructuredOutput` asks for its answer as a call the model has to make, and no tool runs.
      const forced = extra?.invocation_params?.tool_choice;
      if (typeof (forced?.function?.name ?? forced?.name) === 'string') structured.add(runId);
    },

    handleLLMEnd(output: any, runId: string) {
      if (done) return;
      const message: Message | undefined = output?.generations?.[0]?.[0]?.message;
      if (!message) return;
      const used = message.usage_metadata;
      if (used) {
        counted = true;
        usage.inputTokens += used.input_tokens ?? 0;
        usage.outputTokens += used.output_tokens ?? 0;
        usage.cachedInputTokens += used.input_token_details?.cache_read ?? 0;
      }
      if (structured.has(runId)) return;
      last = message;
      const step = stepOf.get(runId) ?? steps;
      for (const { id, name, args } of message.tool_calls ?? []) {
        calls.push({ id: id ?? `${step}-${name}-${calls.length}`, step, name, input: snapshot(args) });
      }
    },

    handleToolStart(tool: any, input: string, runId: string, _parent?: string, _tags?: string[], _metadata?: Metadata, runName?: string, toolCallId?: string) {
      if (done) return;
      startedAt.set(runId, performance.now());
      const name = runName ?? tool?.name ?? 'tool';
      const waiting = (call: ToolCall) => ![...callOf.values()].includes(call);
      let call =
        calls.find(({ id }) => toolCallId !== undefined && id === toolCallId) ??
        calls.find((one) => toolCallId === undefined && one.name === name && waiting(one));
      if (!call) {
        // A node that calls a tool itself, without a model asking for it.
        call = { id: toolCallId ?? runId, step: Math.max(steps, 1), name, input: parsed(input) };
        calls.push(call);
      }
      callOf.set(runId, call);
    },

    handleToolEnd(output: unknown, runId: string) {
      const call = callOf.get(runId);
      if (done || !call) return;
      call.durationMs = elapsed(runId);
      if (isMessage(output) && output.status === 'error') call.error = textOf(output);
      else call.output = isMessage(output) ? parsed(output.content) : snapshot(output);
    },

    handleToolError(error: unknown, runId: string) {
      const call = callOf.get(runId);
      if (done || !call) return;
      call.durationMs = elapsed(runId);
      call.error = messageOf(error);
    },

    handleChainStart(_chain: unknown, _inputs: unknown, runId: string, _parent?: string, _tags?: string[], metadata?: Metadata, _type?: string, runName?: string) {
      const name = metadata?.langgraph_node;
      if (done || typeof name !== 'string' || name !== runName || name.startsWith('__')) return;
      startedAt.set(runId, performance.now());
      // A model asks for calls in one node, and another node makes them.
      const made = new Set(callOf.values()).size;
      const node: GraphNode = { name, afterCalls: made, step: steps + 1 };
      nodes.push(node);
      nodeOf.set(runId, node);
    },

    handleChainEnd(outputs: unknown, runId: string) {
      const node = nodeOf.get(runId);
      if (done || !node) return;
      node.durationMs = elapsed(runId);
      node.output = snapshot(readableState(outputs));
    },

    handleChainError(error: unknown, runId: string) {
      const node = nodeOf.get(runId);
      if (done || !node) return;
      node.durationMs = elapsed(runId);
      node.error = messageOf(error);
    },
  };

  const trace = (timedOut: boolean): AgentTrace => {
    // What is abandoned may still report, and must not change what was returned.
    done = true;
    const unfinished = last?.tool_calls?.some(({ id }) => {
      const call = calls.find((one) => one.id === id);
      return call !== undefined && call.output === undefined && call.error === undefined;
    });
    return {
      toolCalls: calls,
      ...(nodes.length > 0 ? { nodes } : {}),
      sent,
      text: textOf(last),
      steps,
      finishReason: timedOut ? null : unfinished ? 'tool-calls' : 'stop',
      timedOut,
      ...(counted ? { usage } : {}),
      modelId,
    };
  };

  const abort = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const TIMED_OUT = Symbol('timed out');
  const limit = new Promise<typeof TIMED_OUT>((resolve) => {
    if (timeout !== undefined) timer = setTimeout(() => resolve(TIMED_OUT), timeout);
  });

  try {
    const running = Promise.resolve(run({ callbacks: [listener], ...(timeout !== undefined ? { signal: abort.signal } : {}) }));
    const result = await Promise.race([running, limit]);
    if (result !== TIMED_OUT) return { ...trace(false), result: result as Result };

    const cutOff = trace(true);
    for (const call of calls) {
      if (call.output === undefined) call.error ??= 'still running when the run timed out';
    }
    running.catch(() => {});
    abort.abort();
    return cutOff;
  } catch (error) {
    // LangGraph throws at its step limit. That is a way for an agent to go wrong, not for the eval.
    if (error instanceof Error && error.name === 'GraphRecursionError') return { ...trace(false), finishReason: 'tool-calls' };
    throw withTrace(error, trace(false));
  } finally {
    clearTimeout(timer);
  }
}

export interface JudgeOptions {
  /** Any chat model: `new ChatOpenAI({ ... })`. */
  model: { invoke(prompt: string, options?: any): PromiseLike<unknown> };
  /** Recorded with the results and checked against the family of the model it judges. */
  modelId: string;
}

function jsonIn(text: string): unknown {
  const from = text.search(/[[{]/);
  const to = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (from === -1 || to < from) throw new Error(`No JSON in the reply: ${text.slice(0, 200)}`);
  return JSON.parse(text.slice(from, to + 1));
}

export function createJudge({ model, modelId }: JudgeOptions): Judge {
  const reply = async (prompt: string) => {
    const message = (await model.invoke(prompt)) as Message;
    const parts = Array.isArray(message.content) ? message.content : [];
    return textOf(message) || parts.map((part) => (part as { text?: string }).text ?? '').join('');
  };

  return {
    modelId,
    async ask<T>(prompt: string, schema: StandardSchemaV1<unknown, T>): Promise<T> {
      const checked = await schema['~standard'].validate(jsonIn(await reply(prompt)));
      if (checked.issues) throw new Error(checked.issues.map(({ message }) => message).join('; '));
      return checked.value;
    },
    async passFail(prompt) {
      const text = await reply(
        `${prompt}\n\nReply with ONLY a JSON object: { "verdict": "pass" | "fail", "reason": "<1-2 sentences>" }`
      );
      const { verdict, reason } = jsonIn(text) as { verdict?: unknown; reason?: unknown };
      const said = String(verdict).toLowerCase();
      if ((said !== 'pass' && said !== 'fail') || typeof reason !== 'string') {
        throw new Error(`Not a verdict: ${text.slice(0, 200)}`);
      }
      return said === 'pass' ? pass(reason) : fail(reason);
    },
  };
}
