import { AIMessage, HumanMessage, mapChatMessagesToStoredMessages, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { generateText, isStepCount, type ModelMessage, tool, ToolLoopAgent } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { runAgent } from '../src/ai-sdk.js';
import { recordedAgent, recordedAnswers, recordedTools, recordingOf } from '../src/recording.js';

type Reply = { text: string } | { tool: string; input: unknown };

/** Gives each reply in turn. */
function modelSaying(...replies: Reply[]) {
  let at = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const reply = replies[at++]!;
      const isText = 'text' in reply;
      return {
        content: [isText ? { type: 'text', text: reply.text } : { type: 'tool-call', toolCallId: `call_${at}`, toolName: reply.tool, input: JSON.stringify(reply.input) }],
        finishReason: { unified: isText ? 'stop' : 'tool-calls', raw: undefined },
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
        warnings: [],
      };
    },
  });
}

/** The shop as it is in production. Counts what really ran. */
function liveTools() {
  const ran: string[] = [];
  return {
    ran,
    tools: {
      findOrder: tool({
        inputSchema: z.object({ id: z.string() }),
        execute: async ({ id }) => {
          ran.push('findOrder');
          return { id, total: 64 };
        },
        toModelOutput: ({ output }) => ({ type: 'text', value: `Order ${output.id} for $${output.total}` }),
      }),
      refund: tool({
        inputSchema: z.object({ id: z.string() }),
        execute: async (): Promise<string> => {
          ran.push('refund');
          throw new Error('too late');
        },
      }),
    },
  };
}

const question: ModelMessage = { role: 'user', content: 'Refund FK-1' };
const stopWhen = isStepCount(5);

/** The turn, as the AI SDK hands it back in production. */
async function inProduction(): Promise<ModelMessage[]> {
  const result = await generateText({
    model: modelSaying({ tool: 'findOrder', input: { id: 'FK-1' } }, { tool: 'refund', input: { id: 'FK-1' } }, { text: 'Done!' }),
    tools: liveTools().tools,
    stopWhen,
    messages: [question],
  });
  return [question, ...result.responseMessages];
}

it('takes a turn from the messages of the AI SDK, and runs the harness on it without the real tools', async () => {
  const recording = recordingOf(JSON.parse(JSON.stringify(await inProduction())));
  expect(recording).toMatchObject({
    messages: [question],
    calls: [
      { name: 'findOrder', input: { id: 'FK-1' }, output: 'Order FK-1 for $64' },
      { name: 'refund', input: { id: 'FK-1' }, error: 'too late' },
    ],
    reply: 'Done!',
    outputs: 'read',
  });

  const { ran, tools } = liveTools();
  const trace = await runAgent({
    model: modelSaying({ tool: 'findOrder', input: { id: 'FK-1' } }, { tool: 'findOrder', input: { id: 'FK-2' } }, { tool: 'refund', input: { id: 'FK-1' } }, { text: 'No.' }),
    tools: recordedTools(tools, recording),
    stopWhen,
    messages: recording.messages as ModelMessage[],
  });
  expect(ran).toEqual([]);
  expect(trace.toolCalls.map(({ output, error }) => output ?? error)).toEqual([
    'Order FK-1 for $64',
    'Not in the recording: findOrder({"id":"FK-2"})',
    'too late',
  ]);
  // Not shortened a second time, which would read "Order undefined".
  expect(JSON.stringify(trace.sent)).toContain('Order FK-1 for $64');
  expect(JSON.stringify(trace.sent)).not.toContain('undefined');
  expect(JSON.stringify(trace.sent)).toContain('"Error: too late"');
});

