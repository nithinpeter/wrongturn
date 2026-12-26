/** Whether a score moved, or a model that is never quite the same just rolled other dice. */

const SHUFFLES = 5000;
/** Scores, over all cases. */
const MANY = 400;
/** How rarely chance alone may explain a drop that fails a build. */
const RARE = 0.01;
/** From this many repeats each, a case that always passed and now never does is no accident. */
export const STEADY = 5;

/** One case's scores from the same scorer, before and after. */
export interface Pair {
  before: number[];
  after: number[];
}

/** Small and seeded, so that the same two runs always give the same verdict. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const average = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** The share of a normal distribution above `z`. Abramowitz and Stegun 26.2.17, good to seven digits. */
function above(z: number): number {
  const t = 1 / (1 + 0.2316419 * z);
  const tail = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return (Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)) * tail;
}

/**
 * How often a move this large, in this direction, comes up when nothing changed.
 * It deals each case's scores out again at random, before and after, and counts.
 * Cases are never mixed: that one is harder than another is not noise.
 */
export function chanceOf(pairs: readonly Pair[]): number {
  const seen = pairs.reduce((sum, { before, after }) => sum + average(after) - average(before), 0);
  if (Math.abs(seen) < 1e-9) return 1;

  // A case whose scores are all the same has only one way to be dealt out.
  const varied = pairs
    .map(({ before, after }) => ({ scores: [...before, ...after], before: before.length, after: after.length }))
    .filter(({ scores }) => scores.some((score) => score !== scores[0]));
  const size = varied.reduce((sum, { scores }) => sum + scores.length, 0);

  // With this many, dealing out is slow and its answer is the normal distribution's.
  if (size > MANY) {
    const variance = varied.reduce((sum, { scores, before, after }) => {
      const middle = average(scores);
      const spread = scores.reduce((total, score) => total + (score - middle) ** 2, 0) / (scores.length - 1);
      return sum + spread * (1 / before + 1 / after);
    }, 0);
    return above(Math.abs(seen) / Math.sqrt(variance));
  }

  const random = randomFrom(1);
  let asLarge = 0;
  for (let shuffle = 0; shuffle < SHUFFLES; shuffle++) {
    let moved = 0;
    for (const { scores, before, after } of varied) {
      // Only who comes after has to be drawn. The rest was before.
      let drawn = 0;
      let left = 0;
      for (let at = 0; at < scores.length; at++) {
        if (at < after) {
          const other = at + Math.floor(random() * (scores.length - at));
          const score = scores[other]!;
          scores[other] = scores[at]!;
          scores[at] = score;
          drawn += score;
        } else left += scores[at]!;
      }
      moved += drawn / after - left / before;
    }
    if (moved * Math.sign(seen) >= Math.abs(seen) - 1e-9) asLarge += 1;
  }
  return asLarge / SHUFFLES;
}

const always = (scores: readonly number[], score: number) =>
  scores.length >= STEADY && scores.every((value) => value === score);

/**
 * Too unlikely to be chance: over all cases together, or in one case alone.
 * One case has to be the more certain the more cases there are, because among
 * many some always look bad.
 */
export function isReal(pairs: readonly Pair[]): boolean {
  const turned = ({ before, after }: Pair) =>
    (always(before, 1) && always(after, 0)) || (always(before, 0) && always(after, 1));
  const moved = ({ before, after }: Pair) => Math.abs(average(after) - average(before)) >= 0.5;
  return (
    pairs.some((pair) => turned(pair) || (moved(pair) && chanceOf([pair]) <= RARE / pairs.length)) ||
    chanceOf(pairs) <= RARE
  );
}

/** Whether these runs could show any drop at all. With one repeat of a few cases, none is certain. */
export function canTell(pairs: readonly Pair[]): boolean {
  return isReal(pairs.map(({ before, after }) => ({ before: before.map(() => 1), after: after.map(() => 0) })));
}
