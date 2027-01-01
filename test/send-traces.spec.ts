/** `wrongturn/send` over agents of the AI SDK, as a server reads what it sends. */
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';

import { generateText, isStepCount, simulateReadableStream, streamText, tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { type CaughtLoop, listen } from '../src/channel.js';
import { flush, inConversation } from '../src/send-traces.js';
import { resultsOf, spansOf } from '../src/spans.js';

let requests: { path: string; headers: IncomingHttpHeaders; body: string }[] = [];
/** What the server answers next. 200 when there is nothing. */
let answers: { status: number; body?: string; headers?: Record<string, string> }[] = [];
const server = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  requests.push({ path: request.url!, headers: request.headers, body: gunzipSync(Buffer.concat(chunks)).toString() });
  const { status, body = '{}', headers = {} } = answers.shift() ?? { status: 200 };
  response.writeHead(status, headers).end(body);
});

beforeAll(() => new Promise<void>((done) => server.listen(0, '127.0.0.1', done)));
afterAll(() => void server.close());
beforeEach(() => {
  [requests, answers] = [[], []];
  vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', `http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  vi.stubEnv('OTEL_EXPORTER_OTLP_HEADERS', 'Authorization=Bearer%20wt_1,x-team=shop');
  vi.stubEnv('OTEL_SERVICE_NAME', 'shop');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const usage = { inputTokens: { total: 100, noCache: 60, cacheRead: 40, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } };
type Reply = string | [string, object] | Error;

function script(...replies: Reply[]) {
  let at = 0;
  const next = () => {
    const reply = replies[at++]!;
    if (reply instanceof Error) throw reply;
    const isText = typeof reply === 'string';
    return {
      part: isText ? { type: 'text' as const, text: reply } : { type: 'tool-call' as const, toolCallId: `call_${at}`, toolName: reply[0], input: JSON.stringify(reply[1]) },
      finishReason: { unified: isText ? 'stop' as const : 'tool-calls' as const, raw: undefined },
    };
  };
  return new MockLanguageModelV4({
    modelId: 'acme/agent',
    doGenerate: async () => {
      const { part, finishReason } = next();
      return { content: [part], finishReason, usage, warnings: [] };
    },
    doStream: async () => {
      const { part, finishReason } = next();
      return {
        stream: simulateReadableStream({
          chunkDelayInMs: 5,
          chunks: [
            { type: 'stream-start', warnings: [] },
            ...(part.type === 'text'
              ? [{ type: 'text-start' as const, id: '1' }, ...part.text.split(/(?<= )/).map((delta) => ({ type: 'text-delta' as const, id: '1', delta })), { type: 'text-end' as const, id: '1' }]
              : [part]),
            { type: 'finish', finishReason, usage },
          ],
        }),
      };
    },
  });
}

const tools = {
  add: tool({ inputSchema: z.object({ a: z.number(), b: z.number() }), execute: async ({ a, b }) => a + b }),
  explode: tool({ inputSchema: z.object({}), execute: async (): Promise<string> => { throw new Error('payments are down'); } }),
};
const call = (...replies: Reply[]) => ({ model: script(...replies), tools, stopWhen: isStepCount(5), maxRetries: 0 });

async function received() {
  await flush();
  return resultsOf(requests.flatMap(({ body }) => spansOf(JSON.parse(body))));
}

it('sends a run with every step, call and token, to where the variables say', async () => {
  await generateText({ ...call(['add', { a: 1, b: 2 }], ['add', { a: 'one' }], ['explode', {}], 'It is 3.'), instructions: 'Be brief.', prompt: 'What is 1 + 2?' });
  const [result, ...others] = await received();
  expect(others).toEqual([]);
  expect(requests[0]).toMatchObject({ path: '/v1/traces', headers: { authorization: 'Bearer wt_1', 'x-team': 'shop', 'content-type': 'application/json' } });
  expect(result).toMatchObject({ name: 'shop', warnings: [], cases: [{ id: 'What is 1 + 2?', runs: [{ output: { text: 'It is 3.', finishReason: 'stop' } }] }] });
  const [run] = result!.cases[0]!.runs;
  expect(run).not.toHaveProperty('error');
  expect(run!.trace).toMatchObject({
    steps: 4, modelId: 'acme/agent', usage: { inputTokens: 400, cachedInputTokens: 160, outputTokens: 40 },
    calls: [
      { id: 'call_1', step: 1, name: 'add', input: { a: 1, b: 2 }, output: 3 },
      { step: 2, name: 'add', error: expect.stringMatching(/^a: /) },
      { step: 3, name: 'explode', error: 'payments are down' },
    ],
  });
  expect(run!.trace!.calls).toHaveLength(3);
  expect(run!.trace!.sent![0]).toEqual({ step: 1, messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'What is 1 + 2?' }] });
});

it('keeps a conversation together, and those of others apart', async () => {
  const talk = async (chat: string, first: string) => {
    const messages = [{ role: 'user' as const, content: first }];
    const { text } = await inConversation(chat, () => generateText({ ...call(['add', { a: 1, b: 2 }], '3'), messages }));
    const next = [...messages, { role: 'assistant' as const, content: text }, { role: 'user' as const, content: 'sure?' }];
    // Two loops for one message are one turn.
    await inConversation(chat, async () => {
      await generateText({ ...call('a question'), prompt: 'sure?' });
      const stream = streamText({ ...call('Yes, I am.'), messages: next });
      await stream.consumeStream();
    });
  };
  await Promise.all([talk('one', 'sum'), talk('two', 'total')]);
  const [result] = await received();
  expect(result!.warnings).toEqual([]);
  expect(result!.cases.map(({ id, input }) => [id, input]).sort()).toEqual([['sum', ['sum', 'sure?']], ['total', ['total', 'sure?']]]);
  for (const { runs: [run] } of result!.cases) expect(run).toMatchObject({ output: { text: 'Yes, I am.' }, trace: { steps: 4, tools: ['add'] } });
});