it('stands in for the tools of an agent object, and leaves the agent as it was', async () => {
  const { ran, tools } = liveTools();
  const saying = () => modelSaying({ tool: 'findOrder', input: { id: 'FK-1' } }, { text: 'Hm.' });
  const agent = new ToolLoopAgent({ model: saying(), tools });
  const recording = { calls: [{ name: 'findOrder', input: { id: 'FK-1' }, output: 'from then' }], outputs: 'read' as const };
  const trace = await runAgent(recordedAgent(agent, recording), { messages: [question] });
  expect(trace.toolCalls).toMatchObject([{ output: 'from then' }]);
  expect(ran).toEqual([]);
  expect(agent.tools).toBe(tools);
  expect(() => recordedAgent({ generate: () => {} }, recording)).toThrow('cannot find the tools');
});

it('goes by the state of a call, not by columns a database filled with null', () => {
  const part = { type: 'tool-edit', toolCallId: 'a', input: {}, output: null, errorText: null, state: 'output-available' };
  const callOf = (change: object) =>
    recordingOf([{ role: 'user', parts: [{ type: 'text', text: 'Edit' }] }, { role: 'assistant', parts: [{ ...part, ...change }] }]).calls[0];
  expect(callOf({ output: { ok: true } })).toEqual({ name: 'edit', input: {}, output: { ok: true } });
  expect(callOf({})).toEqual({ name: 'edit', input: {}, output: null });
  expect(callOf({ state: 'output-error', errorText: 'locked' })).toEqual({ name: 'edit', input: {}, error: 'locked' });
  expect(callOf({ state: 'input-available' })).toEqual({ name: 'edit', input: {} });
});

it('leaves the live tools alone, and answers the rest from fixtures when told to', async () => {
  const { ran, tools } = liveTools();
  const stood = recordedTools(tools, { calls: [], outputs: 'returned' }, { live: ['findOrder'], otherwise: (name) => `fixture for ${name}` });
  const context = { toolCallId: '1', messages: [], context: undefined } as never;
  expect(await stood.findOrder.execute!({ id: 'a' }, context)).toEqual({ id: 'a', total: 64 });
  expect(await stood.refund.execute!({ id: 'a' }, context)).toBe('fixture for refund');
  expect(ran).toEqual(['findOrder']);
});

const calls = [
  { name: 'search', input: { q: 'kettle', page: 1 }, output: ['a'] },
  { name: 'pay', input: { id: 1 }, error: 'declined' },
];

it.each<[string, unknown, 'read' | 'returned']>([
  [
    'OpenAI chat',
    {
      messages: [
        { role: 'system', content: 'Old instructions' },
        { role: 'user', content: 'Buy it' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'search', arguments: '{"q":"kettle","page":1}' } }] },
        { role: 'tool', tool_call_id: 'a', content: '["a"]' },
        { role: 'assistant', content: 'Bought.' },
      ],
    },
    'read',
  ],
  [
    'OpenAI responses',
    [
      { role: 'developer', content: 'Old instructions' },
      { role: 'user', content: 'Buy it' },
      { type: 'reasoning', summary: [] },
      { type: 'function_call', call_id: 'a', name: 'search', arguments: '{"q":"kettle","page":1}' },
      { type: 'function_call_output', call_id: 'a', output: '["a"]' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Bought.' }] },
    ],
    'read',
  ],
  [
    'Anthropic',
    [
      { role: 'user', content: 'Buy it' },
      { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'a', name: 'search', input: { q: 'kettle', page: 1 } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: [{ type: 'text', text: '["a"]' }] }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Bought.' }] },
    ],
    'read',
  ],
  ['LangChain, as JSON', JSON.parse(JSON.stringify(langchain())), 'read'],
  ['LangChain, stored', mapChatMessagesToStoredMessages(langchain()), 'read'],
  [
    'Mastra stored',
    [
      { id: '1', role: 'user', content: { format: 2, parts: [{ type: 'text', text: 'Buy it' }], content: 'Buy it' } },
      {
        id: '2',
        role: 'assistant',
        content: {
          format: 2,
          parts: [
            { type: 'tool-invocation', toolInvocation: { state: 'result', toolCallId: 'a', toolName: 'search', args: { q: 'kettle', page: 1 }, result: '["a"]' } },
            { type: 'text', text: 'Bought.' },
          ],
        },
      },
    ],
    'returned',
  ],
  [
    'AI SDK page',
    [
      { id: '1', role: 'user', parts: [{ type: 'text', text: 'Buy it' }] },
      {
        id: '2',
        role: 'assistant',
        parts: [
          { type: 'step-start' },
          { type: 'tool-search', toolCallId: 'a', state: 'output-available', input: { q: 'kettle', page: 1 }, output: '["a"]' },
          { type: 'text', text: 'Bought.' },
        ],
      },
    ],
    'returned',
  ],
])('reads %s messages', (_name, conversation, outputs) => {
  const recording = recordingOf(conversation);
  expect(recording).toMatchObject({ calls: [{ name: 'search', input: { q: 'kettle', page: 1 }, output: '["a"]' }], reply: 'Bought.', outputs });
  expect(recording.messages).toHaveLength(1);
  expect(JSON.stringify(recording.messages)).toContain('Buy it');
});

