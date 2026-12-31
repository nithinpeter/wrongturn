/** Over the spans that the AI SDK really sends, and over what other libraries do differently. */
import { OpenTelemetry } from '@ai-sdk/otel';
import { JsonTraceSerializer, ProtobufTraceSerializer } from '@opentelemetry/otlp-transformer';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { generateText, isStepCount, tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { readProtobuf, resultsOf, spansOf } from '../src/spans.js';

const usage = { inputTokens: { total: 100, noCache: 60, cacheRead: 40, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } };

type Generated = Awaited<ReturnType<MockLanguageModelV4['doGenerate']>>;

async function sentByTheSdk(...replies: (string | [string, object] | Error)[]) {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ resource: resourceFromAttributes({ 'service.name': 'shop' }), spanProcessors: [new SimpleSpanProcessor(exporter)] });
  let at = 0;
  const model = new MockLanguageModelV4({
    modelId: 'acme/agent',
    doGenerate: async (): Promise<Generated> => {
      const reply = replies[at++]!;
      if (reply instanceof Error) throw reply;
      const isText = typeof reply === 'string';
      return {
        content: isText ? [{ type: 'text', text: reply }] : [{ type: 'tool-call', toolCallId: `call_${at}`, toolName: reply[0], input: JSON.stringify(reply[1]) }],
        finishReason: { unified: isText ? 'stop' : 'tool-calls', raw: undefined }, usage, warnings: [],
      };
    },
  });
  const tools = {
    add: tool({ inputSchema: z.object({ a: z.number(), b: z.number() }), execute: async ({ a, b }) => a + b }),
    explode: tool({ inputSchema: z.object({}), execute: async (): Promise<string> => { throw new Error('payments are down'); } }),
  };
  await generateText({
    model, tools, instructions: 'Be brief.', prompt: 'What is 1 + 2?', stopWhen: isStepCount(5), maxRetries: 0,
    telemetry: { integrations: [new OpenTelemetry({ tracer: provider.getTracer('test') })] },
  }).catch(() => {});
  // One that has nothing to do with an agent.
  provider.getTracer('http').startSpan('GET /').end();
  return exporter.getFinishedSpans();
}

it('rebuilds a run of the AI SDK, the same from JSON and from protobuf', async () => {
  const sent = await sentByTheSdk(['add', { a: 1, b: 2 }], ['explode', {}], 'It is 3.');
  const fromJson = spansOf(JSON.parse(new TextDecoder().decode(JsonTraceSerializer.serializeRequest(sent))));
  const fromProtobuf = spansOf(readProtobuf(ProtobufTraceSerializer.serializeRequest(sent)!));
  expect(fromProtobuf).toEqual(fromJson);
  expect(fromJson.some(({ attributes }) => Object.keys(attributes).length === 0)).toBe(false);

  // A batch that was sent twice counts once.
  const [result, ...others] = resultsOf([...fromJson, ...fromJson]);
  expect(others).toEqual([]);
  expect(result).toMatchObject({
    name: 'shop', model: 'production', warnings: [],
    cases: [{ id: 'What is 1 + 2?', input: 'What is 1 + 2?', runs: [{ output: { text: 'It is 3.', finishReason: 'stop' }, scores: [] }] }],
  });
  const [run] = result!.cases[0]!.runs;
  expect(run).not.toHaveProperty('error');
  expect(run!.trace).toMatchObject({
    steps: 3, tools: ['add', 'explode'], modelId: 'acme/agent', usage: { inputTokens: 300, cachedInputTokens: 120, outputTokens: 30 },
    calls: [{ step: 1, name: 'add', input: { a: 1, b: 2 }, output: 3 }, { step: 2, name: 'explode', error: 'payments are down' }],
  });
  expect(run!.trace!.sent![0]).toEqual({ step: 1, messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'What is 1 + 2?' }] });
  expect(run!.trace!.sent![1]!.messages.map(({ role }) => role)).toEqual(['assistant', 'tool']);
});

it('says why an agent failed', async () => {
  const sent = await sentByTheSdk(new Error('model is down'));
  const [result] = resultsOf(spansOf(JSON.parse(new TextDecoder().decode(JsonTraceSerializer.serializeRequest(sent)))));
  expect(result!.cases[0]!.runs[0]!.error).toContain('model is down');
});

/** As a library sends it that reports only the calls of the model. */
const chat = (trace: string, start: number, input: object[], output: object[], more: Record<string, string> = {}) => ({
  traceId: trace, spanId: `${trace}-${start}`, startTimeUnixNano: String(start * 1e9), endTimeUnixNano: String((start + 1) * 1e9),
  attributes: Object.entries({ 'gen_ai.operation.name': 'chat', 'gen_ai.input.messages': JSON.stringify(input), 'gen_ai.output.messages': JSON.stringify(output), ...more })
    .map(([key, stringValue]) => ({ key, value: { stringValue } })),
});
const says = (role: string, content: string) => ({ role, parts: [{ type: 'text', content }] });
const request = (...spans: object[]) => ({ resourceSpans: [{ scopeSpans: [{ spans }] }] });

