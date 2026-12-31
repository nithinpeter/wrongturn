/** A day from Langfuse, over the answers that its v2 API gives, and from our server. Those of Langfuse are written after its source, and not taken from a real project. */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { spanOf } from '../src/langfuse.js';
import { resultsOf } from '../src/spans.js';

const BIN = join(import.meta.dirname, '../bin/wrongturn.js');
type Observation = Record<string, unknown>;

let count = 0;
const observation = (type: string, at: string, more: Observation = {}): Observation => ({
  id: `o${count++}`, traceId: 't1', projectId: 'p1', parentObservationId: null, type, name: type.toLowerCase(), level: 'DEFAULT', statusMessage: '',
  environment: 'default', sessionId: null, startTime: `2026-03-20T${at}.000Z`, endTime: `2026-03-20T${at}.500Z`, input: null, output: null, metadata: {}, model: null, usageDetails: {}, ...more,
});
/** Inputs and outputs are always texts there. */
const io = (input: unknown, output: unknown) => ({ input: typeof input === 'string' ? input : JSON.stringify(input), output: typeof output === 'string' ? output : JSON.stringify(output) });

function runOf(...observations: Observation[]) {
  const [result, ...others] = resultsOf(observations.flatMap((one) => spanOf(one) ?? []));
  expect(others).toEqual([]);
  const [first] = result!.cases;
  return { result: result!, title: first!.id, run: first!.runs[0]!, calls: first!.runs[0]!.trace!.calls!.map(({ name, input, output, error, step }) => ({ name, input, output, error, step })) };
}

const refunded = [
  { name: 'read_policy', input: { topic: 'refunds' }, output: { days: 30 }, error: undefined, step: 1 },
  { name: 'issue_refund', input: { order: 'B-2', amount: 20 }, output: 'ok', error: undefined, step: 2 },
];
const question = { role: 'user', content: 'Refund B-2' };
const steps = (first: [unknown, unknown], second: [unknown, unknown], third: [unknown, unknown]) => [
  observation('GENERATION', '10:00:01', io(...first)), observation('GENERATION', '10:00:03', io(...second)), observation('GENERATION', '10:00:05', io(...third)),
];

it('reads what OpenAI was sent and answered, when no tool was traced', () => {
  const asks = (id: string, name: string, args: object) => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
  const [policy, refund] = [asks('c1', 'read_policy', { topic: 'refunds' }), asks('c2', 'issue_refund', { order: 'B-2', amount: 20 })];
  const second = [question, policy, { role: 'tool', tool_call_id: 'c1', content: '{"days":30}' }];
  const third = [...second, refund, { role: 'tool', tool_call_id: 'c2', content: 'ok' }];
  const { calls, run, title } = runOf(...steps([[question], policy], [second, refund], [{ messages: third, tools: [] }, { role: 'assistant', content: 'Done.' }]));
  expect(calls).toEqual(refunded);
  expect(title).toBe('Refund B-2');
  expect(run.output).toMatchObject({ text: 'Done.' });
});

it('reads the Responses of OpenAI', () => {
  const call = (call_id: string, name: string, args: object) => ({ type: 'function_call', id: `fc_${call_id}`, call_id, name, arguments: JSON.stringify(args) });
  const [policy, refund] = [call('c1', 'read_policy', { topic: 'refunds' }), call('c2', 'issue_refund', { order: 'B-2', amount: 20 })];
  const second = [question, policy, { type: 'function_call_output', call_id: 'c1', output: '{"days":30}' }];
  const third = [...second, refund, { type: 'function_call_output', call_id: 'c2', output: 'ok' }];
  const said = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.', annotations: [] }] };
  const { calls, run } = runOf(...steps([{ instructions: 'Be brief.', input: 'Refund B-2' }, { output: [{ type: 'reasoning', summary: [] }, policy] }], [second, [refund]], [third, { output: [said] }]));
  expect(calls).toEqual(refunded);
  expect(run.output).toMatchObject({ text: 'Done.' });
});

