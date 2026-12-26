import type { AgentTrace, PathStop, RunTrace, TokenUsage } from './types.js';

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

/** `error`, carrying what the agent did before it threw. The runner keeps that with the failed run. */
export function withTrace(error: unknown, trace: AgentTrace): unknown {
  try {
    if (error instanceof Error && !('trace' in error)) Object.defineProperty(error, 'trace', { value: trace, configurable: true });
  } catch {
    // A frozen error is still the error.
  }
  return error;
}

/** Tool calls in order, with each graph node in front of the calls made after it started. */
function pathOf({ toolCalls, nodes = [] }: AgentTrace): PathStop[] {
  const nodesAt = (index: number) =>
    nodes
      .filter(({ afterCalls }) => afterCalls === index)
      .map(({ afterCalls: _place, ...node }): PathStop => ({ ...node, kind: 'node' }));
  return [...toolCalls.flatMap((call, index) => [...nodesAt(index), call]), ...nodesAt(toolCalls.length)];
}

/** One or more agent loops as one run: steps and tokens summed, calls in order. */
export function traceOf(...traces: AgentTrace[]): RunTrace {
  const usages = traces.flatMap((trace) => trace.usage ?? []);
  const total = (pick: (usage: TokenUsage) => number) =>
    usages.reduce((sum, usage) => sum + pick(usage), 0);

  // Numbered on from the loops before, so that steps do not repeat.
  let stepsBefore = 0;
  const calls = traces.flatMap((trace) => {
    const offset = stepsBefore;
    stepsBefore += trace.steps;
    return pathOf(trace).map((stop) => ({ ...stop, step: stop.step + offset }));
  });

  const run: RunTrace = {
    steps: stepsBefore,
    tools: traces.flatMap((trace) => trace.toolCalls.map((call) => call.name)),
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
