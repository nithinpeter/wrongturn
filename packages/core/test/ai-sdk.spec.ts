import { isStepCount, tool, ToolLoopAgent } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { createJudge, runAgent } from '../src/ai-sdk.js';
import { neverCalls } from '../src/scorers.js';

type Reply = { text: string } | { tool: string; input: unknown };

const USAGE = {
  inputTokens: { total: 100, noCache: 60, cacheRead: 40, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};

/** Gives each reply in turn, and the last one for ever after. */
function modelSaying(...replies: Reply[]) {
  let at = 0;
  return new MockLanguageModelV4({
    modelId: 'acme/agent',
    doGenerate: async () => {
      const reply = replies[Math.min(at++, replies.length - 1)]!;
      const isText = 'text' in reply;
      return {
        content: [
          isText
            ? { type: 'text', text: reply.text }
            : {
                type: 'tool-call',
                toolCallId: `call_${at}`,
                toolName: reply.tool,
                input: JSON.stringify(reply.input),
              },
        ],
        finishReason: { unified: isText ? 'stop' : 'tool-calls', raw: undefined },
        usage: USAGE,
        warnings: [],
      };
    },
  });
}

const replying = (text: string) =>
  new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: undefined },
      usage: USAGE,
      warnings: [],
    }),
  });

const tools = {
  add: tool({
    inputSchema: z.object({ a: z.number(), b: z.number() }),
    execute: async ({ a, b }) => a + b,
  }),
  explode: tool({
    inputSchema: z.object({}),
    execute: async (): Promise<string> => {
      throw new Error('payment service is down');
    },
  }),
  hang: tool({
    inputSchema: z.object({}),
    execute: () => new Promise<string>(() => {}),
  }),
};

it('records the path: every call with its step, input, output or error', async () => {
  const trace = await runAgent({
    model: modelSaying(
      { tool: 'add', input: { a: 1, b: 2 } },
      { tool: 'add', input: { a: 'one' } },
      { tool: 'explode', input: {} },
      { text: 'It is 3.' }
    ),
    tools,
    prompt: 'What is 1 + 2?',
    stopWhen: isStepCount(8),
  });

  expect(trace).toMatchObject({
    text: 'It is 3.',
    steps: 4,
    finishReason: 'stop',
    timedOut: false,
    modelId: 'acme/agent',
    usage: { inputTokens: 400, cachedInputTokens: 160, outputTokens: 40 },
  });
  expect(trace.toolCalls).toMatchObject([
    { step: 1, name: 'add', input: { a: 1, b: 2 }, output: 3 },
    { step: 2, name: 'add', input: { a: 'one' }, error: expect.stringMatching(/^a: .*; b: /) },
    { step: 3, name: 'explode', error: 'payment service is down' },
  ]);
});

it('records an agent object, with its own callbacks, options and timeout', async () => {
  const steps: number[] = [];
  const agent = new ToolLoopAgent({
    model: new MockLanguageModelV4({ doGenerate: async () => new Promise(() => {}) }),
    tools,
    timeout: 20,
    onStepEnd: () => void steps.push(1),
    callOptionsSchema: z.object({ customer: z.string() }),
    prepareCall: ({ options, ...rest }) => ({ ...rest, instructions: `Help ${options.customer}`, model: replying('hello') }),
  });
  const trace = await runAgent(agent, { prompt: 'hi', options: { customer: 'maya' } });
  expect(trace).toMatchObject({ text: 'hello', steps: 1, timedOut: false });
  expect(steps).toEqual([1]);

  const stuck = new ToolLoopAgent({
    model: new MockLanguageModelV4({ doGenerate: async () => new Promise(() => {}) }),
    timeout: 20,
  });
  expect(await runAgent(stuck, { prompt: 'hi' })).toMatchObject({ timedOut: true });

  // @ts-expect-error the agent needs its options
  const missing = () => runAgent(agent, { prompt: 'hi' });
  expect(missing).toBeTypeOf('function');
});

it('takes a typed runtime context', async () => {
  // An interface has no index signature, and the SDK asks for one.
  type Shop = { customer: string };
  const runtimeContext: Shop = { customer: 'maya' };
  const trace = await runAgent({
    model: replying('hello'),
    prompt: 'hi',
    runtimeContext,
    prepareStep: ({ runtimeContext: shop }) => ({ instructions: shop.customer }),
  });
  expect(trace.text).toBe('hello');
});

it('says when the loop ended at the step cap', async () => {
  const trace = await runAgent({
    model: modelSaying({ tool: 'add', input: { a: 1, b: 1 } }),
    tools,
    prompt: 'Loop',
    stopWhen: isStepCount(3),
  });

  expect(trace).toMatchObject({ steps: 3, finishReason: 'tool-calls', text: '' });
});