it('reads Anthropic, where the user says what a tool answered', () => {
  const use = (id: string, name: string, input: object) => ({ role: 'assistant', content: [{ type: 'text', text: 'Let me see.' }, { type: 'tool_use', id, name, input }] });
  const result = (tool_use_id: string, content: unknown, is_error = false) => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id, content, is_error }] });
  const [policy, refund] = [use('c1', 'read_policy', { topic: 'refunds' }), use('c2', 'issue_refund', { order: 'B-2', amount: 20 })];
  const second = [question, policy, result('c1', [{ type: 'text', text: '{"days":30}' }])];
  const { calls, title, run } = runOf(...steps([[question], policy], [second, refund], [[...second, refund, result('c2', 'over the limit', true)], { role: 'assistant', content: [{ type: 'text', text: 'Sorry.' }] }]));
  expect(calls).toEqual([refunded[0], { ...refunded[1], output: undefined, error: 'over the limit' }]);
  expect(title).toBe('Refund B-2');
  expect(run.output).toMatchObject({ text: 'Sorry.' });
});

it('reads LangChain, which writes the arguments of a tool as Python and its answer as a message', () => {
  const ai = (id: string, name: string, args: object) => ({ role: 'assistant', content: '', tool_calls: [{ name, args, id, type: 'tool_call' }], additional_kwargs: { tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } });
  const { calls, run } = runOf(
    observation('AGENT', '10:00:00', { id: 'root', sessionId: 's1', ...io({ messages: [question] }, { messages: [question, { role: 'assistant', content: 'Done.' }] }) }),
    observation('GENERATION', '10:00:01', { parentObservationId: 'root', ...io([question], ai('c1', 'read_policy', { topic: 'refunds' })) }),
    observation('TOOL', '10:00:02', { parentObservationId: 'root', name: 'read_policy', ...io("{'topic': 'refunds'}", { content: '{"days": 30}', type: 'tool', name: 'read_policy', tool_call_id: 'c1', status: 'success' }) }),
    observation('GENERATION', '10:00:03', { parentObservationId: 'root', ...io([question], ai('c2', 'issue_refund', { order: 'B-2', amount: 20 })) }),
    observation('TOOL', '10:00:04', { parentObservationId: 'root', name: 'issue_refund', ...io("{'order': 'B-2', 'amount': 20}", { content: 'ok', type: 'tool', tool_call_id: 'c2', status: 'success' }) }),
    observation('GENERATION', '10:00:05', { parentObservationId: 'root', ...io([question], { role: 'assistant', content: 'Done.', response_metadata: { finish_reason: 'length' } }) }),
  );
  expect(calls).toEqual(refunded);
  expect(run.output).toMatchObject({ text: 'Done.', finishReason: 'length' });
});

it("reads LangChain's own way to write itself down", () => {
  const made = (name: string, kwargs: object) => ({ lc: 1, type: 'constructor', id: ['langchain', 'schema', 'messages', name], kwargs });
  const { calls, title } = runOf(
    observation('GENERATION', '10:00:01', io({ messages: [[made('SystemMessage', { content: 'Be brief.' }), made('HumanMessage', { content: 'Refund B-2', type: 'human' })]] }, { generations: [[{ text: '', message: made('AIMessage', { content: '', tool_calls: [{ name: 'read_policy', args: {}, id: 'c1' }] }) }]] })),
  );
  expect(title).toBe('Refund B-2');
  expect(calls).toMatchObject([{ name: 'read_policy', input: {} }]);
});

it('reads tools that Python traced with @observe', () => {
  const { calls } = runOf(
    observation('SPAN', '10:00:00', { id: 'root', ...io({ args: ['Refund B-2'], kwargs: {} }, 'Done.') }),
    observation('TOOL', '10:00:01', { parentObservationId: 'root', name: 'read_policy', ...io({ args: [], kwargs: { topic: 'refunds' } }, { days: 30 }) }),
    observation('TOOL', '10:00:02', { parentObservationId: 'root', name: 'issue_refund', level: 'ERROR', statusMessage: 'payments are down', ...io({ args: ['B-2', 20], kwargs: {} }, null) }),
  );
  expect(calls).toMatchObject([{ name: 'read_policy', input: { topic: 'refunds' }, output: { days: 30 } }, { name: 'issue_refund', input: undefined, error: 'payments are down' }]);
});

