import { canTell, isReal, type Pair } from './chance.js';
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
  /** Per case and scorer, worst first. */
  changes: ScoreChange[];
  /** Over the cases both runs have. */
  before: Summary;
  after: Summary;
  /** Cases that failed to run in one of the two and not in the other. */
  newlyFailing: string[];
  recovered: string[];
  /** Scored before and not now, though the case ran and the scorer still scores others. */
  unscored: { caseId: string; scorer: string }[];
  added: string[];
  removed: string[];
}

function failed(result: CaseResult): boolean {
  return result.runs.some((run) => run.error !== undefined);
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
    changes: [],
    before: summarise(before.cases.filter((result) => laterIds.has(result.id))),
    after: summarise(shared),
    newlyFailing: [],
    recovered: [],
    unscored: [],
    added: after.cases.filter((result) => !earlierById.has(result.id)).map(({ id }) => id),
    removed: before.cases.filter((result) => !laterIds.has(result.id)).map(({ id }) => id),
  };
  const stillScoring = new Set(comparison.after.scorers.map((scorer) => scorer.name));

  for (const result of shared) {
    const earlier = earlierById.get(result.id)!;
    const caseId = result.id;

    if (failed(result) && !failed(earlier)) comparison.newlyFailing.push(caseId);
    if (!failed(result) && failed(earlier)) comparison.recovered.push(caseId);

    const scoresNow = scoresByScorer(result);
    for (const [scorer, { kind, scores }] of scoresByScorer(earlier)) {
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
  comparison.canTell = [...pairs.values()].some(({ kind, pairs: scored }) => kind === 'check' && canTell(scored));

  comparison.changes.sort((a, b) => a.after - a.before - (b.after - b.before));
  return comparison;
}

/**
 * Why `after` is worse than `before`, or an empty list. For agents that never
 * pass every check: it asks only for no more trouble than the saved run had.
 * Drops that chance explains do not count, and neither do judges.
 */
export function regressions(name: string, { moves, before, after, newlyFailing }: Comparison): string[] {
  const now = new Set(after.scorers.map((scorer) => scorer.name));
  const checks = before.scorers.filter(({ kind }) => kind === 'check');
  return [
    ...newlyFailing.map((caseId) => `${name} / ${caseId}: ran before, and does not now`),
    ...(checks.length === 0 ? [`${name}: no check to compare`] : []),
    ...checks.filter((scorer) => !now.has(scorer.name)).map((scorer) => `${name} / ${scorer.name}: scored before, and does not now`),
    ...moves
      .filter((move) => move.kind === 'check' && move.real && move.after < move.before)
      .map((move) => `${name} / ${move.scorer}: ${percent(move.before)} → ${percent(move.after)}`),
  ];
}
