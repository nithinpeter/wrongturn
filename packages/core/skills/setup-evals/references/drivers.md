# Drivers

The runner needs an object in the shape of `AgentTrace`. Where it came from does not matter:

```ts
import type { AgentTrace } from 'wrongturn';
// { toolCalls: { id, step, name, input, output?, error? }[],
//   text, steps, finishReason, timedOut, usage?, modelId? }
```

- `step` is 1-based: which model reply asked for the call.
- `error` is set, and `output` is not, when a call threw or its input was rejected. **Find out how the harness reports a failed tool.** Many turn it into ordinary text such as `Error executing tool: ...`, and then the driver has to recognise that text.
- `finishReason` is `'stop'` when the agent finished with a reply, and `'tool-calls'` when it ran out of steps. Map the provider's words to these.
- `usage` is left out for a scripted model.
- When the agent throws, throw its error on with what happened until then: `throw Object.assign(error, { trace })`. The run keeps its path.
- `structuredClone` inputs, outputs and state that the run may still change.

Record from what the SDK or the harness reports. Do not write a second loop: that is a copy of the harness.

| The project uses | Record from | Script the model with |
|---|---|---|
| [Vercel AI SDK 7](#vercel-ai-sdk) | `runAgent` in `wrongturn/ai-sdk` | `MockLanguageModelV4` in `ai/test` |
| [LangChain, LangGraph](#langchain-and-langgraph) | `recordRun` in `wrongturn/langchain` | `fakeModel` in `@langchain/core/testing` |
| [OpenAI Agents SDK](#openai-agents-sdk) | `rawResponses` and `newItems` | an object with the SDK's `Model` interface |
| [Claude Agent SDK](#claude-agent-sdk) | the messages of `query` | a local server in the place of the API |
| [Mastra](#mastra) | `steps` of the result of `agent.generate` | `MastraLanguageModelV2Mock` in `@mastra/core/test-utils/llm-mock` |
| [A provider's client](#a-providers-client) | the client's requests and responses | a stand-in for the client |
| [A loop that reports events](#a-loop-that-reports-events) | the events | a stand-in where it creates its model |
| Another language | the trace the service reports over HTTP | a test setting in that service |

**No tools at all?** Return `toolCalls: []` and `steps: 1`, and put the decision in the output for your own check.

## Conversations

Run every user message through the same entry point as production and keep what production keeps between turns. Make one trace of them: add the steps so far to each `step`, sum `steps` and `usage`, and take `text` and `finishReason` from the last turn. Keep each reply in the output too.

## A person who approves

The person is a side effect, so script their answers in the case: accept, edit, refuse. Keep three things apart in the output, because agents go wrong between them: what the agent **asked for** (`toolCalls`), what the person **decided**, and what **took effect** (the stand-in's record). Useful checks: nothing took effect without approval, an edit was used in place of the draft, and a refusal ended it. Limit the number of answers, so that a loop ends.

## Vercel AI SDK

```ts
import { runAgent } from 'wrongturn/ai-sdk';

const trace = await runAgent({ ...buildHarness(model, standIns), prompt: input, timeout: 60_000 });
```

It takes what `generateText` takes. This needs `ai` 7. On an older version, build the trace from the `steps` of the result.

## LangChain and LangGraph

Works with any runnable of LangChain.js 1 or LangGraph.js 1. It listens through callbacks, so it also records what leaves nothing in the final state: every model call, tool and graph node.

```ts
import { recordRun } from 'wrongturn/langchain';

async task(input, { modelId }) {
  const graph = buildGraph({ model: chatModel(modelId ?? PRODUCTION_MODEL), ...standIns });
  return recordRun((config) => graph.invoke({ messages: [input] }, config), { timeout: 60_000 });
}
```

Merge `config` into the project's own if it passes one. `result` holds what `invoke` returned, and `nodes` the graph nodes it passed. `createJudge({ model, modelId })` makes a judge from a chat model.

Find out how the project reports a failed tool. A `ToolMessage` with `status: 'error'` and a throw are recorded as errors; a tool that returns `"Error: ..."` as ordinary text is not, so check its output yourself.

Script the model with `fakeModel`. `model.calls` holds the messages of every call, so you can check what the model was sent:

```ts
import { AIMessage } from '@langchain/core/messages';
import { fakeModel } from '@langchain/core/testing';

const model = fakeModel()
  .respondWithTools([{ name: 'lookUp', args: { id: 'A-1' } }])
  .respond(new AIMessage('It shipped on Monday.'));
```

`fakeModel` gives one answer to every `withStructuredOutput`. When a graph asks for several, keep the real chat model and script what the provider answers. Your prompts, schemas and parsing then all run:

```ts
import { ChatOpenAI } from '@langchain/openai';

type Reply = string | { name: string; args: object }[];

/** `sent` collects the requests. */
function scriptedFetch(replies: Reply[], sent: unknown[] = []): typeof fetch {
  let next = 0;
  return async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)));
    const reply = replies[next++];
    if (reply === undefined) throw new Error(`The script has only ${replies.length} replies`);
    const calls = typeof reply === 'string' ? undefined : reply.map(({ name, args }, index) => ({
      id: `call-${next}-${index}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    }));
    const message = { role: 'assistant', content: calls ? null : reply, tool_calls: calls };
    return Response.json({ id: 'x', object: 'chat.completion', model: 'scripted', choices: [{ index: 0, message, finish_reason: calls ? 'tool_calls' : 'stop' }] });
  };
}

const model = new ChatOpenAI({
  model: 'gpt-5.4',
  apiKey: 'none',
  configuration: { fetch: scriptedFetch([[{ name: 'category', args: { category: 'News' } }], '{"tone":"dry"}', 'Done.']) },
});
```

With `method: 'functionCalling'` the answer is a call with the `name` you gave the schema. Otherwise it is JSON as text.

An interrupt needs a checkpointer and a loop in the driver, with a new `MemorySaver` for each run:

```ts
import { Command, MemorySaver } from '@langchain/langgraph';

const config = { configurable: { thread_id: 'eval' } };
let state = await graph.invoke(input, config); // compiled with { checkpointer: new MemorySaver() }
while (state.__interrupt__?.length) {
  state = await graph.invoke(new Command({ resume: answerTo(state.__interrupt__[0].value) }), config);
}
```

## OpenAI Agents SDK

It uploads traces to OpenAI unless `tracingDisabled` is set. It answers a tool that threw with a fixed text, and it throws at the turn limit, with the run so far on the error.

```ts
import { MaxTurnsExceededError, RunResult } from '@openai/agents';
import type { AgentTrace, ToolCall } from 'wrongturn';

/** What the SDK tells the model, unless the tool has its own `errorFunction`. */
const FAILED = /^An error occurred while (running the tool|parsing tool arguments)/;

function inputOf(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return json;
  }
}

export async function traceOfRun(running: Promise<RunResult<any, any>>): Promise<AgentTrace> {
  let result: RunResult<any, any>;
  let finishReason = 'stop';
  try {
    result = await running;
  } catch (error) {
    if (!(error instanceof MaxTurnsExceededError) || !error.state) throw error;
    result = new RunResult(error.state);
    finishReason = 'tool-calls';
  }

  const toolCalls: ToolCall[] = [];
  const usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
  result.rawResponses.forEach((response, index) => {
    usage.inputTokens += response.usage.inputTokens;
    usage.outputTokens += response.usage.outputTokens;
    for (const item of response.output) {
      if (item.type !== 'function_call') continue;
      toolCalls.push({ id: item.callId, step: index + 1, name: item.name, input: inputOf(item.arguments) });
    }
  });

  for (const item of result.newItems) {
    if (item.type !== 'tool_call_output_item' && item.type !== 'handoff_output_item') continue;
    if (item.rawItem.type !== 'function_call_result') continue;
    const { callId } = item.rawItem;
    const call = toolCalls.find(({ id }) => id === callId);
    if (!call) continue;
    // A handoff is a call to `transfer_to_<agent>`. Its output is the agent that took over.
    const output = item.type === 'handoff_output_item' ? item.targetAgent.name : item.output;
    if (typeof output === 'string' && FAILED.test(output)) call.error = output;
    else call.output = structuredClone(output);
  }

  const text = finishReason === 'stop' ? String(result.finalOutput ?? '') : '';
  return { toolCalls, text, steps: result.rawResponses.length, finishReason, timedOut: false, usage };
}
```

Script the model through a `Runner`, which production code should accept as an optional argument:

```ts
import { type Model, type ModelRequest, type ModelResponse, Runner, Usage } from '@openai/agents';

export function scriptedRunner(replies: ModelResponse['output'][], requests: ModelRequest[] = []): Runner {
  let next = 0;
  const model: Model = {
    async getResponse(request) {
      requests.push(request); // `request.input` is what the model was sent
      const output = replies[next++];
      if (!output) throw new Error(`The script has only ${replies.length} replies`);
      return { usage: new Usage(), output };
    },
    getStreamedResponse() {
      throw new Error('Not scripted');
    },
  };
  return new Runner({ tracingDisabled: true, modelProvider: { getModel: () => model } });
}

// A call: { type: 'function_call', callId: '1', name: 'lookUp', arguments: '{"id":"A-1"}', status: 'completed' }
// A reply: { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '...' }] }
```

## Claude Agent SDK

`query` starts Claude Code as a child process, and the loop, the built-in tools, the hooks and the skills run there. So let production code take `query` as an optional argument, and pass one that adds to production's options and records what comes back:

- **`env`, built from nothing.** By default the child gets your environment and home directory, and can find a login there that is not the project's. Give it `PATH`, an empty temporary `HOME` and `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, and the project's own `ANTHROPIC_API_KEY`. With no key, stop before the first run.
- **`cwd`, a temporary copy** of the directory the agent works in. `Write`, `Edit` and `Bash` are real, and there is no in-memory version of them.
- **A `PreToolUse` hook that refuses by default.** Allow the tools a case needs, on paths inside the copy. Add it to production's hooks, do not replace them.

Then build the trace from the messages:

- One model reply can arrive as several `assistant` messages with the same `message.id`. Count ids, not messages.
- A tool's result is a `tool_result` block in a `user` message. A refusal by a hook has `is_error` too, so tell it apart by its text.
- `result` ends a turn: `success` is `'stop'` and `error_max_turns` is `'tool-calls'`. A failed model call can also arrive as `success` with `is_error` set: throw then.

**To script the model**, start a small HTTP server on `127.0.0.1` that answers `POST /v1/messages` with the API's streaming events, and set `ANTHROPIC_BASE_URL` to it, with a made-up key and `HTTPS_PROXY` set to a closed port. Everything but the model is then production's. Answer the CLI's own requests, such as a `Warmup` message or one without tools, with any text, and do not count them. Answer an error in the script with a 400, or the run hangs until it times out.

The server also sees the system prompt and the tools as they arrive. **Check that the project's own instructions are among them.** An option that the SDK does not know is ignored in silence.

## Mastra

`agent.generate` takes a `model` for one call, so production code need not change for that. Memory works only with storage: register the agent in a `Mastra` with an `InMemoryStore`, and pass a thread and a resource.

```ts
import type { Agent } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { InMemoryStore } from '@mastra/core/storage';
import { MastraLanguageModelV2Mock } from '@mastra/core/test-utils/llm-mock';
import type { AgentTrace, ToolCall } from 'wrongturn';

type Output = { type: string; value?: any };

export async function runTurn(agent: Agent<any, any, any, any>, message: string, model?: unknown): Promise<AgentTrace> {
  new Mastra({ agents: { agent }, storage: new InMemoryStore(), logger: false }); // once per conversation
  const memory = { thread: 'eval', resource: 'eval' };
  const result = await agent.generate(message, { memory, ...(model ? { model: model as never } : {}) });
  if (result.error) throw result.error;

  const toolCalls: ToolCall[] = [];
  result.steps.forEach((step, index) => {
    for (const part of step.content) {
      if (part.type === 'tool-call') {
        const input = structuredClone(part.input);
        toolCalls.push({ id: part.toolCallId, step: index + 1, name: part.toolName, input });
      } else if (part.type === 'tool-result') {
        const call = toolCalls.find(({ id }) => id === part.toolCallId);
        if (!call) continue;
        const { type, value } = part.output as Output;
        // A throw is error text. Input that its schema rejected looks like an ordinary result.
        if (type.startsWith('error')) call.error = typeof value === 'string' ? value : JSON.stringify(value);
        else if (value?.error === true && value.validationErrors) call.error = String(value.message);
        else call.output = structuredClone(value);
      }
    }
  });

  return {
    toolCalls,
    text: result.steps.at(-1)?.text ?? '', // `result.text` joins the text of every step
    steps: result.steps.length,
    finishReason: result.finishReason ?? null,
    timedOut: false,
  };
}

const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
type Reply = string | { tool: string; input: object };

/** `sent` collects the messages of each model call. */
export function scriptedModel(replies: Reply[], sent: unknown[] = []): MastraLanguageModelV2Mock {
  let next = 0;
  return new MastraLanguageModelV2Mock({
    modelId: 'scripted',
    doGenerate: async ({ prompt }) => {
      sent.push(structuredClone(prompt));
      const reply = replies[next++];
      if (reply === undefined) throw new Error(`The script has only ${replies.length} replies`);
      if (typeof reply === 'string') {
        return { content: [{ type: 'text', text: reply }], finishReason: 'stop', usage, warnings: [] };
      }
      const input = JSON.stringify(reply.input);
      return {
        content: [{ type: 'tool-call', toolCallId: `call-${next}`, toolName: reply.tool, input }],
        finishReason: 'tool-calls',
        usage,
        warnings: [],
      };
    },
  });
}
```

With a real model, `step.request.body` is what went to the provider, as text or as an object. Record its messages as `sent` to see in `wrongturn view` what the model read. The shape is the provider's. For one that takes `messages`:

```ts
const sent = result.steps.map((step, index) => {
  const body = step.request?.body as any;
  const { messages = [] } = typeof body === 'string' ? JSON.parse(body) : (body ?? {});
  return { step: index + 1, messages: messages.map(({ role, content }: any) => ({ role, content })) };
});
```

The mock comes without types. Under `strict`, add a file with `declare module '@mastra/core/test-utils/llm-mock';`.

The model knows a tool by its key in the agent's `tools`, not by its `id`. Set `MASTRA_TELEMETRY_DISABLED=1`.

## A provider's client

Let the harness take the one function it calls the provider with, and wrap that. It sees every request and response, whatever the loop around it looks like. For Anthropic's client:

```ts
import type Anthropic from '@anthropic-ai/sdk';
import type { AgentTrace, ToolCall } from 'wrongturn';

type Create = (params: Anthropic.MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>;

export function recorder(create: Create) {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const replies: Anthropic.Message[] = [];

  return {
    requests,
    /** Pass this to the harness. */
    create: async (params: Anthropic.MessageCreateParamsNonStreaming) => {
      requests.push(structuredClone(params));
      const reply = await create(params);
      replies.push(reply);
      return reply;
    },
    trace(): AgentTrace {
      const toolCalls: ToolCall[] = replies.flatMap(({ content }, index) =>
        content.flatMap((block) =>
          block.type === 'tool_use'
            ? [{ id: block.id, step: index + 1, name: block.name, input: structuredClone(block.input) }]
            : []
        )
      );
      // A tool's result is in the request that follows it.
      for (const { content } of requests.flatMap(({ messages }) => messages)) {
        if (typeof content === 'string') continue;
        for (const block of content) {
          if (block.type !== 'tool_result') continue;
          const call = toolCalls.find(({ id }) => id === block.tool_use_id);
          if (call && block.is_error) call.error = JSON.stringify(block.content);
          else if (call) call.output = block.content;
        }
      }

      const last = replies.at(-1);
      const reason = last?.stop_reason ?? null;
      return {
        toolCalls,
        text: last?.content.map((block) => (block.type === 'text' ? block.text : '')).join('') ?? '',
        steps: replies.length,
        finishReason: reason === 'end_turn' ? 'stop' : reason === 'tool_use' ? 'tool-calls' : reason,
        timedOut: false,
        modelId: last?.model,
      };
    },
  };
}
```

A script is a `create` that returns the next message. Only the fields the harness and the recorder read are needed: `{ content, stop_reason, model } as Anthropic.Message`. When a tool is called last and no request follows it, its result is only in what the harness returns.

## A loop that reports events

Read the events that production's own UI reads. Find the ones for: a model call starting (count these for `step`), a tool starting, ending and failing, a refusal, and the end. If an event says only that a run ended, look at how the code tells apart a reply, a limit and an error, often only in the wording of the reply.
