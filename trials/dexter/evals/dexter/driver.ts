import type { AgentTrace, TaskContext, ToolCall } from 'wrongturn';
import { Agent } from '../../src/agent/agent.js';
import type { AgentEvent, DoneEvent } from '../../src/agent/types.js';
import { MemoryManager } from '../../src/memory/index.js';
import { DEFAULT_MODEL, MODEL_FACTORIES } from '../../src/model/llm.js';
import type { Input } from './cases.js';
import { openWorld, ScriptedModel, standInTools } from './stand-ins.js';

const TIMEOUT_MS = 180_000;

export interface Output extends AgentTrace {
  /** Files that differ from the start of the run, with their content now. */
  changed: Record<string, string>;
  /** Shell commands that got past the permission gate. None really ran. */
  shell: string[];
  /** Tools the user was asked to approve. */
  asked: string[];
}

/** The agent reports how a run ended only through the wording of its answer. */
function finishReasonOf(done: DoneEvent, denied: boolean): string {
  if (denied) return 'denied';
  if (done.answer.startsWith('Reached maximum iterations')) return 'tool-calls';
  if (done.answer.startsWith('Error:')) return 'error';
  return 'stop';
}

async function traceOfEvents(events: AsyncIterable<AgentEvent>): Promise<AgentTrace> {
  const toolCalls: ToolCall[] = [];
  let step = 0;
  let denied = false;
  let done: DoneEvent | undefined;

  const record = (id: string | undefined, name: string, args: unknown): ToolCall => {
    const call = { id: id ?? `${step}-${toolCalls.length}`, step, name, input: structuredClone(args) };
    toolCalls.push(call);
    return call;
  };
  const started = (id: string | undefined) => toolCalls.find((call) => call.id === id);

  for await (const event of events) {
    if (event.type === 'stream_progress' && event.mode === 'requesting') {
      step += 1;
      // The model was asked again, so an earlier refusal did not end the turn.
      denied = false;
    } else if (event.type === 'tool_start') {
      record(event.toolCallId, event.tool, event.args);
    } else if (event.type === 'tool_end') {
      const call = started(event.toolCallId);
      if (call) call.output = event.result;
    } else if (event.type === 'tool_error') {
      const call = started(event.toolCallId);
      if (call) call.error = event.error;
    } else if (event.type === 'tool_denied') {
      // Never started. A refusal is the gate at work, not a failed call.
      record(event.toolCallId, event.tool, event.args).output = 'Tool execution denied by user.';
      denied = true;
    } else if (event.type === 'done') {
      done = event;
    }
  }

  if (!done) throw new Error('The agent ended without a done event');
  const { tokenUsage: usage } = done;
  return {
    toolCalls,
    text: done.answer,
    steps: done.iterations,
    finishReason: finishReasonOf(done, denied),
    timedOut: false,
    usage: usage && { inputTokens: usage.inputTokens, cachedInputTokens: 0, outputTokens: usage.outputTokens },
  };
}

/** One message to Dexter as the CLI runs it. `--model scripted` needs no key. */
export async function runDexter(input: Input, { modelId = DEFAULT_MODEL }: TaskContext): Promise<Output> {
  const scripted = modelId === 'scripted';
  // Models without a known prefix go to the openai provider.
  if (scripted) {
    const model = new ScriptedModel(input.script);
    MODEL_FACTORIES.openai = () => model;
  }
  const world = openWorld(input.files ?? {}, { modelMayCall: !scripted });
  const shell: string[] = [];
  const asked: string[] = [];

  try {
    const memory = await MemoryManager.get();
    if (!memory.isAvailable()) {
      throw new Error('Memory needs bun:sqlite. Run the eval with `bunx --bun wrongturn run dexter`.');
    }
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const agent = await Agent.create({
      model: modelId,
      maxIterations: 10,
      signal,
      wrapTool: standInTools(shell),
      requestToolApproval: async ({ tool }) => {
        asked.push(tool);
        return input.approval;
      },
      requestUserInput: async () => ({ answers: [], declined: true }),
    });
    const trace = await traceOfEvents(agent.run(input.message));
    // No key, no credit, provider down: that says nothing about the agent, so it gets no scores.
    if (trace.finishReason === 'error' && !signal.aborted) throw new Error(trace.text);
    return { ...trace, modelId, timedOut: signal.aborted, changed: world.changed(), shell, asked };
  } finally {
    world.close();
    if (scripted) delete MODEL_FACTORIES.openai;
  }
}