it('sends what a stream did before its reader left', async () => {
  const { textStream } = streamText({ ...call(['add', { a: 1, b: 2 }], 'a long answer that nobody reads to its end'), prompt: 'sum' });
  const reader = textStream.getReader();
  await reader.read();
  await reader.cancel();
  const [result] = await received();
  expect(result!.cases).toMatchObject([{ id: 'sum', runs: [{ trace: { steps: 1, calls: [{ name: 'add', output: 3 }] } }] }]);
});

it('hears of a tool that ran for someone who had left', async () => {
  const quiet = new Promise<CaughtLoop>((ended) => void listen({ quietMs: 200, ended }));
  streamText({ ...call(['add', { a: 1, b: 2 }]), prompt: 'nobody reads this' });
  expect(await quiet).toMatchObject({ error: undefined, trace: { toolCalls: [{ name: 'add', output: 3 }] } });
});

it('does not take a user who pressed stop for a failure', async () => {
  const stop = new AbortController();
  const { textStream } = streamText({ ...call(['add', { a: 1, b: 2 }], 'a long answer that goes on and on'), prompt: 'sum', abortSignal: stop.signal });
  for await (const _ of textStream) stop.abort();
  const [result] = await received();
  const [run] = result!.cases[0]!.runs;
  expect(run).not.toHaveProperty('error');
  expect(run!.trace).toMatchObject({ steps: 2, tools: ['add'] });
});

it('says why an agent failed, and sends what it had done', async () => {
  await generateText({ ...call(['add', { a: 1, b: 2 }], new Error('model is down')), prompt: 'sum' }).catch(() => {});
  const [result] = await received();
  expect(result!.cases).toMatchObject([{ id: 'sum', runs: [{ error: 'model is down', trace: { tools: ['add'] } }] }]);
});

it('sends a tool that was cut off with its agent', async () => {
  const slow = { refund: tool({ inputSchema: z.object({}), execute: (_input, { abortSignal }) => new Promise<string>((_done, failed) => abortSignal!.addEventListener('abort', () => failed(abortSignal!.reason))) }) };
  await generateText({ ...call(['refund', {}]), tools: slow, prompt: 'money', timeout: 50 }).catch(() => {});
  const [result] = await received();
  expect(result!.cases).toMatchObject([{ id: 'money', runs: [{ error: expect.any(String), trace: { tools: ['refund'] } }] }]);
});

it('has the agent that a tool starts in the same trace', async () => {
  const outer = { ask: tool({ inputSchema: z.object({}), execute: async () => (await generateText({ ...call(['add', { a: 1, b: 2 }], 'inner'), prompt: 'inside' })).text }) };
  await inConversation('one', () => generateText({ ...call(['ask', {}], 'outer'), tools: outer, prompt: 'sum' }));
  const [result] = await received();
  expect(result!.warnings).toEqual([]);
  const spans = requests.flatMap(({ body }) => spansOf(JSON.parse(body)));
  const agents = spans.filter(({ attributes }) => attributes['gen_ai.operation.name'] === 'invoke_agent');
  expect(agents.map(({ parent }) => spans.find(({ id }) => id === parent)?.id).toSorted()).toEqual([agents.find(({ parent }) => !parent)!.id, undefined]);
  expect(result!.cases).toMatchObject([{ id: 'sum', runs: [{ output: { text: 'outer' }, trace: { steps: 4 } }] }]);
  expect(result!.cases[0]!.runs[0]!.trace!.tools.toSorted()).toEqual(['add', 'ask']);
});

it('leaves out what the call keeps private, and files', async () => {
  await generateText({ ...call(['add', { a: 987654321, b: 2 }], 'secret answer'), prompt: 'secret question', telemetry: { recordInputs: false, recordOutputs: false } });
  await generateText({ ...call('A cat.'), messages: [{ role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'file', data: 'aGVsbG8gdGhlcmU=', mediaType: 'image/png' }] }] });
  await flush();
  const all = requests.map(({ body }) => body).join();
  expect(all).toContain('What is this?');
  expect(all).toContain('image/png');
  for (const kept of ['secret', '987654321', 'aGVsbG8']) expect(all).not.toContain(kept);
});

it('tries again when the server is busy, and says once why it could not send', async () => {
  const complaint = vi.spyOn(console, 'error').mockImplementation(() => {});
  answers = [{ status: 503, headers: { 'retry-after': '0' } }];
  await generateText({ ...call('hi'), prompt: 'busy' });
  expect((await received())[0]!.cases).toMatchObject([{ id: 'busy' }]);
  expect(complaint).not.toHaveBeenCalled();

  for (const _ of [1, 2]) {
    answers = Array.from({ length: 5 }, () => ({ status: 401, body: '{"error":"No such key"}' }));
    await generateText({ ...call('hi'), prompt: 'refused' });
    await flush();
  }
  expect(complaint).toHaveBeenCalledOnce();
  expect(complaint.mock.calls[0]![0]).toMatch(/answered 401: No such key/);
});

it('sends nothing without an address', async () => {
  vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', '');
  expect(await inConversation('one', async () => (await generateText({ ...call('hi'), prompt: 'local' })).text)).toBe('hi');
  await flush();
  expect(requests).toEqual([]);
});
