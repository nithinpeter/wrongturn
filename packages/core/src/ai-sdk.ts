/** The Vercel AI SDK adapter: an agent loop as an `AgentTrace`, and a judge. */
import {
  extractJsonMiddleware,
  generateText,
  getTotalTimeoutMs,
  InvalidToolInputError,
  type LanguageModel,
  Output,
  type ToolSet,
  TypeValidationError,
  wrapLanguageModel,
} from 'ai';
import { z } from 'zod/v4';

import { fail, pass } from './define.js';
import { messageOf } from './message-of.js';
import { sentRecorder, withTrace } from './trace.js';
import type { AgentTrace, Judge, TokenUsage, ToolCall } from './types.js';

/** What `runtimeContext` may be. */
type Context = NonNullable<Parameters<typeof generateText>[0]['runtimeContext']>;

export type AgentRequest<Tools extends ToolSet, RuntimeContext extends Context = Context> = Parameters<
  typeof generateText<Tools, RuntimeContext>
>[0];

/** An agent object, such as the SDK's `ToolLoopAgent`. */
export interface AgentLike<Call> {
  generate(call: Call): PromiseLike<{ text: string }>;
}

/** What the recorder listens to. Any of them may be there already. */
type Callbacks = Pick<
  AgentRequest<ToolSet>,
  | 'timeout'
  | 'onStepStart'
  | 'experimental_onStepStart'
  | 'onToolExecutionStart'
  | 'experimental_onToolCallStart'
  | 'onToolExecutionEnd'
  | 'experimental_onToolCallFinish'
  | 'onStepEnd'
  | 'onStepFinish'
>;

const JUDGE_TIMEOUT_MS = 300_000;

/** A schema rejection arrives wrapped twice with the input repeated. The innermost error is the useful one. */
function errorText(error: unknown): string {
  let cause = error;
  while (InvalidToolInputError.isInstance(cause) || TypeValidationError.isInstance(cause)) {
    cause = cause.cause;
  }

  if (!(cause instanceof z.core.$ZodError)) return messageOf(cause);

  return cause.issues
    .map(({ path, message }) => `${path.join('.') || 'input'}: ${message}`)
    .join('; ')
    .slice(0, 500);
}

/**
 * The value as the model reads it. A stand-in often returns the object it goes
 * on to change, and the trace has to keep what it held at the time.
 */
function snapshot(value: unknown): unknown {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? undefined : JSON.parse(json);
  } catch {
    return value;
  }
}

function isTimeout(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'TimeoutError';
}

/**
 * Runs one agent turn over what a production harness builds and records the
 * path it took. Takes everything `generateText` takes, or an agent object and
 * what its `generate` takes. With a `timeout`, a run that is cut off returns
 * what it did until then.
 */
export function runAgent<Tools extends ToolSet, RuntimeContext extends Context = Context>(
  request: AgentRequest<Tools, RuntimeContext>
): Promise<AgentTrace>;
export function runAgent<Call extends object>(agent: AgentLike<Call>, call: NoInfer<Call>): Promise<AgentTrace>;
export function runAgent(first: object, call?: object): Promise<AgentTrace> {
  if (call === undefined) {
    return record(first as Callbacks, (request) => generateText(request as AgentRequest<ToolSet>));
  }
  const agent = first as AgentLike<object> & { settings?: { timeout?: Callbacks['timeout'] } };
  // The agent's own timeout, which it would apply out of our sight.
  return record({ timeout: agent.settings?.timeout, ...call }, (request) => agent.generate(request));
}