it('reads what came to Langfuse as OpenTelemetry, with the name of the service', () => {
  const said = (role: string, ...parts: object[]) => [{ role, parts }];
  const metadata = (attributes: object) => ({ attributes, resourceAttributes: { 'service.name': 'shop' }, scope: {} });
  const { calls, result, run } = runOf(
    observation('GENERATION', '10:00:01', { ...io(said('user', { type: 'text', content: 'Refund B-2' }), said('assistant', { type: 'tool_call', id: 'c1', name: 'issue_refund', arguments: { amount: 5 } })), metadata: metadata({ 'gen_ai.response.finish_reasons': ['tool_call'] }) }),
    observation('TOOL', '10:00:02', { name: 'execute_tool issue_refund', ...io({ amount: 5 }, 'ok'), metadata: metadata({ 'gen_ai.tool.name': 'issue_refund', 'gen_ai.tool.call.id': 'c1' }) }),
    observation('GENERATION', '10:00:03', { ...io(said('user', { type: 'text', content: 'Refund B-2' }), said('assistant', { type: 'text', content: 'Done.' })), metadata: metadata({ 'gen_ai.response.finish_reasons': '["stop"]' }), model: 'gpt-5.4', usageDetails: { input: 10, output: 2 } }),
  );
  expect(result.name).toBe('shop');
  expect(calls).toEqual([{ name: 'issue_refund', input: { amount: 5 }, output: 'ok', error: undefined, step: 1 }]);
  expect(run.output).toMatchObject({ finishReason: 'stop' });
  expect(run.trace).toMatchObject({ modelId: 'gpt-5.4', usage: { inputTokens: 10, outputTokens: 2 } });
});

it("leaves out what Langfuse's own judges did", () => {
  expect(spanOf(observation('GENERATION', '10:00:00', { environment: 'langfuse-llm-as-a-judge' }))).toBeUndefined();
});

