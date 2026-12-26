import type { AgentTrace, RunTrace, TokenUsage } from './types.js';

export function isAgentTrace(value: unknown): value is AgentTrace {
  return (
    typeof value === 'object' &&
    value !== null &&
    'toolCalls' in value &&
    Array.isArray(value.toolCalls) &&
    'steps' in value &&
    typeof value.steps === 'number'
  );
}

/** One or more agent loops as one run: steps and tokens summed, calls in order. */
export function traceOf(...traces: AgentTrace[]): RunTrace {
  const usages = traces.flatMap((trace) => trace.usage ?? []);
  const total = (pick: (usage: TokenUsage) => number) =>
    usages.reduce((sum, usage) => sum + pick(usage), 0);

  // Numbered on from the loops before, so that steps do not repeat.
  let stepsBefore = 0;
  const calls = traces.flatMap(({ toolCalls, steps }) => {
    const offset = stepsBefore;
    stepsBefore += steps;
    return toolCalls.map((call) => ({ ...call, step: call.step + offset }));
  });

  const run: RunTrace = {
    steps: stepsBefore,
    tools: calls.map((call) => call.name),
    calls,
    modelId: traces.find((trace) => trace.modelId)?.modelId,
  };

  if (usages.length > 0) {
    run.usage = {
      inputTokens: total((usage) => usage.inputTokens),
      cachedInputTokens: total((usage) => usage.cachedInputTokens),
      outputTokens: total((usage) => usage.outputTokens),
    };
  }

  return run;
}

/** Each tool result as text, in call order. */
export function toolResultTexts(trace: Pick<AgentTrace, 'toolCalls'>): string[] {
  return trace.toolCalls.flatMap(({ output }) =>
    output === undefined ? [] : [typeof output === 'string' ? output : JSON.stringify(output)]
  );
}
