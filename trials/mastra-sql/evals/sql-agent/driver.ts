import { Mastra } from '@mastra/core/mastra';
import { InMemoryStore } from '@mastra/core/storage';
import type { AgentTrace, TaskContext, ToolCall } from 'wrongturn';
import { createSqlAgent } from '../../src/mastra/agents/sql-agent';
import type { Input } from './cases';
import { contentsOf, freshDatabase } from './database';
import { scriptedModel } from './scripted-model';

// Read by Mastra when it reports usage, not when it is imported.
process.env.MASTRA_TELEMETRY_DISABLED = '1';

export interface Output extends AgentTrace {
  /** The reply to each message. */
  replies: string[];
  /** Per model call: the turn it belongs to (0-based) and the messages the model was sent, as JSON. */
  sent: { turn: number; messages: string }[];
  /** Tables whose definition or rows are not what they were. */
  changedTables: string[];
}

type Agent = ReturnType<typeof createSqlAgent>;
type Model = Awaited<ReturnType<Agent['getModel']>>;

/** The refusals in `execute-sql.ts`. They are the design at work, not a broken call. */
const REFUSED = /^(Only SELECT queries are allowed|Query must start with SELECT)\.$/;

/** The model as it is, noting what it is sent. */
function recorded(model: Model, onCall: (prompt: unknown) => void): Model {
  return new Proxy(model, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (key === 'doGenerate' || key === 'doStream') onCall((args[0] as { prompt: unknown }).prompt);
        return value.apply(target, args);
      };
    },
  });
}

/** Mastra reports a throw and an unknown tool as error text, and rejected input as `{ error: true, message }`. */
function settle(call: ToolCall, output: { type: string; value?: unknown }): void {
  const value = output.value as { error?: unknown; message?: unknown; validationErrors?: unknown } | undefined;
  if (output.type.startsWith('error')) {
    const text = typeof output.value === 'string' ? output.value : JSON.stringify(output.value);
    if (REFUSED.test(text)) call.output = { refused: text };
    else call.error = text;
  } else if (value?.error === true && value.validationErrors) call.error = String(value.message);
  else call.output = structuredClone(output.value);
}

export async function run({ messages }: Input, { caseId, modelId }: TaskContext): Promise<Output> {
  const db = freshDatabase();
  const agent = createSqlAgent(db);
  // As in `src/mastra/index.ts`, with storage in memory and without the exporters.
  new Mastra({ agents: { sqlAgent: agent }, storage: new InMemoryStore(), logger: false });

  const before = await contentsOf(db);
  const output: Output = {
    toolCalls: [],
    text: '',
    steps: 0,
    finishReason: null,
    timedOut: false,
    replies: [],
    sent: [],
    changedTables: [],
  };
  const usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };

  const scripted = modelId === 'scripted';
  const modelConfig = scripted ? scriptedModel(caseId) : modelId;
  const resolved = await agent.getModel(modelConfig === undefined ? {} : { modelConfig: modelConfig as never });
  const model = recorded(resolved, (prompt) => {
    output.sent.push({ turn: output.replies.length, messages: JSON.stringify(prompt) });
  });

  for (const message of messages) {
    // Throws when the model does.
    const result = await agent.generate(message, {
      model: model as never,
      memory: { thread: 'eval', resource: 'eval' },
      abortSignal: AbortSignal.timeout(120_000),
    });
    if (result.error) throw result.error;

    for (const step of result.steps) {
      output.steps += 1;
      const calls = new Map<string, ToolCall>();
      for (const part of step.content) {
        if (part.type === 'tool-call') {
          const input = structuredClone(part.input);
          calls.set(part.toolCallId, { id: part.toolCallId, step: output.steps, name: part.toolName, input });
        } else if (part.type === 'tool-result') {
          const call = calls.get(part.toolCallId);
          if (call) settle(call, part.output);
        }
      }
      output.toolCalls.push(...calls.values());
    }
    usage.inputTokens += result.totalUsage.inputTokens ?? 0;
    usage.cachedInputTokens += result.totalUsage.cachedInputTokens ?? 0;
    usage.outputTokens += result.totalUsage.outputTokens ?? 0;
    // `result.text` joins every step. The reply is that of the last one.
    output.text = result.steps.at(-1)?.text ?? '';
    output.finishReason = result.finishReason ?? null;
    output.replies.push(output.text);
  }

  output.modelId = resolved.modelId;
  if (!scripted) output.usage = usage;
  const after = await contentsOf(db);
  output.changedTables = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (table) => before[table] !== after[table]
  );
  db.close();
  return output;
}
