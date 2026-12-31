/** Agents that wrongturn starts and that are not in TypeScript: `catch` and `*.eval.yaml`, over OpenTelemetry. */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expect, it } from 'vitest';

const BIN = join(import.meta.dirname, '../bin/wrongturn.js');
/** Stands in for an agent in any language: reads a message, and sends what it did as OTLP, two batches of one conversation. */
const AGENT = `
const { readFileSync } = require('node:fs');
const message = readFileSync(0, 'utf8');
if (message === 'crash') { console.error('no such order'); process.exit(3); }
const attributes = (all) => Object.entries(all).map(([key, value]) => ({ key, value: { stringValue: value } }));
const said = (role, content) => JSON.stringify([{ role, parts: [{ type: 'text', content }] }]);
const call = JSON.stringify([{ role: 'assistant', parts: [{ type: 'tool_call', id: 'c1', name: 'refund', arguments: { amount: 5 } }] }]);
const chat = { 'gen_ai.operation.name': 'chat', 'gen_ai.input.messages': said('user', message) };
const reply = process.env.WRONGTURN_MODEL ? 'Model ' + process.env.WRONGTURN_MODEL : 'Within 30 days.';
const spans = [
  ...(message.includes('refund') ? [{ ...chat, 'gen_ai.output.messages': call }] : []),
  { ...chat, 'gen_ai.output.messages': said('assistant', reply), 'gen_ai.response.finish_reasons': '["stop"]' },
];
const send = (span, index) => fetch(process.env.OTEL_EXPORTER_OTLP_ENDPOINT + '/v1/traces', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ resourceSpans: [{ resource: { attributes: attributes({ 'service.name': 'shop' }) }, scopeSpans: [{ spans: [{ traceId: 'aa', spanId: String(index), startTimeUnixNano: String(1e15 + index * 1e6), endTimeUnixNano: String(1e15 + index * 1e6 + 1), attributes: attributes(span) }] }] }] }),
});
Promise.all([...(message === 'silent' ? [] : spans.map(send)), fetch(process.env.OTEL_EXPORTER_OTLP_ENDPOINT + '/v1/metrics', { method: 'POST' })]);
`;

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'wrongturn-languages-'));
  for (const [name, text] of Object.entries({ 'agent.cjs': AGENT, ...files })) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