it('finds tool calls in the messages when no span reports them, and joins the turns of a conversation', () => {
  const asks = { role: 'assistant', parts: [{ type: 'tool_call', id: 'c1', name: 'find', arguments: '{"id":1}' }] };
  const reads = { role: 'tool', parts: [{ type: 'tool_call_response', id: 'c1', response: '{"found":true}' }] };
  const inOne = { 'gen_ai.conversation.id': 'one' };
  const [result] = resultsOf(spansOf(request(
    chat('b', 20, [says('user', 'find it'), asks, reads, says('assistant', 'Here.'), says('user', 'thanks')], [says('assistant', 'Any time.')], inOne),
    chat('a', 10, [says('user', 'find it')], [asks], inOne),
    chat('a', 12, [says('user', 'find it'), asks, reads], [says('assistant', 'Here.')], inOne),
    chat('c', 30, [says('user', 'find it')], [says('assistant', 'No.')]),
  )));
  expect(result!.name).toBe('your agent');
  expect(result!.cases.map(({ id, input }) => [id, input])).toEqual([['find it', ['find it', 'thanks']], ['find it (2)', 'find it']]);
  const { trace, output, durationMs } = result!.cases[0]!.runs[0]!;
  expect(trace).toMatchObject({ steps: 3, calls: [{ id: 'c1', step: 1, name: 'find', input: { id: 1 }, output: { found: true } }] });
  expect(output).toMatchObject({ text: 'Any time.', turns: [{ step: 2, text: 'Here.' }, { step: 3, text: 'Any time.' }] });
  // The user took 7 seconds to answer.
  expect(durationMs).toBe(4000);
  // Nothing is there twice, though the second turn sends all of the first again.
  expect(trace!.sent!.flatMap(({ messages }) => messages)).toHaveLength(5);
});