/** Answers like Langfuse: at most two at a time, an empty page in between, and once that there were too many questions. */
async function langfuse(all: Observation[]) {
  const asked: URL[] = [];
  let isBusy = true;
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://x');
    const reply = (status: number, body: unknown, headers = {}) => void response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
    if (request.headers.authorization !== `Basic ${Buffer.from('pk:sk').toString('base64')}`) return reply(401, { message: 'Invalid credentials' });
    if (isBusy) {
      isBusy = false;
      return reply(429, {}, { 'retry-after': '1' });
    }
    asked.push(url);
    if (Number(url.searchParams.get('limit')) > 200) return reply(422, { message: 'too large' });
    const [from, to] = [url.searchParams.get('fromStartTime')!, url.searchParams.get('toStartTime')!];
    const within = all.filter(({ startTime }) => String(startTime) >= from && String(startTime) < to);
    const at = Number(url.searchParams.get('cursor') ?? 0);
    const data = at === 2 ? [] : within.slice(at > 2 ? at - 1 : at, (at > 2 ? at - 1 : at) + 2);
    const next = at === 2 ? 3 : at + 2;
    reply(200, { data, meta: (at > 2 ? at - 1 : at) + data.length < within.length ? { cursor: String(next) } : {} });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { asked, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

function check(rules: string, env: Record<string, string>, ...args: string[]): Promise<{ status: number | null; output: string; root: string }> {
  const root = mkdtempSync(join(tmpdir(), 'wrongturn-langfuse-'));
  writeFileSync(join(root, 'wrongturn.yaml'), rules);
  const { CI: _ci, WRONGTURN_URL: _url, ...here } = process.env;
  return new Promise((done) => {
    const child = spawn('node', [BIN, 'check', ...args], { cwd: root, env: { ...here, ...env } });
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    child.stderr.on('data', (data) => (output += data));
    child.on('close', (status) => done({ status, output, root }));
  });
}

it('checks a day, page by page, with links, and with conversations over midnight whole', async () => {
  const tool = (startTime: string, traceId: string, sessionId: string, name: string) => observation('TOOL', '00:00:00', { startTime, endTime: startTime, traceId, sessionId, name, ...io({}, 'ok') });
  const { url, close, asked } = await langfuse([
    // Began the day before, and is part of that day.
    tool('2026-03-19T23:59:00.000Z', 'a1', 'a', 'verify'), tool('2026-03-20T00:01:00.000Z', 'a2', 'a', 'refund'),
    tool('2026-03-20T12:00:00.000Z', 'b1', 'b', 'refund'),
    // Goes on after it.
    tool('2026-03-20T23:59:00.000Z', 'c1', 'c', 'verify'), tool('2026-03-21T00:01:00.000Z', 'c2', 'c', 'refund'),
    tool('2026-03-21T01:00:00.000Z', 'd1', 'd', 'refund'),
  ]);
  const keys = { LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk', LANGFUSE_BASE_URL: `${url}/` };
  const rules = 'agent: support\ntraces: { from: langfuse, environment: live }\nrules:\n  - before: [verify, refund]\n';
  const { status, output, root } = await check(rules, keys, '--day', '2026-03-20', '--markdown', 'report.md');
  // No service said its name, so the rules of the one agent are for it.
  expect(output).toContain('your agent: 2 conversations');
  expect(output).toContain('✗ verify before refund: broken in 1 of 2');
  expect(output).toContain(`${url}/project/p1/traces/b1`);
  expect(status).toBe(1);
  expect(readFileSync(join(root, 'report.md'), 'utf8')).toContain(`[Read it](${url}/project/p1/traces/b1)`);
  expect(asked[0]!.searchParams.get('environment')).toBe('live');
  expect(asked.map(({ searchParams }) => searchParams.get('limit')).slice(0, 2)).toEqual(['1000', '200']);

  const none = await check(rules, keys, '--day', '2026-01-01');
  expect([none.status, none.output]).toEqual([1, expect.stringContaining('No conversation of support in 2026-01-01')]);
  const wrong = await check(rules, { ...keys, LANGFUSE_SECRET_KEY: 'no' });
  expect([wrong.status, wrong.output]).toEqual([2, expect.stringContaining('answered 401. It does not know these keys')]);
  close();
  const down = await check(rules, keys);
  expect([down.status, down.output]).toEqual([2, expect.stringContaining('did not answer: ECONNREFUSED')]);
});

it('says what is missing', async () => {
  const none = { LANGFUSE_PUBLIC_KEY: '', LANGFUSE_SECRET_KEY: '' };
  expect((await check('traces: langfuse\nrules: [finished]', none)).output).toContain('Langfuse needs LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY');
  expect((await check('rules: [finished]', none)).output).toContain('Where are your traces?');
  expect((await check('agent: x\ntraces: datadog\nrules: [finished]', none)).output).toContain('wrongturn.yaml, line 2: `traces` says where your traces are: langfuse or wrongturn');
});

it('reads a day from our own server, when nothing else is said', async () => {
  const [result] = resultsOf([spanOf(observation('TOOL', '10:00:00', { name: 'refund', ...io({}, 'ok') }))!]);
  const server = createServer((request, response) => {
    const isKnown = request.url === '/api/baseline?run=traces-2026-03-20' && request.headers.authorization === 'Bearer k';
    response.writeHead(isKnown ? 200 : 404, { 'content-location': '/acme/shop/run/traces-2026-03-20' }).end(JSON.stringify(isKnown ? { results: [result] } : {}));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = { WRONGTURN_URL: url, WRONGTURN_API_KEY: 'k' };
  const { status, output } = await check('rules: [{ never_calls: refund }]', env, '--day', '2026-03-20');
  expect(output).toContain('✗ never calls refund: broken in 1 of 1');
  expect(output).toContain(`${url}/acme/shop/#/case/traces-2026-03-20/t1`);
  expect(status).toBe(1);
  expect((await check('rules: [finished]', env, '--day', '2026-03-21', '--allow-empty')).status).toBe(0);
  server.close();
});
