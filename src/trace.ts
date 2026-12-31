import type { AgentTrace, PathStop, RunTrace, Sent, TokenUsage, Turn } from './types.js';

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

/** Pictures and files by their size. Their bytes would fill the saved run and tell nobody anything. */
export function withoutBytes(_key: string, value: unknown): unknown {
  if (ArrayBuffer.isView(value)) return `[${value.byteLength} bytes]`;
  const buffer = value as { type?: unknown; data?: unknown } | null;
  if (typeof value === 'object' && buffer?.type === 'Buffer' && Array.isArray(buffer.data)) return `[${buffer.data.length} bytes]`;
  return value;
}

/** Keeps what each step sent and no step before had, because every step sends the whole conversation again. */
export function sentRecorder() {
  const seen = new Map<string, number>();
  const sent: Sent[] = [];
  return {
    sent,
    add(step: number, messages: Sent['messages']): void {
      const counts = new Map<string, number>();
      const fresh = messages.flatMap((message) => {
        let text: string;
        try {
          text = JSON.stringify(message, withoutBytes);
        } catch {
          text = JSON.stringify({ role: message.role, content: String(message.content) });
        }
        // Counted, so that a message said twice is there twice.
        const count = (counts.get(text) ?? 0) + 1;
        counts.set(text, count);
        if (count <= (seen.get(text) ?? 0)) return [];
        seen.set(text, count);
        return [JSON.parse(text) as Sent['messages'][number]];
      });
      if (fresh.length > 0) sent.push({ step, messages: fresh });
    },
  };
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

  let offset = 0;
  const sent = traces.flatMap((trace) => {
    const before = offset;
    offset += trace.steps;
    return (trace.sent ?? []).map((one) => ({ ...one, step: one.step + before }));
  });

  const run: RunTrace = {
    steps: stepsBefore,
    tools: traces.flatMap((trace) => trace.toolCalls.map((call) => call.name)),
    calls,
    ...(sent.length > 0 ? { sent } : {}),
    modelId: traces.find((trace) => trace.modelId)?.modelId,
  };

  if (usages.length > 0) {
    run.usage = {
      inputTokens: total((usage) => usage.inputTokens),
      cachedInputTokens: total((usage) => usage.cachedInputTokens ?? 0),
      outputTokens: total((usage) => usage.outputTokens),
    };
  }

  return run;
}

/** The turns of a conversation as one run, with all that was said in it. A turn can have more than one loop in it, and the last one gave the reply. */
export function conversationRun(turns: { asked?: string; loops: AgentTrace[]; reply: Pick<AgentTrace, 'text' | 'finishReason'> }[]) {
  const trace = traceOf(...turns.flatMap(({ loops }) => loops));
  // Every turn sends the ones before it again.
  const { sent, add } = sentRecorder();
  for (const { step, messages } of trace.sent ?? []) add(step, messages);
  let step = 0;
  const said = turns.map(({ asked, loops, reply: { text, finishReason } }): Turn => {
    step += loops.reduce((sum, { steps }) => sum + steps, 0);
    return { ...(asked !== undefined ? { asked } : {}), step, text, finishReason };
  });
  const { text = '', finishReason = null } = said.at(-1) ?? {};
  return { output: { text, finishReason, turns: said }, trace: { ...trace, sent } };
}

