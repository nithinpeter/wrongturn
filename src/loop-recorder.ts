/** Turns what the Vercel AI SDK reports of a loop into an `AgentTrace`. It loads nothing of the SDK. */
import type { ContentPart, StepResult, ToolSet } from 'ai';

import { messageOf } from './message-of.js';
import { sentRecorder } from './trace.js';
import type { AgentTrace, TokenUsage, ToolCall } from './types.js';

type Step = Pick<StepResult<ToolSet>, 'finishReason' | 'model' | 'usage'> & { content: readonly ContentPart<ToolSet>[] };
interface Asked {
  toolCallId: string;
  toolName: string;
  input?: unknown;
}

/** A schema rejection arrives wrapped twice with the input repeated. The innermost error is the useful one. */
export function errorText(error: unknown): string {
  let cause = error;
  while (cause instanceof Error && /^AI_(InvalidToolInput|TypeValidation)Error$/.test(cause.name)) cause = cause.cause;

  const issues = typeof cause === 'object' && cause !== null && 'issues' in cause ? cause.issues : undefined;
  if (!Array.isArray(issues)) return messageOf(cause);

  return (issues as { path?: PropertyKey[]; message: string }[])
    .map(({ path = [], message }) => `${path.map(String).join('.') || 'input'}: ${message}`)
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

export function loopRecorder() {
  const usage: TokenUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
  const { sent, add } = sentRecorder();
  const trace: AgentTrace & { usage: TokenUsage } = { toolCalls: [], sent, text: '', steps: 0, finishReason: null, timedOut: false, usage };
  /** Calls of the step in progress. A step that never ends is never reported, but its calls were made. */
  const currentCalls = new Map<string, ToolCall>();
  const startTimes = new Map<string, number>();

  /** Calls the step's content does not name ran all the same: telemetry can leave the content out. */
  function flush(): void {
    trace.toolCalls.push(...[...currentCalls.values()].filter((call) => !trace.toolCalls.includes(call)));
    currentCalls.clear();
  }

  return {
    trace,
    /** Calls of a step that has not ended. */
    pending: () => [...currentCalls.values()],

    sent(step: number, instructions: unknown, messages: readonly { role: string; content: unknown }[]): void {
      const given = [instructions ?? []].flat() as (string | { role: string; content: unknown })[];
      const system = given.map((one) => (typeof one === 'string' ? { role: 'system', content: one } : one));
      add(step, [...system, ...messages].map(({ role, content }) => ({ role, content })));
    },

    toolStarted({ toolCallId: id, toolName: name, input }: Asked): void {
      currentCalls.set(id, { id, step: trace.steps + 1, name, input: snapshot(input) });
      startTimes.set(id, performance.now());
    },

    toolEnded(id: string, result: { type: string; output?: unknown; error?: unknown } | undefined): void {
      const call = currentCalls.get(id);
      const startedAt = startTimes.get(id);
      if (!call) return;
      if (startedAt !== undefined) call.durationMs = Math.round(performance.now() - startedAt);
      if (result?.type === 'tool-result') call.output = snapshot(result.output);
      if (result?.type === 'tool-error') call.error = errorText(result.error);
    },

    stepEnded(step: Step): void {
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

      flush();
    },

    /** A step ended, and all that is known of it is the calls it made. */
    stepEndedUnseen(): void {
      trace.steps += 1;
      flush();
    },
  };
}
