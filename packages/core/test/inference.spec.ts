import { expect, it } from 'vitest';

import { check, defineEval, pass } from '../src/define.js';
import { finished, groundedNumbers } from '../src/scorers.js';
import type { AgentTrace, EvalCase } from '../src/types.js';

interface Output extends AgentTrace {
  ledger: string[];
}

const cases: EvalCase<{ who: string }, { total: number }>[] = [
  { id: 'one', input: { who: 'Maya' }, expected: { total: 1 } },
];
const ledger = check<{ who: string }, Output, { total: number }>('Ledger', () => pass(''));
const output: Output = {
  ledger: [],
  toolCalls: [],
  text: '',
  steps: 0,
  finishReason: null,
  timedOut: false,
};

// Checked by `pnpm typecheck`: what these lines assert is that they compile, or do not.
it('takes the task inline or by name, and scorers of a wider or an equal output', () => {
  const scorers = [ledger, finished, groundedNumbers()];

  defineEval({ name: 'inline', cases, task: async ({ who }) => ({ ...output, ledger: [who] }), scorers });
  defineEval({ name: 'inline list', cases, task: async () => output, scorers: [ledger, finished] });

  // @ts-expect-error a scorer that needs a ledger, on an output without one
  defineEval({ name: 'wrong output', cases, task: async ({ who }) => who, scorers: [ledger] });
  const other = check<number>('Other', () => pass(''));
  // @ts-expect-error a scorer written for another input
  defineEval({ name: 'wrong input', cases, task: async () => output, scorers: [other] });

  expect(scorers).toHaveLength(3);
});
