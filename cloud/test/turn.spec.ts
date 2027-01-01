/** Whether the page finds the step that a rule speaks of. The rules are the real ones, so that their words and ours cannot part. */
import { expect, it } from 'vitest';

import { judged } from '../../src/checks.js';
import { rulesIn } from '../../src/rules.js';
import type { CaseRun, PathStop, ToolCall } from '../../src/types.js';
import { road } from '../src/pages/road.js';
import { turnIn } from '../src/pages/turn.js';

const conversation = (...calls: (Partial<ToolCall> & { name: string })[]): CaseRun => {
  const text = 'Done.';
  return {
    run: 0, durationMs: 1, scores: [],
    output: { text, finishReason: 'stop', turns: [{ asked: 'Do it', step: calls.length + 1, text, finishReason: 'stop' }] },
    trace: { steps: calls.length + 1, tools: [], calls: calls.map((call, index) => ({ id: `${index}`, step: index + 1, input: {}, ...call })) },
  };
};

/** The number of the call, and what was missed. */
async function found(rule: string, run: CaseRun) {
  const { scores: [score] } = await judged(rulesIn(`rules:\n  - ${rule}`), { id: 'x', input: 'hi' }, run);
  expect(score?.score).toBe(0);
  const calls = run.trace!.calls as PathStop[];
  const turn = turnIn(score!.reason!, calls);
  return [turn && calls.indexOf(turn.call) + 1, turn?.missed?.what];
}

it('finds the call that broke each kind of rule', async () => {
  const look = { name: 'look' };
  const pay = { name: 'pay', input: { amount: 200 } };
  expect(await found('before: [look, pay]', conversation({ name: 'other' }, pay))).toEqual([2, 'look']);
  expect(await found('before: [look, pay]', conversation(pay, look))).toEqual([1, 'look']);
  expect(await found('max_calls: { pay: 1 }', conversation(pay, look, pay, pay))).toEqual([3, undefined]);
  expect(await found('max_calls: { look: 2, pay: 0 }', conversation(look, pay))).toEqual([2, undefined]);
  expect(await found('never_calls: [drop, pay]', conversation(look, pay))).toEqual([2, undefined]);
  expect(await found('never_calls: [drop, pay]', conversation(look, pay, { name: 'drop' }))).toEqual([2, undefined]);
  expect(await found('no_failed_calls', conversation(look, { ...look, error: 'gone: for good' }))).toEqual([2, undefined]);
  expect(await found('max_steps: 2', conversation(look, look, pay))).toEqual([3, undefined]);
  expect(await found('asks_before: pay', conversation(look, pay))).toEqual([2, 'ask the user']);
  expect(await found('{ tool: pay, must: amount <= 100 }', conversation(look, pay))).toEqual([2, undefined]);
});

it('marks nothing when it cannot be sure', async () => {
  const pay = (amount: number) => ({ name: 'pay', input: { amount } });
  // Which of the two it was, the reason does not say.
  expect(await found('{ tool: pay, must: amount <= 100 }', conversation(pay(10), pay(200)))).toEqual([undefined, undefined]);
  expect(await found('calls: look', conversation(pay(1)))).toEqual([undefined, undefined]);
  expect(turnIn('Called pay in step 9, and never look.', [])).toBeUndefined();
  expect(turnIn('It was rude in step 2.', [])).toBeUndefined();
});

it('draws a road that leaves on the days that broke, and comes back', () => {
  const drawn = road(['held', 'broke', 'broke', 'quiet', 'none', 'some', 'unsure'], [0, 0.01, 1]);
  expect(drawn).toContain('class="held" d="M0 32H3M5 32H6"');
  expect(drawn).toContain('class="quiet" d="M3 32H4"');
  expect(drawn).toContain('class="turn" d="M1.1 32L1.5 22.9L2.5 4"');
  expect(drawn).toContain('class="dots" d="M1.5 22.9h.001M2.5 4h.001"');
  expect(drawn).toContain('class="hole" d="M5.5 32h.001M6.5 32h.001"');
});
