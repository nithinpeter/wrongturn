/** The recorder on a real LangGraph graph, with LangChain's own scripted model. */
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { fakeModel } from '@langchain/core/testing';
import { tool } from '@langchain/core/tools';
import { END, MessagesAnnotation, START, StateGraph } from '@langchain/langgraph';
import { ToolNode } from '@langchain/langgraph/prebuilt';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { createJudge, recordRun } from '../src/langchain.js';
import { traceOf } from '../src/trace.js';

const lookUp = tool(async ({ id }: { id: string }) => {
  if (id === 'broken') throw new Error('no such order');
  return JSON.stringify({ id, status: 'shipped' });
}, { name: 'lookUp', description: 'Finds an order', schema: z.object({ id: z.string() }) });

function graphWith(model: ReturnType<typeof fakeModel>) {
  return new StateGraph(MessagesAnnotation)
    .addNode('agent', async ({ messages }) => ({ messages: [await model.invoke(messages)] }))
    .addNode('tools', new ToolNode([lookUp]))
    .addEdge(START, 'agent')
    .addConditionalEdges('agent', ({ messages }) =>
      (messages.at(-1) as AIMessage).tool_calls?.length ? 'tools' : END
    )
    .addEdge('tools', 'agent')
    .compile();
}

const input = { messages: [new HumanMessage('Where is it?')] };

it('records model calls, tools and nodes, and passes on the result', async () => {
  const model = fakeModel()
    .respondWithTools([{ name: 'lookUp', args: { id: 'A-1' }, id: 'one' }, { name: 'lookUp', args: { id: 'broken' }, id: 'two' }])
    .respond(new AIMessage({ content: 'It shipped.', usage_metadata: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } }));

  const { result, ...trace } = await recordRun((config) => graphWith(model).invoke(input, config));

  expect(result!.messages).toHaveLength(5);
  expect(trace).toMatchObject({ text: 'It shipped.', steps: 2, finishReason: 'stop', timedOut: false });
  expect(trace.usage).toEqual({ inputTokens: 10, outputTokens: 2, cachedInputTokens: 0 });
  expect(trace.toolCalls).toMatchObject([
    { id: 'one', step: 1, name: 'lookUp', input: { id: 'A-1' }, output: { id: 'A-1', status: 'shipped' } },
    { id: 'two', step: 1, name: 'lookUp', input: { id: 'broken' }, error: expect.stringContaining('no such order') },
  ]);
  expect(traceOf(trace).calls!.map(({ name }) => name)).toEqual(['agent', 'tools', 'lookUp', 'lookUp', 'agent']);
  expect(traceOf(trace).tools).toEqual(['lookUp', 'lookUp']);
  // The second step sent the conversation again, and only what is new is kept.
  expect(trace.sent!.map(({ step, messages }) => [step, messages.map(({ role }) => role)])).toEqual([
    [1, ['human']],
    [2, ['ai', 'tool', 'tool']],
  ]);
  expect(trace.sent![1]!.messages[1]!.content).toBe('{"id":"A-1","status":"shipped"}');
});

it('takes the step limit as a run that did not finish', async () => {
  const model = fakeModel();
  for (let turn = 0; turn < 9; turn++) model.respondWithTools([{ name: 'lookUp', args: { id: 'A-1' }, id: `call-${turn}` }]);
  const trace = await recordRun((config) => graphWith(model).invoke(input, { ...config, recursionLimit: 4 }));
  expect(trace).toMatchObject({ finishReason: 'tool-calls' });
  expect(trace.toolCalls).toHaveLength(2);
});

it('returns what ran before a timeout, and passes on other errors', async () => {
  const stuck = tool(() => new Promise<string>(() => {}), { name: 'stuck', description: '', schema: z.object({}) });
  const trace = await recordRun((config) => stuck.invoke({}, config), { timeout: 30 });
  expect(trace).toMatchObject({ timedOut: true, toolCalls: [{ name: 'stuck', error: 'still running when the run timed out' }] });
  await expect(recordRun(async () => Promise.reject(new Error('no key')))).rejects.toThrow('no key');
});

it('judges with a chat model, and throws on a reply it cannot read', async () => {
  const judge = (reply: string) => createJudge({ model: fakeModel().respond(new AIMessage(reply)), modelId: 'acme/judge' });
  expect(await judge('```json\n{"verdict":"FAIL","reason":"made up"}\n```').passFail('?')).toEqual({ score: 0, reason: 'made up' });
  await expect(judge('no idea').passFail('?')).rejects.toThrow('No JSON');
  await expect(judge('{"score":"high"}').ask('?', z.object({ score: z.number() }))).rejects.toThrow();
});