it('counts a call once when its span has no id, as from the Agents SDK of OpenAI', () => {
  const call = (id: string, name: string, input: object) => ({ type: 'tool_call', id, name, arguments: input });
  const ran = (at: number, name: string, input: object, result: unknown) => ({
    traceId: 'a', spanId: `tool-${at}`, startTimeUnixNano: String(at * 1e9), endTimeUnixNano: String(at * 1e9),
    attributes: Object.entries({ 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': name, 'gen_ai.tool.call.arguments': JSON.stringify(input), 'gen_ai.tool.call.result': JSON.stringify(result) })
      .map(([key, stringValue]) => ({ key, value: { stringValue } })),
  });
  const [result] = resultsOf(spansOf(request(
    chat('a', 1, [says('user', 'cancel both')], [{ role: 'assistant', parts: [call('c1', 'cancel', { id: 1 }), call('c2', 'cancel', { id: 2 })] }]),
    // At once, and the second first.
    ran(3, 'cancel', { id: 2 }, 'two'), ran(4, 'cancel', { id: 1 }, 'one'),
    chat('a', 5, [says('user', 'cancel both')], [{ role: 'assistant', parts: [call('c3', 'cancel', { id: 1 })] }]),
    ran(7, 'cancel', { id: 1 }, 'again'),
    // Nobody asked for this one.
    ran(8, 'audit', {}, 'ok'),
  )));
  expect(result!.cases[0]!.runs[0]!.trace!.calls!.map((one) => 'output' in one && [one.id, one.step, one.output])).toEqual([
    ['c2', 1, 'two'], ['c1', 1, 'one'], ['c3', 2, 'again'], ['tool-8', 2, 'ok'],
  ]);
});

it('shows the answer of a tool as that of a tool, also when the library has the user say it, as Pydantic AI does', () => {
  const asks = { role: 'assistant', parts: [{ type: 'tool_call', id: 'c1', name: 'find', arguments: '{}' }] };
  const reads = { role: 'user', parts: [{ type: 'tool_call_response', id: 'c1', name: 'find', result: 'found' }] };
  const [result] = resultsOf(spansOf(request(chat('a', 1, [says('user', 'find it'), asks, reads], [says('assistant', 'Here.')]))));
  const [run] = result!.cases[0]!.runs;
  expect(run!.trace!.sent![0]!.messages.map(({ role }) => role)).toEqual(['user', 'assistant', 'tool']);
});

it('says when a trace leaves the messages out', () => {
  const [result] = resultsOf(spansOf(request({ traceId: 'a', spanId: '1', attributes: [{ key: 'gen_ai.operation.name', value: { stringValue: 'chat' } }] })));
  expect(result!.cases[0]!.id).toBe('no message in the trace');
  expect(result!.warnings[0]).toContain('1 trace(s) do not say');
});

it('refuses what is not OTLP, and does not hang or crash on it', () => {
  expect(() => spansOf({})).toThrow('Not OTLP');
  expect(() => spansOf(null)).toThrow('Not OTLP');
  expect(spansOf({ resourceSpans: [null, 1, { scopeSpans: 'x' }, { scopeSpans: [{ spans: [null, {}, { attributes: 7 }] }] }] })).toEqual([]);
  // Lengths and numbers that go on past the end.
  for (const bytes of [[0x0a, 0xff], [0x0a, 0x05, 0x01], [0xff, 0xff, 0xff], [0x0b]]) expect(() => readProtobuf(new Uint8Array(bytes))).toThrow('Not OTLP');
  expect(() => readProtobuf(new Uint8Array(5_000_000).fill(8))).toThrow();
  expect(readProtobuf(new Uint8Array())).toEqual({ resourceSpans: [] });
  // Every byte of a real one changed in turn: it reads, or it throws.
  const real = new Uint8Array([10, 20, 18, 18, 18, 16, 10, 2, 1, 2, 18, 2, 3, 4, 74, 6, 10, 1, 97, 18, 1, 10]);
  for (let at = 0; at < real.length; at++) for (const value of [0, 1, 127, 128, 255]) {
    const broken = real.slice(); broken[at] = value;
    try { spansOf(readProtobuf(broken)); } catch (error) { expect((error as Error).message).toContain('OTLP'); }
  }
});

it('counts a call once when a library and the client under it both report it', () => {
  const call = { type: 'tool_call', id: 'c1', name: 'cancel_flight', arguments: '{}' };
  const outer = [
    { ...chat('t1', 1, [says('user', 'Move my flight.')], [{ role: 'assistant', parts: [call] }]), spanId: 'a' },
    { ...chat('t1', 3, [says('user', 'Move my flight.')], [says('assistant', 'Done!')], { 'gen_ai.response.finish_reasons': '["stop"]' }), spanId: 'b' },
  ];
  const inner = outer.map((span) => ({ ...chat('t1', 4, [], []), spanId: `${span.spanId}-client`, parentSpanId: span.spanId }));
  const [run] = resultsOf(spansOf(request(...outer, ...inner)))[0]!.cases[0]!.runs;
  expect(run!.trace).toMatchObject({ steps: 2, tools: ['cancel_flight'] });
  expect(run!.output).toMatchObject({ text: 'Done!' });
});

it('puts calls of the model that began in the same millisecond in order', () => {
  const at = (start: number, end: number) => ({ startTimeUnixNano: String(1_700_000_000_000_000_000n + BigInt(start * 1e6)), endTimeUnixNano: String(1_700_000_000_000_000_000n + BigInt(end * 1e6)) });
  const span = (spanId: string, time: object, attributes: Record<string, string>) => ({ traceId: 't', spanId, ...time, attributes: Object.entries({ 'gen_ai.operation.name': 'chat', ...attributes }).map(([key, stringValue]) => ({ key, value: { stringValue } })) });
  const user = { role: 'user', parts: [{ type: 'text', content: 'Hi' }] };
  const call = { role: 'assistant', parts: [{ type: 'tool_call', id: 'c1', name: 'add', arguments: '{}' }] };
  const reply = { role: 'assistant', parts: [{ type: 'text', content: 'Done.' }] };
  const messages = (input: object[], output: object) => ({ 'gen_ai.input.messages': JSON.stringify(input), 'gen_ai.output.messages': JSON.stringify([output]) });
  const endingOf = (finished: Record<string, string>, called: Record<string, string>) => {
    // The later one took less time, so it also ends first.
    const spans = [span('b', at(0, 0.2), { ...finished, 'gen_ai.response.finish_reasons': '["stop"]' }), span('a', at(0, 0.6), { ...called, 'gen_ai.response.finish_reasons': '["tool_calls"]' })];
    return resultsOf(spansOf({ resourceSpans: [{ scopeSpans: [{ spans }] }] }))[0]!.cases[0]!.runs[0]!.output;
  };
  expect(endingOf(messages([user, call], reply), messages([user], call))).toMatchObject({ text: 'Done.', finishReason: 'stop' });
  expect(endingOf({}, {})).toMatchObject({ finishReason: 'stop' });
});

it('puts messages of one chat that began in the same millisecond in order', () => {
  const [ask, answer] = [says('user', 'clear friday'), says('assistant', 'Delete it?')];
  const id = { 'gen_ai.conversation.id': 'c' };
  const spans = [chat('b', 1, [ask, answer, says('user', 'yes')], [says('assistant', 'Done.')], id), chat('a', 1, [ask], [answer], id)];
  const [result] = resultsOf(spansOf({ resourceSpans: [{ scopeSpans: [{ spans }] }] }));
  expect(result!.cases).toMatchObject([{ input: ['clear friday', 'yes'] }]);
});

it('knows the order of tools when the model was not traced', () => {
  const tool = (id: string, start: number, end: number) => ({ traceId: 't', id, service: 'shop', start, end, attributes: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': id } });
  const [result] = resultsOf([tool('c', 30, 40), tool('a', 0, 10), tool('b', 5, 20)]);
  // The first two ran side by side.
  expect(result!.cases[0]!.runs[0]!.trace).toMatchObject({ steps: 2, calls: [{ name: 'a', step: 1 }, { name: 'b', step: 1 }, { name: 'c', step: 2 }] });
});
