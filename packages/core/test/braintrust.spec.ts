import { init } from 'braintrust';
import { expect, it, vi } from 'vitest';

import { braintrustReporter } from '../src/braintrust.js';
import { check, defineEval, fail } from '../src/define.js';
import { runEval } from '../src/runner.js';

vi.mock('braintrust', () => ({ init: vi.fn() }));

it('logs one row per run, then flushes', async () => {
  const log = vi.fn();
  const flush = vi.fn();
  vi.mocked(init).mockReturnValue({ log, flush } as never);

  await runEval(
    defineEval({
      name: 'support',
      cases: [{ id: 'greets', input: 'hi', expected: { says: /hello/i } }],
      task: async () => 'hey',
      trace: () => ({ steps: 2, tools: ['look'] }),
      scorers: [check('Exact', () => fail('said hey'))],
      runs: 2,
    }),
    { modelId: 'acme/agent', reporters: [braintrustReporter({ project: 'Support' })] }
  );

  expect(init).toHaveBeenCalledWith({
    project: 'Support',
    experiment: expect.stringMatching(/^support-/),
    metadata: expect.objectContaining({ model: 'acme/agent', environment: 'eval' }),
  });
  expect(log).toHaveBeenCalledTimes(2);
  expect(log).toHaveBeenLastCalledWith(
    expect.objectContaining({
      input: 'hi',
      output: 'hey',
      expected: { says: '/hello/i' },
      scores: { Exact: 0 },
      metadata: expect.objectContaining({ caseId: 'greets', run: 1, reasons: { Exact: 'said hey' } }),
      metrics: expect.objectContaining({ steps: 2 }),
    })
  );
  expect(flush).toHaveBeenCalledOnce();
});