it('keeps what ran before a timeout, and the call it was cut off in', async () => {
  const trace = await runAgent({
    model: modelSaying({ tool: 'add', input: { a: 1, b: 1 } }, { tool: 'hang', input: {} }),
    tools,
    prompt: 'Hang',
    stopWhen: isStepCount(8),
    timeout: 50,
  });

  expect(trace.timedOut).toBe(true);
  expect(trace.toolCalls).toMatchObject([
    { step: 1, name: 'add', output: 2 },
    { step: 2, name: 'hang', error: 'still running when the run timed out' },
  ]);
  const args = { input: '', output: trace, caseId: 'x' };
  expect(await neverCalls.score({ ...args, expected: { neverCalls: ['hang'] } })).toMatchObject({ score: 0 });
});

it('returns the trace when the model itself is what timed out', async () => {
  const model = new MockLanguageModelV4({
    doGenerate: ({ abortSignal }) =>
      new Promise((_resolve, reject) => {
        abortSignal?.addEventListener('abort', () => reject(abortSignal.reason));
      }),
  });
  for (const timeout of [50, { stepMs: 50 }]) {
    expect(await runAgent({ model, prompt: 'Wait', timeout })).toMatchObject({ timedOut: true });
  }
});

it('passes on an error that is not a timeout', async () => {
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      throw new Error('no such model');
    },
  });
  await expect(runAgent({ model, prompt: 'Hi', timeout: 1000 })).rejects.toThrow('no such model');
});

it('records what a tool returned at the time, whatever happens to it later', async () => {
  const order = { status: 'delivered' };
  const trace = await runAgent({
    model: modelSaying({ tool: 'look', input: {} }, { tool: 'refund', input: {} }, { text: 'Done.' }),
    tools: {
      look: tool({ inputSchema: z.object({}), execute: async () => order }),
      refund: tool({
        inputSchema: z.object({}),
        execute: async () => {
          order.status = 'refunded';
        },
      }),
    },
    prompt: 'Refund it',
    stopWhen: isStepCount(8),
  });

  expect(trace.toolCalls[0]!.output).toEqual({ status: 'delivered' });
  expect(trace.toolCalls[0]!.durationMs).toBeGreaterThanOrEqual(0);
});

it("names an error that has no message, and still calls the harness's own callbacks", async () => {
  const seen: string[] = [];
  const trace = await runAgent({
    model: modelSaying({ tool: 'fail', input: {} }, { text: 'Sorry.' }),
    tools: {
      fail: tool({
        inputSchema: z.object({}),
        execute: async (): Promise<string> => {
          throw new AggregateError([new Error('a')]);
        },
      }),
    },
    prompt: 'Fail',
    stopWhen: isStepCount(8),
    onToolExecutionStart: ({ toolCall }) => void seen.push(`start ${toolCall.toolName}`),
    onToolExecutionEnd: ({ toolCall }) => void seen.push(`end ${toolCall.toolName}`),
    onStepEnd: () => void seen.push('step'),
  });

  expect(trace.toolCalls[0]!.error).toBe('AggregateError');
  expect(seen).toEqual(['start fail', 'end fail', 'step', 'step']);
});

const judgeSaying = (text: string) => {
  const model = modelSaying({ text });
  return { model, judge: createJudge({ model, modelId: 'acme/judge' }) };
};

it('reads a verdict from a fenced reply, and throws on one it cannot read', async () => {
  const fenced = judgeSaying('```json\n{ "verdict": "FAIL", "reason": "Made up a date." }\n```');
  expect(await fenced.judge.passFail('?')).toEqual({ score: 0, reason: 'Made up a date.' });

  for (const reply of ['{ "verdict": "pass", "rea', '{ "verdict": "maybe", "reason": "" }']) {
    await expect(judgeSaying(reply).judge.passFail('?')).rejects.toThrow();
  }
});

it('sends the schema it is asked to fill', async () => {
  const { model, judge } = judgeSaying('{ "tone": 4 }');
  expect(await judge.ask('How warm is it?', z.object({ tone: z.number() }))).toEqual({ tone: 4 });
  expect(model.doGenerateCalls[0]!.responseFormat).toMatchObject({
    type: 'json',
    schema: { properties: { tone: { type: 'number' } } },
  });
});

it('keeps what the model read, not only what the tool returned', async () => {
  const lookUp = tool({
    inputSchema: z.object({}),
    execute: () => ({ long: 'x'.repeat(100) }),
    toModelOutput: () => ({ type: 'text' as const, value: 'short' }),
  });
  const replies = () => modelSaying({ tool: 'lookUp', input: {} }, { text: 'Done.' });
  const picture = { type: 'file' as const, mediaType: 'image/png', data: new Uint8Array(5000) };
  const settings = { instructions: 'Be kind.', tools: { lookUp }, stopWhen: isStepCount(5) };
  const messages = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Hi' }, picture] }];
  const direct = await runAgent({ model: replies(), ...settings, messages });
  const agent = await runAgent(new ToolLoopAgent({ model: replies(), ...settings }), { messages });

  for (const { sent } of [direct, agent]) {
    expect(sent!.map(({ step, messages: fresh }) => [step, fresh.map(({ role }) => role)])).toEqual([
      [1, ['system', 'user']],
      [2, ['assistant', 'tool']],
    ]);
    expect(JSON.stringify(sent![1])).toContain('"short"');
    expect(JSON.stringify(sent![0])).toContain('[5000 bytes]');
  }
});
