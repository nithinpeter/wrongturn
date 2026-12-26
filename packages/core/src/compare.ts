import { canTell, isReal, type Pair, STEADY } from './chance.js';
import { readable } from './readable.js';
import { mean, modelOf, percent, ROUNDING, scoresByScorer, summarise, type Summary } from './summary.js';
import type { CaseResult, EvalResult, ScorerKind } from './types.js';

export interface ScoreChange {
  caseId: string;
  scorer: string;
  kind: ScorerKind;
  before: number;
  after: number;
}

/** A scorer over all the cases in which it scored both times. */
export interface Move {
  scorer: string;
  kind: ScorerKind;
  before: number;
  after: number;
  /** Larger than chance explains, given how much the repeats differ among themselves. */
  real: boolean;
}

export interface Comparison {
  moves: Move[];
  /** Set when the two runs did not use the same model. */
  models?: { before: string; after: string };
  /** Enough repeats for any drop to be told from chance. */
  canTell: boolean;
  /** Enough repeats of every case for one that broke to stand out alone. */
  steady: boolean;
  /** Per case and scorer, worst first. */
  changes: ScoreChange[];
  /** Every scorer of the saved run, also of cases that are gone. */
  scorersBefore: string[];
  /** Over the cases both runs have. */
  before: Summary;
  after: Summary;
  /** The share of runs that did not throw. */
  ran: Omit<Move, 'scorer' | 'kind'>;
  /** Large drops in one case that are not certain enough to fail a gate, in words. */
  suspects: string[];
  /** Cases that ran at least half of the time, and now never do in five tries or more. */
  gone: string[];
  /** Cases that failed to run in one of the two and not in the other. */
  newlyFailing: string[];
  recovered: string[];
  /** Scored before and not now, though the case ran and the scorer still scores others. */
  unscored: { caseId: string; scorer: string }[];
  /** Checks that did not apply to a case before, though it ran, and now mostly fail in it. */
  newlyLow: { caseId: string; scorer: string; after: number; certain: boolean }[];
  /**
   * Cases whose input or expectation is not what it was. Their scores are left
   * out, unless that would leave nothing: then every case is compared as it is.
   */
  edited: string[];
  /** Every case changed, so all of them are compared all the same. */
  comparedEdited: boolean;
  added: string[];
  removed: string[];
}

function failed(result: CaseResult): boolean {
  return result.runs.some((run) => run.error !== undefined);
}

/** One of them may come from a file, so both are taken as they would be saved. */
function asked({ input, expected }: CaseResult): string {
  return JSON.stringify([input, expected], readable);
}

/** 1 for each run that finished, 0 for each that threw. */
function finished(result: CaseResult): number[] {
  return result.runs.map((run) => (run.error === undefined ? 1 : 0));
}

