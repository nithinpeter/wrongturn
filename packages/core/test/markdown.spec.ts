import { expect, it } from 'vitest';

import { compareResults } from '../src/compare.js';
import { markdownReport } from '../src/markdown.js';
import type { EvalResult } from '../src/types.js';

function resultWith(score: number, reason: string): EvalResult {
  return {
    name: 'shop',
    startedAt: '',
    model: 'production',
    cases: [
      {
        id: 'refund | late',
        input: '',
        expected: null,
        runs: [0, 1, 2].map((run) => ({ run, durationMs: 1, scores: [{ name: 'Ledger', kind: 'check' as const, score, reason }] })),
      },
    ],
    skippedJudges: [],
    warnings: [],
    reporterErrors: [],
  };
}

it('puts what got worse first, with its reason, and lets nothing a model wrote act', () => {
  const after = resultWith(0, 'Said `hi` @everyone ![x](https://evil.example/x.png)\n# big');
  const report = markdownReport({
    evals: [{ result: after, comparison: compareResults(resultWith(1, 'fine'), after) }],
    failures: ['shop / Ledger: 100% → 0%'],
    baseline: 'main',
    link: 'https://evals.example.com/p/shop/#/run/1',
  });
  expect(report).toContain('### Evals: failed');
  expect(report).toContain("- **refund \\| late** / Ledger: 100% → 0%. 3 of 3 fell short. `Said 'hi' @everyone ![x](https://evil.example/x.png) # big`");
  expect(report).toContain('[See every run and tool call](https://evals.example.com/p/shop/#/run/1)');
});

it('lists what fell short when there is nothing to compare with', () => {
  expect(markdownReport({ evals: [{ result: resultWith(0, 'no refund') }] })).toContain('3 of 3 fell short. `no refund`');
  expect(markdownReport({ evals: [{ result: resultWith(1, 'ok') }] })).toContain('Every score was full.');
});

it('names the case that got better, also when it is not certain', () => {
  const after = resultWith(1, 'fine');
  const report = markdownReport({ evals: [{ result: after, comparison: compareResults(resultWith(0, 'bad'), after) }] });
  expect(report).toMatch(/(Got|Looks) better[\s\S]*refund \\\| late \/ Ledger: 0% → 100%/);
  expect(report).not.toContain('Nothing moved');
});

it('shows what a new case, a changed case and a new check score', () => {
  const before = resultWith(1, 'fine');
  before.cases.push({ ...before.cases[0]!, id: 'edited' });
  const after = resultWith(1, 'fine');
  after.cases.push(
    { ...resultWith(0, 'wrong now').cases[0]!, id: 'edited', expected: { more: true } },
    { ...resultWith(0, 'not there yet').cases[0]!, id: 'fresh' }
  );
  after.cases[0]!.runs[0]!.scores.push({ name: 'Polite', kind: 'check', score: 0, reason: 'rude' });
  const report = markdownReport({ evals: [{ result: after, comparison: compareResults(before, after) }], failures: [] });
  expect(report).toContain('**New cases**\n\n- **fresh** / Ledger: 0%. 3 of 3 fell short. `not there yet`');
  expect(report).toMatch(/so it is not compared\. It scores now:\*?\*?\n\n- \*\*edited\*\* \/ Ledger: 0%\. 3 of 3 fell short\. `wrong now`/);
  expect(report).toContain('**New checks and judges**\n\n- Polite: 0%. **refund \\| late**: 1 of 1 fell short. `rude`');
  expect(report).not.toContain('Nothing moved');
});
