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
