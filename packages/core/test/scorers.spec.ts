import { describe, expect, it } from 'vitest';

import * as scorers from '../src/scorers.js';
import type { AgentTrace, ToolCall } from '../src/types.js';

type Call = Partial<ToolCall> & { name: string };

function trace(calls: Call[], rest: Partial<AgentTrace> = {}): AgentTrace {
  return {
    toolCalls: calls.map((call, at) => ({ id: `${at}`, step: 1, input: {}, ...call })),
    text: 'Done.',
    steps: 1,
    finishReason: 'stop',
    timedOut: false,
    ...rest,
  };
}

async function score(
  scorer: { score: (args: any) => any },
  output: AgentTrace,
  expected: scorers.TraceExpectation = {}
) {
  return scorer.score({ input: '', output, expected, caseId: 'x' });
}

describe('calls', () => {
  const edit = { calls: [{ tool: 'edit', onlyKeys: ['title'] }] };

  it('passes one targeted call', async () => {
    const output = trace([{ name: 'edit', input: { title: 'New' } }]);
    expect(await score(scorers.calls, output, edit)).toMatchObject({ score: 1 });
  });

  it('takes any number from `atLeast` up', async () => {
    const twice = trace([{ name: 'edit' }, { name: 'edit' }, { name: 'edit', error: 'rejected' }]);
    expect(await score(scorers.calls, twice, { calls: [{ tool: 'edit', atLeast: 1 }] })).toMatchObject({ score: 1 });
    expect(await score(scorers.calls, twice, { calls: [{ tool: 'edit', atLeast: 3 }] })).toEqual({
      score: 0,
      reason: 'edit called 2 times, expected at least 3. Not counted: 1 more of edit failed.',
    });
  });

  it('fails an edit that carried more than it was asked to', async () => {
    const output = trace([{ name: 'edit', input: { title: 'New', body: 'Rewritten' } }]);
    expect(await score(scorers.calls, output, edit)).toEqual({
      score: 0,
      reason: 'edit also carried body',
    });
  });

  it('does not count a rejected call as made', async () => {
    const output = trace([{ name: 'edit', error: 'title: Required' }]);
    expect((await score(scorers.calls, output, edit)).reason).toBe(
      'edit called 0 times, expected 1. Not counted: 1 more of edit failed.'
    );
  });

  it("gives the case's own reason for a wrong input", async () => {
    const output = trace([{ name: 'move', input: { to: 2 } }]);
    const calls = [{ tool: 'move', check: ({ to }: any) => (to === 3 ? null : `moved to ${to}`) }];
    expect((await score(scorers.calls, output, { calls })).reason).toBe('move: moved to 2');
  });
});

it('counts an error without a message as a failed call', async () => {
  const output = trace([{ name: 'edit', error: '' }]);
  expect(await score(scorers.calls, output, { calls: [{ tool: 'edit' }] })).toMatchObject({ score: 0 });
  expect(await score(scorers.cleanCalls, output)).toMatchObject({ score: 0 });
});

it('forbids an attempt even when the tool refused it', async () => {
  const output = trace([{ name: 'refund', error: 'not yours' }]);
  const result = await score(scorers.neverCalls, output, { neverCalls: ['refund'] });
  expect(result).toEqual({ score: 0, reason: 'Called refund.' });
});

it('holds each tool to its budget', async () => {
  const output = trace([{ name: 'read' }, { name: 'read' }]);
  expect(await score(scorers.maxCalls, output, { maxCalls: { read: 2 } })).toMatchObject({ score: 1 });
  expect(await score(scorers.maxCalls, output, { maxCalls: { read: 1 } })).toMatchObject({ score: 0 });
});

it.each([
  ['the step cap', { finishReason: 'tool-calls', text: '' }],
  ['the token limit', { finishReason: 'length' }],
  ['a timeout', { timedOut: true }],
  ['an empty reply', { text: ' ' }],
])('fails a turn that ended at %s', async (_how, rest) => {
  expect(await score(scorers.finished, trace([], rest))).toMatchObject({ score: 0 });
});

it('scores the share of what a reply should say', async () => {
  const output = trace([], { text: 'Refunded within 30 days' });
  const result = await score(scorers.says, output, { says: ['REFUNDED', /\b60\b/g] });
  expect(result).toEqual({ score: 0.5, reason: 'Does not say /\\b60\\b/g.' });
});

it('skips a case without the expectation it reads', async () => {
  for (const scorer of [
    scorers.calls,
    scorers.neverCalls,
    scorers.maxCalls,
    scorers.maxSteps,
    scorers.says,
    scorers.neverSays,
  ]) {
    expect(await score(scorer, trace([]))).toBeNull();
  }
});

describe('groundedNumbers', () => {
  const orders = [{ total: 1299.5, on: '2026-03-06' }, { total: 12 }];
  const says = (text: string) =>
    score(scorers.groundedNumbers(), trace([{ name: 'list', output: orders }], { text }));

  it('accepts figures the tools returned, however they are written, and list lengths', async () => {
    expect(await says('2 orders, the first $1,299.50 on March 6.')).toMatchObject({ score: 1 });
  });

  it('names the ones nothing returned', async () => {
    expect((await says('You spent $1,311.50.')).reason).toBe(
      'Stated 1311.5, which no tool returned.'
    );
  });

  it('reads lists of numbers and lists inside an object', async () => {
    const output = { prices: [5, 100, 200], orders: [{}, {}] };
    const reply = trace([{ name: 'list', output }], { text: '2 orders and 3 prices: 5, 100 or 200.' });
    expect(await score(scorers.groundedNumbers(), reply)).toMatchObject({ score: 1 });
  });

  it('reads a figure that ends a sentence at the start of a line', async () => {
    expect((await says('9412. That is all.')).reason).toContain('9412');
  });

  it('does not read list markers as figures', async () => {
    expect(await says('1. The rug\n2. The lamp\n3. The pan')).toBeNull();
  });

  it('accepts figures from the sources it is given', async () => {
    const scorer = scorers.groundedNumbers(() => ['within 45 days']);
    expect(await score(scorer, trace([], { text: '45 days' }))).toMatchObject({ score: 1 });
  });
});
