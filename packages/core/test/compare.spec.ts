import { expect, it } from 'vitest';

import { compareResults, regressions } from '../src/compare.js';
import { comparisonLines } from '../src/console.js';
import type { EvalResult } from '../src/types.js';

function result(scores: Record<string, number[]>, steps: number): EvalResult {
  return {
    name: 'support',
    startedAt: '2026-01-01T00:00:00.000Z',
    model: 'production',
    skippedJudges: [],
    warnings: [],
    reporterErrors: [],
    cases: Object.entries(scores).map(([id, values]) => ({
      id,
      input: null,
      expected: null,
      runs: values.map((score, run) => ({
        run,
        durationMs: 1,
        trace: { steps, tools: [] },
        scores: [{ name: 'Holds', kind: 'check', score, reason: '' }],
      })),
    })),
  };
}

it('compares the cases both runs have, worst change first', () => {
  const before = result({ steady: [1, 1], better: [0, 1], worse: [1, 1], gone: [0] }, 4);
  const after = result({ steady: [1, 1], better: [1, 1], worse: [0, 1], fresh: [0] }, 2);

  const comparison = compareResults(before, after);

  expect(comparison.changes).toMatchObject([
    { caseId: 'worse', before: 1, after: 0.5 },
    { caseId: 'better', before: 0.5, after: 1 },
  ]);
  expect(comparison.added).toEqual(['fresh']);
  expect(comparison.removed).toEqual(['gone']);
  // `gone` and `fresh` would have moved the means.
  expect(comparison.before.scorers[0]!.mean).toBeCloseTo(5 / 6);
  expect(comparison.after.scorers[0]!.mean).toBeCloseTo(5 / 6);
  expect([comparison.before.mean.steps, comparison.after.mean.steps]).toEqual([4, 2]);
});

it('lists cases that stopped running, and scores that went missing', () => {
  const before = result({ steady: [1], crashes: [1], skipped: [1], fixed: [1] }, 1);
  const after = result({ steady: [1], crashes: [1], skipped: [1], fixed: [1] }, 1);
  const runOf = (from: EvalResult, id: string) => from.cases.find((one) => one.id === id)!.runs[0]!;
  Object.assign(runOf(after, 'crashes'), { error: 'boom', scores: [] });
  Object.assign(runOf(before, 'fixed'), { error: 'boom', scores: [] });
  runOf(after, 'skipped').scores = [];
  runOf(before, 'steady').scores.push({ name: 'Gone', kind: 'check', score: 1, reason: '' });

  const comparison = compareResults(before, after);

  expect(comparison).toMatchObject({
    changes: [],
    newlyFailing: ['crashes'],
    recovered: ['fixed'],
    unscored: [{ caseId: 'skipped', scorer: 'Holds' }],
  });
  const printed = comparisonLines('support', comparison).join('\n');
  expect(printed).toMatch(/failed runs +1 → 1/);
  expect(printed).toContain('failed to run at least once: crashes');
  expect(printed).toMatch(/Gone +100% → not scored/);
});

it('does not report rounding as a change', () => {
  const before = result({ a: [0.7] }, 1);
  const after = result({ a: [0.7, 0.7, 0.7] }, 1);
  expect(compareResults(before, after).changes).toEqual([]);
});

it('lets a case fail to run now and then, and not every time', () => {
  const crash = (from: EvalResult, id: string, times: number) => {
    for (const run of from.cases.find((one) => one.id === id)!.runs.slice(0, times)) Object.assign(run, { error: 'boom', scores: [] });
    return from;
  };
  const five = () => result({ a: [1, 1, 1, 1, 1], b: [1, 1, 1, 1, 1] }, 1);

  expect(regressions('shop', compareResults(five(), crash(five(), 'a', 1)))).toEqual([]);
  expect(regressions('shop', compareResults(crash(five(), 'a', 1), crash(five(), 'a', 5)))).toEqual(['shop / a: ran before, and does not now']);
  expect(regressions('shop', compareResults(five(), crash(crash(five(), 'a', 4), 'b', 4)))).toEqual(['shop: 100% of the runs finished, and now 20%']);
});

