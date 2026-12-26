import { expect, it } from 'vitest';

import { canTell, chanceOf, isReal, type Pair } from '../src/chance.js';

const flips = (passed: number, of: number) => Array.from({ length: of }, (_, index) => (index < passed ? 1 : 0));

it('takes a case that turned from always to never as real, and a few flips as chance', () => {
  expect(isReal([{ before: flips(5, 5), after: flips(0, 5) }])).toBe(true);
  expect(isReal([{ before: flips(3, 3), after: flips(0, 3) }])).toBe(false);
  expect(isReal([{ before: flips(5, 5), after: flips(4, 5) }])).toBe(false);
  expect(isReal([{ before: flips(1, 1), after: flips(0, 1) }])).toBe(false);
});

it('finds one case that broke among many that did not', () => {
  const steady: Pair = { before: flips(9, 10), after: flips(9, 10) };
  expect(isReal([...Array.from({ length: 19 }, () => steady), { before: flips(9, 10), after: flips(0, 10) }])).toBe(true);
});

it('adds up small drops over many cases', () => {
  const slightly: Pair = { before: flips(5, 5), after: flips(3, 5) };
  expect(isReal([slightly])).toBe(false);
  expect(isReal(Array.from({ length: 8 }, () => slightly))).toBe(true);
});

it('does not mistake a hard case beside an easy one for noise', () => {
  const steady: Pair = { before: flips(0, 5), after: flips(0, 5) };
  expect(isReal([steady, { before: flips(5, 5), after: flips(5, 5) }])).toBe(false);
});

it('knows when there are too few repeats', () => {
  expect(canTell([{ before: flips(3, 3), after: flips(3, 3) }])).toBe(false);
  expect(canTell([{ before: [0], after: [1] }])).toBe(false);
  expect(canTell([{ before: flips(1, 5), after: flips(2, 5) }])).toBe(true);
});

it('rarely blames a model that did not change', () => {
  let state = 7;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const sample = (rate: number) => Array.from({ length: 5 }, () => (random() < rate ? 1 : 0));
  // As noisy as a real run was: five cases, five repeats.
  const rates = [0.95, 0.9, 0.7, 0.5, 0.2];
  let alarms = 0;
  for (let trial = 0; trial < 300; trial++) {
    const pairs = rates.map((rate) => ({ before: sample(rate), after: sample(rate) }));
    const drop = pairs.flatMap(({ after }) => after).filter(Boolean).length < pairs.flatMap(({ before }) => before).filter(Boolean).length;
    if (drop && isReal(pairs)) alarms += 1;
  }
  expect(alarms / 300).toBeLessThan(0.02);
});

it('agrees with itself where it changes from dealing out to the formula, and stays fast', () => {
  const scores = (count: number, passed: number) => Array.from({ length: count }, (_, index) => (index < passed ? 1 : 0));
  const pairs = (cases: number) => Array.from({ length: cases }, (_, index) => ({ before: scores(10, 8), after: scores(10, index < cases / 4 ? 6 : 8) }));
  // 20 cases of 20 scores are dealt out, and the same with a 21st that hardly matters are not.
  expect(chanceOf([...pairs(20), { before: [1, 0], after: [1, 0] }])).toBeCloseTo(chanceOf(pairs(20)), 1);

  const started = performance.now();
  chanceOf(pairs(10_000));
  expect(performance.now() - started).toBeLessThan(500);
});
