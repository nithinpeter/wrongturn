/** Whether a score moved, or a model that is never quite the same just rolled other dice. */

const SHUFFLES = 5000;
/** How rarely chance alone may explain a drop that fails a build. */
const RARE = 0.01;
/** From this many repeats each, a case that always passed and now never does is no accident. */
const STEADY = 3;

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

/**
 * How often a move this large, in this direction, comes up when nothing changed.
 * It deals each case's scores out again at random, before and after, and counts.
 * Cases are never mixed: that one is harder than another is not noise.
 */
export function chanceOf(pairs: readonly Pair[]): number {
  const move = (dealt: readonly Pair[]) =>
    dealt.reduce((sum, { before, after }) => sum + average(after) - average(before), 0);
  const seen = move(pairs);
  if (Math.abs(seen) < 1e-9) return 1;

  const random = randomFrom(1);
  let asLarge = 0;
  for (let shuffle = 0; shuffle < SHUFFLES; shuffle++) {
    const dealt = pairs.map(({ before, after }) => {
      const scores = [...before, ...after];
      for (let at = scores.length - 1; at > 0; at--) {
        const other = Math.floor(random() * (at + 1));
        [scores[at], scores[other]] = [scores[other]!, scores[at]!];
      }
      return { before: scores.slice(0, before.length), after: scores.slice(before.length) };
    });
    const moved = move(dealt) / Math.sign(seen);
    if (moved >= Math.abs(seen) - 1e-9) asLarge += 1;
  }
  return asLarge / SHUFFLES;
}

const always = (scores: readonly number[], score: number) =>
  scores.length >= STEADY && scores.every((value) => value === score);

/** Too unlikely to be chance: over all cases together, or because one case turned from always to never. */
export function isReal(pairs: readonly Pair[]): boolean {
  const turned = pairs.some(
    ({ before, after }) => (always(before, 1) && always(after, 0)) || (always(before, 0) && always(after, 1))
  );
  return turned || chanceOf(pairs) <= RARE;
}

/** Whether these runs could show any drop at all. With one repeat of a few cases, none is certain. */
export function canTell(pairs: readonly Pair[]): boolean {
  return isReal(pairs.map(({ before, after }) => ({ before: before.map(() => 1), after: after.map(() => 0) })));
}