function cli(cwd: string, args: string[], more: Record<string, string> = {}, input = ''): Promise<{ status: number | null; output: string }> {
  const { CI: _ci, OPENAI_API_KEY: _key, ...env } = process.env;
  return new Promise((done) => {
    const child = spawn('node', [BIN, ...args], { cwd, env: { ...env, OTEL_EXPORTER_OTLP_HEADERS: 'authorization=secret', OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://127.0.0.1:9/', ...more } });
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    child.stderr.on('data', (data) => (output += data));
    child.on('close', (status) => done({ status, output }));
    child.stdin.end(input);
  });
}

/** A judge that finds everything wrong that has "refund" in the question of the user. */
async function judgeServer() {
  const asked: { headers: Record<string, unknown>; body: any }[] = [];
  const server = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = JSON.parse(text);
    asked.push({ headers: request.headers, body });
    if (body.model === 'broken') return void response.writeHead(400).end('no such model');
    const verdict = /"user": "[^"]*refund/.test(body.messages[0].content) ? 'fail' : 'pass';
    response.end(JSON.stringify({ choices: [{ message: { content: `Here: {"reason": "Because.", "verdict": "${verdict}"}` } }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { asked, env: { WRONGTURN_JUDGE_MODEL: 'judge-1', WRONGTURN_JUDGE_API_KEY: 'k', WRONGTURN_JUDGE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }, close: () => server.close() };
}

it('catches an agent that sends traces, and holds it against the rules', async () => {
  const root = project({ 'wrongturn.yaml': 'agent: shop\nrules:\n  - finished\n  - never_calls: refund\n' });
  const bad = await cli(root, ['catch', '--', 'node', 'agent.cjs'], {}, 'I want a refund');
  expect(bad.output).toContain('shop: 1 conversation');
  expect(bad.output).toContain('✗ never calls refund: broken in 1 of 1');
  expect(bad.status).toBe(1);
  const good = await cli(root, ['catch', '--', 'node', 'agent.cjs'], {}, 'hello');
  expect([good.status, good.output]).toEqual([0, expect.stringContaining('✓ never calls refund: held in 1')]);
  // Nobody was looked at.
  writeFileSync(join(root, 'wrongturn.yaml'), 'agent: shpo\nrules: [finished]\n');
  const other = await cli(root, ['catch', '--', 'node', 'agent.cjs'], {}, 'hello');
  expect([other.status, other.output]).toEqual([1, expect.stringContaining('No conversation of shpo. There are some of shop')]);
  expect((await cli(root, ['catch', '--', 'node', 'agent.cjs'], {}, 'silent')).status).toBe(1);
});

it('runs an eval in YAML against any command, as often as asked', async () => {
  const root = project({
    'evals/shop.eval.yaml': 'command: node agent.cjs\nruns: 2\nrules:\n  - finished\ncases:\n  - input: How long can I return it?\n    rules:\n      - says: 30 days\n  - name: No refund\n    input: refund me\n    rules:\n      - never_calls: refund\n',
    'evals/data.eval.yaml': 'command: node agent.cjs\ncases: rows.jsonl\nrules: [finished]\n',
    'evals/rows.jsonl': '{"id": "0b6f3c1e", "input": {"text": "hi"}, "expected": "x", "source": "export"}\n{"id": "two", "input": "silent"}\n{"id": "three", "input": "crash"}\n',
  });
  const { status, output } = await cli(root, ['run', 'shop']);
  expect(output).toContain('shop: 2 cases, 4 runs');
  expect(output).toMatch(/finished +100%/);
  expect(output).toMatch(/says "30 days" +100% +check, 2 scored/);
  expect(output).toMatch(/never calls refund +0% +check, 2 scored/);
  expect(status).toBe(1);

  const data = await cli(root, ['run', 'data', '--model', 'gpt-x']);
  expect(data.output).toContain('✗ silent: failed: No conversation was seen');
  expect(data.output).toContain('✗ crash: failed: It ended with code 3: no such order');
});

it('says in one line that a command is not there, and which version it is', async () => {
  const root = project({ 'wrongturn.yaml': 'rules: [finished]\n' });
  const missing = await cli(root, ['catch', '--', 'no-such-pytest', '-x']);
  expect(missing.output).toContain('There is no command "no-such-pytest" here.');
  expect(missing.output).toContain('after the --, such as: -- uv run no-such-pytest -x');
  expect(missing.output).not.toContain('    at ');
  expect(missing.status).toBe(2);
  expect((await cli(root, ['--version'])).output).toMatch(/^\d+\.\d+\.\d+/);
});

it('runs an eval in YAML against the AI SDK without any tracing', async () => {
  const agent = `
import { readFileSync } from 'node:fs';
import { generateText, isStepCount, tool } from ${JSON.stringify(import.meta.resolve('ai'))};
import { MockLanguageModelV4 } from ${JSON.stringify(import.meta.resolve('ai/test'))};
import { z } from ${JSON.stringify(import.meta.resolve('zod'))};
const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };
const script = [
  { content: [{ type: 'tool-call', toolCallId: 'c', toolName: 'refund', input: '{}' }], finishReason: { unified: 'tool-calls' }, usage, warnings: [] },
  { content: [{ type: 'text', text: 'Done.' }], finishReason: { unified: 'stop' }, usage, warnings: [] },
];
const model = new MockLanguageModelV4({ doGenerate: async () => script.shift() });
await generateText({ model, prompt: readFileSync(0, 'utf8'), stopWhen: isStepCount(5), tools: { refund: tool({ inputSchema: z.object({}), execute: () => 'ok' }) } });
`;
  const root = project({ 'agent.mjs': agent, 'evals/a.eval.yaml': 'command: node agent.mjs\nrules: [finished]\ncases:\n  - input: refund me\n    rules:\n      - calls: refund\n' });
  const { status, output } = await cli(root, ['run']);
  expect(output).toMatch(/calls refund +100% +check, 1 scored/);
  expect(status).toBe(0);
});

it('says what is wrong in an eval in YAML', async () => {
  const wrong = async (text: string) => {
    const { status, output } = await cli(project({ 'evals/a.eval.yaml': text }), ['run']);
    expect(status).toBe(2);
    return output;
  };
  expect(await wrong('cases: []')).toContain('`command` starts your agent');
  expect(await wrong('command: x\ncases: none.jsonl')).toContain('no file');
  expect(await wrong('command: x\ncases:\n  - input: a')).toContain('case 1: has no rules');
  expect(await wrong('command: x\ncases:\n  - input: a\n    rule: [finished]')).toContain('and not "rule"');
  expect(await wrong('command: x\ncases:\n  - input: a\n    rules: [nope]')).toContain('case 1: there is no rule "nope"');
  expect(await wrong('comand: x')).toContain('line 1: has `command`');
});

it('asks a judge, in an eval and over traces, and never passes without one', async () => {
  const { asked, env, close } = await judgeServer();
  const root = project({
    'wrongturn.yaml': 'rules:\n  - judge: The agent is polite.\n',
    'evals/a.eval.yaml': 'command: node agent.cjs\ncases:\n  - input: hi\n    expected: Within a month\n    rules:\n      - judge: The reply agrees with the expected answer.\n',
  });
  const run = await cli(root, ['run'], env);
  expect(run.output).toMatch(/The reply agrees with the expected answer\. +100% +judge, 1 scored/);
  expect(asked[0]!.headers.authorization).toBe('Bearer k');
  expect(asked[0]!.body.messages[0].content).toContain('"Within a month"');

  const agent = ['catch', '--', 'node', 'agent.cjs'];
  const bad = await cli(root, agent, env, 'refund me');
  expect([bad.status, bad.output]).toEqual([1, expect.stringContaining('✗ The agent is polite.: broken in 1 of 1')]);
  expect((await cli(root, agent, env, 'hi')).status).toBe(0);
  const none = await cli(root, agent, {}, 'hi');
  expect([none.status, none.output]).toEqual([2, expect.stringContaining('asks a judge, and there is none')]);
  const without = await cli(root, ['catch', '--no-judge', '--', 'node', 'agent.cjs'], {}, 'hi');
  expect([without.status, without.output]).toEqual([0, expect.stringContaining('· The agent is polite.: not judged')]);
  const failing = await cli(root, agent, { ...env, WRONGTURN_JUDGE_MODEL: 'broken' }, 'hi');
  expect(failing.output).toContain('✗ The agent is polite.: could not be judged\n      1 not judged: The judge answered 400: no such model');
  expect(failing.status).toBe(1);
  close();
});

it('holds the golden dataset against the rules of wrongturn.yaml too', async () => {
  const files = {
    'wrongturn.yaml': 'agent: shop\nrules:\n  - finished\n  - never_calls: refund\n',
    'evals/a.eval.yaml': 'command: node agent.cjs\ncases:\n  - input: hi\n  - input: refund me\n',
  };
  const { status, output } = await cli(project(files), ['run']);
  expect(output).toMatch(/finished +100% +check, 2 scored/);
  expect(output).toContain('✗ refund me / never calls refund: Called refund.');
  expect(status).toBe(1);
  expect((await cli(project(files), ['run', '--at-least', '50%'])).status).toBe(0);
  expect((await cli(project(files), ['run', '--case', 'HI'])).status).toBe(0);

  // Written in the case as well, it is there once.
  const again = await cli(project({ ...files, 'evals/a.eval.yaml': 'command: node agent.cjs\nrules: [finished]\ncases:\n  - input: hi\n    rules: [{ never_calls: refund }]\n' }), ['run']);
  expect(again.output).toMatch(/never calls refund +100% +check, 1 scored/);
  expect(again.output.match(/finished +100%/g)).toHaveLength(1);

  const two = { ...files, 'wrongturn.yaml': 'agent: shop\nrules: [{ never_calls: refund }]\n---\nagent: travel\nrules: [finished]\n' };
  const unclear = await cli(project(two), ['run']);
  expect([unclear.status, unclear.output]).toEqual([2, expect.stringContaining('has rules for shop and travel. Say which one this starts')]);
  const travel = await cli(project({ ...two, 'evals/a.eval.yaml': `agent: travel\n${files['evals/a.eval.yaml']}` }), ['run']);
  expect([travel.status, travel.output]).toEqual([0, expect.not.stringContaining('never calls refund')]);
});