/** What moved between two runs of the same eval. Cases only one of them has are listed, not scored. */
export function compareResults(before: EvalResult, after: EvalResult): Comparison {
  const earlierById = new Map(before.cases.map((result) => [result.id, result]));
  const laterIds = new Set(after.cases.map((result) => result.id));
  const shared = after.cases.filter((result) => earlierById.has(result.id));

  const models = { before: modelOf(before), after: modelOf(after) };
  const pairs = new Map<string, { kind: ScorerKind; pairs: Pair[] }>();
  const comparison: Comparison = {
    moves: [],
    models: models.before === models.after ? undefined : models,
    canTell: false,
    scorersBefore: summarise(before.cases).scorers.map(({ name }) => name),
    steady: shared.every(({ id, runs }) => Math.min(runs.length, earlierById.get(id)!.runs.length) >= STEADY),
    changes: [],
    before: summarise(before.cases.filter((result) => laterIds.has(result.id))),
    after: summarise(shared),
    ran: { before: 1, after: 1, real: false },
    suspects: [],
    gone: [],
    newlyFailing: [],
    recovered: [],
    unscored: [],
    newlyLow: [],
    edited: shared.filter((result) => asked(result) !== asked(earlierById.get(result.id)!)).map(({ id }) => id),
    comparedEdited: false,
    added: after.cases.filter((result) => !earlierById.has(result.id)).map(({ id }) => id),
    removed: before.cases.filter((result) => !laterIds.has(result.id)).map(({ id }) => id),
  };
  // An input with today's date in it changes every case, every day.
  const allEdited = comparison.edited.length === shared.length;
  comparison.comparedEdited = allEdited && shared.length > 0;
  const ran: Pair[] = [];
  const scoredBefore = new Set(comparison.scorersBefore);
  const stillScoring = new Set(comparison.after.scorers.map((scorer) => scorer.name));

  for (const result of shared) {
    const earlier = earlierById.get(result.id)!;
    const caseId = result.id;

    const pair = { before: finished(earlier), after: finished(result) };
    ran.push(pair);
    if (mean(pair.before) >= 0.5 && pair.after.length >= STEADY && mean(pair.after) === 0) comparison.gone.push(caseId);
    else if (pair.after.length >= 3 && mean(pair.before) - mean(pair.after) >= 0.5) {
      comparison.suspects.push(`${caseId}: ${percent(mean(pair.before))} of its runs finished, and now ${percent(mean(pair.after))}`);
    }
    if (failed(result) && !failed(earlier)) comparison.newlyFailing.push(caseId);
    if (!failed(result) && failed(earlier)) comparison.recovered.push(caseId);

    if (!allEdited && comparison.edited.includes(caseId)) continue;
    const scoresNow = scoresByScorer(result);
    const scoresThen = scoresByScorer(earlier);
    for (const [scorer, { kind, scores }] of scoresNow) {
      // A new scorer, or a case that now expects more, was somebody's choice.
      if (kind !== 'check' || scoresThen.has(scorer) || !scoredBefore.has(scorer) || allEdited) continue;
      const ranBefore = pair.before.filter((one) => one === 1).length;
      const share = mean(scores);
      if (ranBefore === 0 || scores.length < 3 || share > 0.5) continue;
      const certain = ranBefore >= STEADY && scores.length >= STEADY && share === 0;
      comparison.newlyLow.push({ caseId, scorer, after: share, certain });
      if (!certain) comparison.suspects.push(`${caseId} / ${scorer}: did not apply before, and now ${percent(share)}`);
    }
    for (const [scorer, { kind, scores }] of scoresThen) {
      const now = scoresNow.get(scorer);

      if (now) {
        const entry = pairs.get(scorer) ?? { kind, pairs: [] };
        entry.pairs.push({ before: scores, after: now.scores });
        pairs.set(scorer, entry);
        const change = { caseId, scorer, kind, before: mean(scores), after: mean(now.scores) };
        if (Math.abs(change.after - change.before) > ROUNDING) comparison.changes.push(change);
      } else if (!failed(result) && stillScoring.has(scorer)) {
        comparison.unscored.push({ caseId, scorer });
      }
    }
  }

  for (const [scorer, { kind, pairs: scored }] of pairs) {
    const [was, is] = [scored.flatMap((pair) => pair.before), scored.flatMap((pair) => pair.after)].map(mean);
    comparison.moves.push({ scorer, kind, before: was!, after: is!, real: isReal(scored) });
  }
  if (ran.length > 0) {
    const [was, is] = [ran.flatMap(({ before: runs }) => runs), ran.flatMap(({ after: runs }) => runs)].map(mean);
    comparison.ran = { before: was!, after: is!, real: isReal(ran) };
  }
  // Once is a provider's bad minute, in one line, and no reason to fail.
  if (!comparison.ran.real && comparison.ran.after > 0 && comparison.ran.before - comparison.ran.after >= 0.1) {
    comparison.suspects.push(`${percent(comparison.ran.before)} of all runs finished, and now ${percent(comparison.ran.after)}`);
  }
  const certain = new Set(comparison.moves.filter(({ real }) => real).map(({ scorer }) => scorer));
  for (const { caseId, scorer, kind, before: was, after: is } of comparison.changes) {
    const repeats = after.cases.find(({ id }) => id === caseId)!.runs.length;
    if (kind === 'check' && repeats >= 3 && was - is >= 0.5 && !certain.has(scorer)) {
      comparison.suspects.push(`${caseId} / ${scorer}: ${percent(was)} → ${percent(is)}`);
    }
  }
  comparison.canTell = [...pairs.values()].some(({ kind, pairs: scored }) => kind === 'check' && canTell(scored));

  comparison.changes.sort((a, b) => a.after - a.before - (b.after - b.before));
  return comparison;
}

/**
 * Why `after` is worse than `before`, or an empty list. For agents that never
 * pass every check: it asks only for no more trouble than the saved run had.
 * Drops that chance explains do not count, and neither do judges. A provider
 * that times out once is chance too; a case that never finishes is not. A case
 * that is gone counts, because that is the easiest way to pass.
 */
export function regressions(name: string, { moves, before, after, ran, gone, removed, newlyLow }: Comparison, allowRemoved = false): string[] {
  if (ran.after === 0) return [`${name}: all ${after.errors.length} runs failed. ${after.errors[0]?.error ?? ''}`.trim()];
  const now = new Set(after.scorers.map((scorer) => scorer.name));
  const checks = before.scorers.filter(({ kind }) => kind === 'check');
  return [
    ...gone.map((caseId) => `${name} / ${caseId}: ran before, and does not now`),
    ...(gone.length === 0 && ran.real && ran.after < ran.before
      ? [`${name}: ${percent(ran.before)} of the runs finished, and now ${percent(ran.after)}`]
      : []),
    ...(allowRemoved ? [] : removed.map((caseId) => `${name} / ${caseId}: was in the saved run, and is not here. Use --allow-removed if that is meant`)),
    ...(checks.length === 0 ? [`${name}: no check to compare`] : []),
    ...(allowRemoved ? [] : checks.filter((scorer) => !now.has(scorer.name)).map((scorer) => `${name} / ${scorer.name}: scored before, and does not now. Use --allow-removed if that is meant`)),
    ...moves
      .filter((move) => move.kind === 'check' && move.real && move.after < move.before)
      .map((move) => `${name} / ${move.scorer}: ${percent(move.before)} → ${percent(move.after)}`),
    ...newlyLow
      .filter(({ certain }) => certain)
      .map(({ caseId, scorer }) => `${name} / ${caseId} / ${scorer}: did not apply before, and now 0%`),
  ];
}