it('says when a case expects something else than before', () => {
  const [before, after] = [result({ a: [1], b: [1] }, 1), result({ a: [1], b: [1] }, 1)];
  before.cases[0]!.expected = JSON.parse('{"says":["/yes/"]}');
  after.cases[0]!.expected = { says: [/yes/] };
  after.cases[1]!.expected = {};
  expect(compareResults(before, after).edited).toEqual(['b']);
});

it('points at a large drop in one case that it cannot be sure of', () => {
  const steady = { b: [1, 1, 1, 1, 1], c: [1, 1, 1, 1, 1] };
  const comparison = compareResults(result({ a: [1, 1, 1, 1, 1], ...steady }, 1), result({ a: [1, 0, 0, 0, 1], ...steady }, 1));
  expect(regressions('shop', comparison)).toEqual([]);
  expect(comparison.suspects).toEqual(['a / Holds: 100% → 40%']);
});

it('sees a check fail in a case it did not apply to before', () => {
  const five = [1, 1, 1, 1, 1];
  const quiet = (from: EvalResult, id: string) => {
    for (const run of from.cases.find((one) => one.id === id)!.runs) run.scores = [];
    return from;
  };
  const before = () => quiet(result({ a: five, b: five }, 1), 'a');

  const broke = compareResults(before(), result({ a: [0, 0, 0, 0, 0], b: five }, 1));
  expect(regressions('shop', broke)).toEqual(['shop / a / Holds: did not apply before, and now 0%']);
  const mostly = compareResults(before(), result({ a: [0, 0, 0, 0, 1], b: five }, 1));
  expect(regressions('shop', mostly)).toEqual([]);
  expect(mostly.suspects).toEqual(['a / Holds: did not apply before, and now 20%']);
  expect(compareResults(before(), result({ a: five, b: five }, 1)).newlyLow).toEqual([]);

  // No case had this scorer, so it is new.
  expect(compareResults(quiet(before(), 'b'), result({ a: [0, 0, 0, 0, 0], b: five }, 1)).newlyLow).toEqual([]);
});

it('does not compare a case that asks for something else now, unless all of them do', () => {
  const five = [1, 1, 1, 1, 1];
  const none = [0, 0, 0, 0, 0];
  const stricter = (...ids: string[]) => {
    const after = result({ a: none, b: ids.length > 1 ? none : five }, 1);
    for (const one of after.cases) if (ids.includes(one.id)) one.expected = { more: true };
    return compareResults(result({ a: five, b: five }, 1), after);
  };
  expect(regressions('shop', stricter('a'))).toEqual([]);
  expect(stricter('a')).toMatchObject({ edited: ['a'], comparedEdited: false, changes: [] });
  // Such as when the input holds today's date: a gate that then compares nothing would always pass.
  expect(regressions('shop', stricter('a', 'b'))).toEqual(['shop / Holds: 100% → 0%']);
});

it('lets a check be renamed when told to', () => {
  const before = result({ a: [1, 1, 1, 1, 1] }, 1);
  const after = result({ a: [1, 1, 1, 1, 1] }, 1);
  for (const run of after.cases[0]!.runs) run.scores[0]!.name = 'IsGood';
  const comparison = compareResults(before, after);
  expect(regressions('shop', comparison)).toEqual(['shop / Holds: scored before, and does not now. Use --allow-removed if that is meant']);
  expect(regressions('shop', comparison, true)).toEqual([]);
});

it('points at runs that fail a little more often everywhere', () => {
  const five = () => result({ a: [1, 1, 1, 1, 1], b: [1, 1, 1, 1, 1], c: [1, 1, 1, 1, 1] }, 1);
  const after = five();
  for (const one of after.cases) Object.assign(one.runs[0]!, { error: 'boom', scores: [] });
  const comparison = compareResults(five(), after);
  expect(regressions('shop', comparison)).toEqual([]);
  expect(comparison.suspects).toEqual(['100% of all runs finished, and now 80%']);
});
