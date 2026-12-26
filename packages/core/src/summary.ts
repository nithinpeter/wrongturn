import type { CaseResult, EvalResult, ScorerKind } from './types.js';

export interface ScorerSummary {
  name: string;
  kind: ScorerKind;
  mean: number;
  /** How many runs it scored. */
  scored: number;
}

/** A case and scorer whose score changed between repeats of the same case. */
export interface Flip {
  caseId: string;
  scorer: string;
  kind: ScorerKind;
  passed: number;
  runs: number;
}

export interface Summary {
  scorers: ScorerSummary[];
  flips: Flip[];
  errors: { caseId: string; run: number; error: string }[];
  /** Judgements that could not be made, and are not in the means. */
  unjudged: { caseId: string; run: number; scorer: string; reason: string }[];
  mean: { seconds: number; steps?: number; inputTokens?: number; outputTokens?: number; cost?: number };
  /** Of all runs with a price, in dollars. Unset when none has one. */
  cost?: number;
}

/** Means that differ by less than this differ only by floating-point rounding. */
export const ROUNDING = 1e-9;

export function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** The mean, or undefined when nothing was measured. */
function meanOf(values: readonly (number | undefined)[]): number | undefined {
  const known = values.filter((value) => value !== undefined);
  return known.length > 0 ? mean(known) : undefined;
}

/** Each scorer's scores for one case, in run order. */
export function scoresByScorer(
  result: CaseResult
): Map<string, { kind: ScorerKind; scores: number[] }> {
  const byScorer = new Map<string, { kind: ScorerKind; scores: number[] }>();

  for (const { name, kind, score } of result.runs.flatMap((run) => run.scores)) {
    const entry = byScorer.get(name) ?? { kind, scores: [] };
    entry.scores.push(score);
    byScorer.set(name, entry);
  }

  return byScorer;
}

export function summarise(cases: readonly CaseResult[]): Summary {
  const scorers = new Map<string, { kind: ScorerKind; scores: number[] }>();
  const flips: Flip[] = [];

  for (const result of cases) {
    for (const [scorer, { kind, scores }] of scoresByScorer(result)) {
      const entry = scorers.get(scorer) ?? { kind, scores: [] };
      // One by one: as arguments, a few hundred thousand would overflow the stack.
      for (const score of scores) entry.scores.push(score);
      scorers.set(scorer, entry);

      if (new Set(scores).size > 1) {
        const passed = scores.filter((score) => score === 1).length;
        flips.push({ caseId: result.id, scorer, kind, passed, runs: scores.length });
      }
    }
  }

  const runs = cases.flatMap((result) => result.runs);

  const costs = runs.flatMap((run) => run.trace?.cost ?? []);

  return {
    scorers: [...scorers].map(([name, { kind, scores }]) => ({
      name,
      kind,
      mean: mean(scores),
      scored: scores.length,
    })),
    flips,
    errors: cases.flatMap((result) =>
      result.runs.flatMap(({ run, error }) =>
        error === undefined ? [] : [{ caseId: result.id, run, error }]
      )
    ),
    unjudged: cases.flatMap((result) =>
      result.runs.flatMap(({ run, unjudged = [] }) =>
        unjudged.map(({ name, reason }) => ({ caseId: result.id, run, scorer: name, reason }))
      )
    ),
    mean: {
      seconds: meanOf(runs.map((run) => run.durationMs / 1000)) ?? 0,
      steps: meanOf(runs.map((run) => run.trace?.steps)),
      inputTokens: meanOf(runs.map((run) => run.trace?.usage?.inputTokens)),
      outputTokens: meanOf(runs.map((run) => run.trace?.usage?.outputTokens)),
      cost: meanOf(costs),
    },
    ...(costs.length > 0 ? { cost: costs.reduce((sum, cost) => sum + cost, 0) } : {}),
  };
}

/**
 * Why these results fail a gate, or an empty list. Only checks count: a judge
 * moves between runs of unchanged code. An eval in which no check scored
 * anything fails, since nothing shows that it holds.
 */
export function gateFailures(results: readonly EvalResult[], minimum: number): string[] {
  if (results.length === 0) return ['no case ran'];

  return results.flatMap(({ name, cases }) => {
    const { scorers, errors } = summarise(cases);
    const checks = scorers.filter((scorer) => scorer.kind === 'check');
    const runs = cases.reduce((sum, one) => sum + one.runs.length, 0);
    // A provider that is down would otherwise fill the page with the same line.
    if (errors.length === runs) return [`${name}: all ${runs} runs failed. ${errors[0]?.error ?? ''}`.trim()];
    const failures = errors.map(({ caseId, error }) => `${name} / ${caseId}: ${error}`);

    if (checks.length === 0) failures.push(`${name}: no check scored anything`);

    for (const { name: scorer, mean: share } of checks) {
      if (share < minimum - ROUNDING) {
        failures.push(`${name} / ${scorer}: ${percent(share)}, needs ${percent(minimum)}`);
      }
    }

    return failures;
  });
}

/** The model to show: the override, or what production turned out to use. */
export function modelOf({ model, cases }: EvalResult): string {
  if (model !== 'production') return model;
  const used = new Set(cases.flatMap(({ runs }) => runs.flatMap(({ trace }) => trace?.modelId ?? [])));
  return used.size > 0 ? `${[...used].join(', ')} (production)` : model;
}

/** Two digits that say something, however small. */
export function dollars(cost: number): string {
  return `$${cost >= 1 || cost === 0 ? cost.toFixed(2) : Number(cost.toPrecision(2)).toFixed(Math.max(2, 1 - Math.floor(Math.log10(cost))))}`;
}

export function percent(share: number): string {
  return `${Number((share * 100).toFixed(1))}%`;
}
