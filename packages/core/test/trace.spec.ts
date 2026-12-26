import { expect, it } from 'vitest';

import { type AgentTrace, traceOf } from 'wrongturn';

const loop = (steps: number, ...toolCalls: AgentTrace['toolCalls']): AgentTrace => ({
  toolCalls,
  text: '',
  steps,
  finishReason: 'stop',
  timedOut: false,
});

it('keeps the calls of several loops in full, with steps numbered on', () => {
  const trace = traceOf(
    loop(2, { id: 'a', step: 1, name: 'find', input: { q: 'tea' }, output: ['green'], durationMs: 5 }),
    loop(3, { id: 'b', step: 2, name: 'buy', input: {}, error: 'sold out' })
  );

  expect(trace.steps).toBe(5);
  expect(trace.tools).toEqual(['find', 'buy']);
  expect(trace.calls).toEqual([
    { id: 'a', step: 1, name: 'find', input: { q: 'tea' }, output: ['green'], durationMs: 5 },
    { id: 'b', step: 4, name: 'buy', input: {}, error: 'sold out' },
  ]);
});
