import { mean, percent, ROUNDING, scoresByScorer, summarise, type Summary } from './summary.js';
import type { CaseResult, EvalResult, ScorerKind } from './types.js';

export interface ScoreChange {
  caseId: string;
  scorer: string;
  kind: ScorerKind;
  before: number;
  after: number;
}

export interface Comparison {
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

  const comparison: Comparison = {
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
        const change = { caseId, scorer, kind, before: mean(scores), after: mean(now.scores) };
        if (Math.abs(change.after - change.before) > ROUNDING) comparison.changes.push(change);
      } else if (!failed(result) && stillScoring.has(scorer)) {
        comparison.unscored.push({ caseId, scorer });
      }
    }
  }

  comparison.changes.sort((a, b) => a.after - a.before - (b.after - b.before));
  return comparison;
}

/**
 * Why `after` is worse than `before`, or an empty list. For agents that never
 * pass every check: it asks for no more than the saved run had. Only checks count.
 */
export function regressions(name: string, { before, after, newlyFailing }: Comparison, allowed: number): string[] {
  const now = new Map(after.scorers.map((scorer) => [scorer.name, scorer.mean]));
  const failures = newlyFailing.map((caseId) => `${name} / ${caseId}: ran before, and does not now`);

  for (const { name: scorer, kind, mean: was } of before.scorers) {
    if (kind !== 'check') continue;
    const is = now.get(scorer);
    if (is === undefined) failures.push(`${name} / ${scorer}: scored before, and does not now`);
    else if (was - is > allowed + ROUNDING) failures.push(`${name} / ${scorer}: ${percent(was)} → ${percent(is)}`);
  }
  if (before.scorers.every(({ kind }) => kind !== 'check')) failures.push(`${name}: no check to compare`);
  return failures;
}