function langchain() {
  return [
    new SystemMessage('Old instructions'),
    new HumanMessage('Buy it'),
    new AIMessage({ content: '', tool_calls: [{ id: 'a', name: 'search', args: { q: 'kettle', page: 1 } }] }),
    new ToolMessage({ tool_call_id: 'a', content: '["a"]' }),
    new AIMessage('Bought.'),
  ];
}

it('takes the turn that is asked for, with what came before it', () => {
  const conversation = [
    { role: 'user', content: 'One' },
    { role: 'assistant', content: 'First.' },
    { role: 'user', content: 'Two' },
    { role: 'assistant', content: 'Second.' },
    { role: 'user', content: 'Three' },
  ];
  expect(recordingOf(conversation, 2)).toMatchObject({ messages: conversation.slice(0, 3), reply: 'Second.' });
  expect(() => recordingOf(conversation)).toThrow('Nothing follows message 3');
  expect(() => recordingOf(conversation, 4)).toThrow('There is no turn 4');
  expect(() => recordingOf([conversation[0], { role: 'assistant', blocks: ['?'] }])).toThrow('neither a call nor a reply');
  expect(recordingOf(conversation, 1, 'returned').outputs).toBe('returned');
  expect(() => recordingOf({ spans: [] })).toThrow('Expected a list of messages');
  expect(() => recordingOf([{ who: 'me' }])).toThrow('No message of a user');
});

it('answers by input, in any order of keys, one answer after the other', () => {
  const answer = recordedAnswers({ calls: [...calls, { ...calls[0]!, output: ['b'] }, { name: 'slow', input: {} }] });
  const first = answer('search', { page: 1, q: 'kettle' }) as string[];
  expect(first).toEqual(['a']);
  first.push('changed');
  expect(answer('search', calls[0]!.input)).toEqual(['b']);
  expect(answer('search', calls[0]!.input)).toEqual(['b']);
  expect(() => answer('pay', { id: 1 })).toThrow('declined');
  expect(() => answer('slow', {})).toThrow('has no result for slow');

  const loose = recordedAnswers({ calls }, { same: (name, then, now) => name === 'search' && then.page === now.page });
  expect(loose('search', { q: 'a kettle', page: 1 })).toEqual(['a']);
});

it('answers a search in order, however it is worded now', () => {
  const search = (q: string, output: string) => ({ name: 'search', input: { q }, output });
  const answer = recordedAnswers({ calls: [search('kettle', 'one'), search('red kettle', 'two')] }, { inOrder: ['search'] });
  expect(['a red kettle', 'kettle', 'kettles'].map((q) => answer('search', { q }))).toEqual(['one', 'one', 'two']);
  expect(() => answer('pay', {})).toThrow('Not in the recording');
});