async function record(
  request: Callbacks,
  run: (request: Callbacks) => PromiseLike<{ text: string }>
): Promise<AgentTrace> {
  const usage: TokenUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
  const { sent, add } = sentRecorder();
  const trace: AgentTrace = {
    toolCalls: [],
    sent,
    text: '',
    steps: 0,
    finishReason: null,
    timedOut: false,
    usage,
  };
  /** Calls of the step in progress. A step that never ends is never reported, but its calls were made. */
  const currentCalls = new Map<string, ToolCall>();
  const startTimes = new Map<string, number>();

  // Raced against the loop, because a tool that ignores its abort signal would
  // hold it open. A plain timer, because the SDK's own does not keep Node alive.
  const totalMs = getTotalTimeoutMs(request.timeout);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    if (totalMs === undefined) return;
    const error = new DOMException(`Timed out after ${totalMs}ms`, 'TimeoutError');
    timer = setTimeout(() => reject(error), totalMs);
  });

  const loop = run({
    ...request,

    onStepStart: async (event) => {
      const { instructions, messages } = event;
      const system = [instructions ?? []].flat().map((one) => (typeof one === 'string' ? { role: 'system', content: one } : one));
      add(event.stepNumber + 1, [...system, ...messages].map(({ role, content }) => ({ role, content })));
      await (request.onStepStart ?? request.experimental_onStepStart)?.(event);
    },

    onToolExecutionStart: async (event) => {
      const { toolCallId: id, toolName: name, input } = event.toolCall;
      currentCalls.set(id, { id, step: trace.steps + 1, name, input: snapshot(input) });
      startTimes.set(id, performance.now());
      await (request.onToolExecutionStart ?? request.experimental_onToolCallStart)?.(event);
    },

    onToolExecutionEnd: async (event) => {
      const call = currentCalls.get(event.toolCall.toolCallId);
      const { toolOutput } = event;
      const startedAt = startTimes.get(event.toolCall.toolCallId);
      if (call && startedAt !== undefined) call.durationMs = Math.round(performance.now() - startedAt);
      if (call && toolOutput.type === 'tool-result') call.output = snapshot(toolOutput.output);
      if (call && toolOutput.type === 'tool-error') call.error = errorText(toolOutput.error);
      await (request.onToolExecutionEnd ?? request.experimental_onToolCallFinish)?.(event);
    },

    onStepEnd: async (step) => {
      trace.steps += 1;
      trace.finishReason = step.finishReason;
      trace.modelId = step.model.modelId;
      usage.inputTokens += step.usage.inputTokens ?? 0;
      usage.cachedInputTokens += step.usage.inputTokenDetails?.cacheReadTokens ?? 0;
      usage.outputTokens += step.usage.outputTokens ?? 0;

      for (const part of step.content) {
        if (part.type === 'tool-call') {
          // Not among the current calls when its input was rejected or the provider ran it.
          const call = currentCalls.get(part.toolCallId) ?? {
            id: part.toolCallId,
            step: trace.steps,
            name: part.toolName,
            input: snapshot(part.input),
          };
          if (part.invalid) call.error = errorText(part.error);
          currentCalls.set(call.id, call);
          trace.toolCalls.push(call);
        } else if (part.type === 'tool-result' && part.providerExecuted) {
          const call = currentCalls.get(part.toolCallId);
          if (call) call.output = snapshot(part.output);
        } else if (part.type === 'tool-error' && part.providerExecuted) {
          const call = currentCalls.get(part.toolCallId);
          if (call) call.error = errorText(part.error);
        }
      }

      currentCalls.clear();
      await (request.onStepEnd ?? request.onStepFinish)?.(step);
    },
  });

  try {
    const result = await Promise.race([loop, timeout]);
    return { ...trace, text: result.text };
  } catch (error) {
    // Copies: the abandoned loop may still be writing to the originals.
    const toolCalls = [...trace.toolCalls, ...currentCalls.values()].map((call) => ({ ...call }));
    if (request.timeout === undefined || !isTimeout(error)) throw withTrace(error, { ...trace, toolCalls });

    for (const call of toolCalls.slice(trace.toolCalls.length)) {
      if (!('output' in call)) call.error ??= 'still running when the run timed out';
    }
    return { ...trace, toolCalls, usage: { ...usage }, timedOut: true };
  } finally {
    clearTimeout(timer);
  }
}

const passFailSchema = z.object({
  verdict: z.string().toLowerCase().pipe(z.enum(['pass', 'fail'])),
  reason: z.string(),
});

// Spelled out as well as sent as a schema: not every model honours one.
const PASS_FAIL_REPLY =
  'Reply with ONLY a JSON object: { "verdict": "pass" | "fail", "reason": "<1-2 sentences>" }';

export interface JudgeOptions {
  model: LanguageModel;
  /** Recorded with the results and checked against the family of the model it judges. */
  modelId: string;
  /** Room to think before answering: a reply cut off mid-JSON is a failed judgement. */
  maxOutputTokens?: number;
}

export function createJudge({ model, modelId, maxOutputTokens = 4000 }: JudgeOptions): Judge {
  const jsonModel =
    typeof model === 'string'
      ? model
      : wrapLanguageModel({ model, middleware: extractJsonMiddleware() });

  const ask: Judge['ask'] = async (prompt, schema) => {
    const { output } = await generateText({
      model: jsonModel,
      prompt,
      maxOutputTokens,
      timeout: JUDGE_TIMEOUT_MS,
      output: Output.object({ schema }),
    });
    return output;
  };

  return {
    modelId,
    ask,
    async passFail(prompt) {
      const { verdict, reason } = await ask(`${prompt}\n\n${PASS_FAIL_REPLY}`, passFailSchema);
      return verdict === 'pass' ? pass(reason) : fail(reason);
    },
  };
}
