import { MaxTurnsExceededError, RunResult, Runner } from '@openai/agents';
import type { AgentTrace, TaskContext, ToolCall } from 'wrongturn';
import { type AirlineAgentContext, startConversation, takeTurn } from '../../index.ts';
import type { AirlineInput } from './cases.ts';
import { scriptedModel } from './scripted-model.ts';

export const SCRIPTED = 'scripted';

/** What the SDK gives the model when a tool throws, unless the tool has its own `errorFunction`. */
const TOOL_ERROR = 'An error occurred while running the tool.';

export interface AirlineRun extends AgentTrace {
  /** What `update_seat` left behind. */
  context: AirlineAgentContext;
  /** The agent's reply to each customer message. */
  replies: string[];
}

function runnerFor({ script }: AirlineInput, modelId: string | undefined): Runner {
  // Tracing would upload each run to OpenAI's dashboard.
  if (modelId === SCRIPTED) {
    const model = scriptedModel(script);
    return new Runner({ tracingDisabled: true, modelProvider: { getModel: () => model } });
  }
  return new Runner({ tracingDisabled: true, ...(modelId && { model: modelId }) });
}

/** The SDK throws at its turn limit. The run so far is on the error, and is still worth scoring. */
async function resultOf(turn: ReturnType<typeof takeTurn>) {
  try {
    return { result: await turn, finishReason: 'stop' };
  } catch (error) {
    if (!(error instanceof MaxTurnsExceededError) || !error.state) throw error;
    return { result: new RunResult(error.state), finishReason: 'tool-calls' };
  }
}

function inputOf(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return json;
  }
}

/** Tool calls and handoffs of one turn, in order. `before` is the number of model replies in earlier turns. */
function callsOf(result: Pick<RunResult<any, any>, 'newItems' | 'rawResponses'>, before: number): ToolCall[] {
  const calls: ToolCall[] = [];
  result.rawResponses.forEach((response, index) => {
    for (const item of response.output) {
      if (item.type !== 'function_call') continue;
      const { callId, name, arguments: json } = item;
      calls.push({ id: callId, step: before + index + 1, name, input: inputOf(json) });
    }
  });
  for (const item of result.newItems) {
    if (item.type !== 'tool_call_output_item' && item.type !== 'handoff_output_item') continue;
    if (item.rawItem.type !== 'function_call_result') continue;
    const { callId } = item.rawItem;
    const call = calls.find(({ id }) => id === callId);
    if (!call) continue;
    const output = item.type === 'handoff_output_item' ? item.targetAgent.name : item.output;
    if (output === TOOL_ERROR) call.error = output;
    else call.output = structuredClone(output);
  }
  return calls;
}

/** One conversation through the production `takeTurn`. The seat lives in its context, new for each run. */
export async function runAirline(input: AirlineInput, { modelId }: TaskContext): Promise<AirlineRun> {
  const runner = runnerFor(input, modelId);
  const conversation = startConversation();
  const run: AirlineRun = {
    toolCalls: [],
    text: '',
    steps: 0,
    finishReason: null,
    timedOut: false,
    usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    modelId,
    context: conversation.context,
    replies: [],
  };

  for (const message of input.turns) {
    const { result, finishReason } = await resultOf(takeTurn(conversation, message, runner));
    run.toolCalls.push(...callsOf(result, run.steps));
    run.steps += result.rawResponses.length;
    run.finishReason = finishReason;
    for (const { usage } of result.rawResponses) {
      run.usage!.inputTokens += usage.inputTokens;
      run.usage!.outputTokens += usage.outputTokens;
      for (const details of usage.inputTokensDetails) {
        run.usage!.cachedInputTokens += Number(details.cached_tokens ?? 0);
      }
    }
    run.text = finishReason === 'stop' ? String(result.finalOutput ?? '') : '';
    run.replies.push(run.text);
    if (finishReason !== 'stop') break;
  }
  return run;
}
