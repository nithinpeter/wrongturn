import { type EvalDefinition, type Price, requireCount } from './define.js';
import { messageOf } from './message-of.js';
import { isAgentTrace, traceOf } from './trace.js';
import { type Redact, redactCase, redactRun } from './redact.js';
import type {
  AgentTrace,
  CaseResult,
  CaseRun,
  EvalCase,
  EvalResult,
  Judge,
  Reporter,
  RunTrace,
  ScoreResult,
  Scorer,
  Unjudged,
} from './types.js';

export interface RunOptions {
  runs?: number;
  modelId?: string;
  judge?: Judge;
  reporters?: Reporter[];
  /** By model id. */
  prices?: Record<string, Price>;
  /** Changes every text of a run after it is scored, before anything reports or saves it. */
  redact?: Redact;
}

/** Works through `items` with at most `limit` in flight, keeping their order. */
export async function pool<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;

  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function isScore(value: unknown): boolean {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

/**
 * A check that throws or gives no usable score scores 0, so a broken one cannot
 * pass a gate. A judge that does is no fault of the agent, so it gives no score.
 */
async function applyScorer(
  scorer: Scorer<unknown, unknown, unknown>,
  evalCase: EvalCase<unknown, unknown>,
  output: unknown,
  judge: Judge | undefined
): Promise<ScoreResult | Unjudged | null> {
  const { name, kind } = scorer;
  const unusable = (reason: string) =>
    kind === 'judge' ? { name, reason } : { name, kind, score: 0, reason };
  const args = {
    input: evalCase.input,
    output,
    expected: evalCase.expected,
    caseId: evalCase.id,
  };

  try {
    let value;
    if (scorer.kind === 'check') value = await scorer.score(args);
    else if (judge) value = await scorer.score({ ...args, judge });
    else return null;

    if (value === null) return null;
    if (!isScore(value?.score)) {
      return unusable(`gave no score from 0 to 1, but ${value?.score}: ${value?.reason}`);
    }
    return { name, kind, score: value.score, reason: value.reason };
  } catch (error) {
    return unusable(kind === 'judge' ? messageOf(error) : `scorer threw: ${messageOf(error)}`);
  }
}

function traceFor(spec: EvalDefinition, output: unknown): RunTrace | undefined {
  if (spec.trace) return spec.trace(output);
  return isAgentTrace(output) ? traceOf(output) : undefined;
}

/**
 * What the agent did before the task threw, when the error carries it as
 * `trace`. An agent that refuses by throwing is worth reading too.
 */
function traceOn(error: unknown): AgentTrace | undefined {
  const trace = typeof error === 'object' && error !== null && 'trace' in error ? error.trace : undefined;
  return isAgentTrace(trace) ? trace : undefined;
}

async function runCase(
  spec: EvalDefinition,
  evalCase: EvalCase<unknown, unknown>,
  run: number,
  { modelId, judge }: RunOptions
): Promise<CaseRun> {
  const startedAt = performance.now();
  const caseRun: CaseRun = { run, durationMs: 0, scores: [] };

  try {
    caseRun.output = await spec.task(evalCase.input, { caseId: evalCase.id, modelId, run });
  } catch (error) {
    caseRun.error = messageOf(error);
    const until = traceOn(error);
    if (until) Object.assign(caseRun, { output: { ...until, sent: undefined }, trace: traceOf(until) });
  }
  caseRun.durationMs = Math.round(performance.now() - startedAt);
  if (caseRun.error !== undefined) return caseRun;

  try {
    caseRun.trace = traceFor(spec, caseRun.output);
  } catch (error) {
    caseRun.error = `trace: ${messageOf(error)}`;
    return caseRun;
  }

  const applied = await Promise.all(
    spec.scorers.map((scorer) => applyScorer(scorer, evalCase, caseRun.output, judge))
  );
  const unjudged: Unjudged[] = [];
  for (const result of applied) {
    if (result === null) continue;
    if ('score' in result) caseRun.scores.push(result);
    else unjudged.push(result);
  }
  if (unjudged.length > 0) caseRun.unjudged = unjudged;
  // The trace has it too, and it is the largest part of a run.
  if (caseRun.trace?.sent && isAgentTrace(caseRun.output) && caseRun.output.sent) {
    const { sent: _sent, ...output } = caseRun.output;
    caseRun.output = output;
  }

  return caseRun;
}

/** Undefined without a price: a guess would look like a measurement. */
function costOf({ usage, modelId }: RunTrace, prices: RunOptions['prices'], asked: string | undefined): number | undefined {
  // The provider may answer with a dated name, such as `gpt-5.4-2026-03-05`.
  const price = prices?.[modelId ?? ''] ?? prices?.[asked ?? ''];
  if (!usage || !price) return undefined;
  const { input, output, cachedInput = input } = price;
  const cached = usage.cachedInputTokens ?? 0;
  return ((usage.inputTokens - cached) * input + cached * cachedInput + usage.outputTokens * output) / 1_000_000;
}

/** The part of `provider/model` before the slash. */
function familyOf(modelId: string | undefined): string | undefined {
  return modelId?.includes('/') ? modelId.split('/')[0] : undefined;
}

function sameFamilyWarning(
  cases: CaseResult[],
  { judge, modelId }: RunOptions
): string[] {
  const judgeFamily = familyOf(judge?.modelId);
  const runs = cases.flatMap((result) => result.runs);
  const usedJudge = runs.some((run) => run.unjudged || run.scores.some((score) => score.kind === 'judge'));
  if (!judge || !judgeFamily || !usedJudge) return [];

  const judgedModel = [modelId, ...runs.map((run) => run.trace?.modelId)].find(
    (candidate) => familyOf(candidate) === judgeFamily
  );

  return judgedModel
    ? [`${judge.modelId} is judging ${judgedModel}: use a judge from another model family.`]
    : [];
}

/** Runs every case of one eval. */
export async function runEval(
  spec: EvalDefinition,
  options: RunOptions = {}
): Promise<EvalResult> {
  const runs = options.runs ?? spec.runs ?? 1;
  requireCount('runs', runs);

  const reporters = options.reporters ?? [];
  // A set, because a reporter that is down fails the same way on every run.
  const reporterErrors = new Set<string>();
  const startedAt = new Date().toISOString();

  /** A reporter that fails must not cost the results of model calls already paid for. */
  async function report(send: (reporter: Reporter) => void | Promise<void>): Promise<void> {
    for (const reporter of reporters) {
      try {
        await send(reporter);
      } catch (error) {
        reporterErrors.add(messageOf(error));
      }
    }
  }

  const { redact } = options;
  const cases = await pool(spec.cases, spec.concurrency ?? 4, async (evalCase) => {
    const plain: CaseResult = {
      id: evalCase.id,
      category: evalCase.category,
      input: evalCase.input,
      expected: evalCase.expected,
      runs: [],
    };
    const result = redact ? redactCase(plain, redact) : plain;

    // One after another: providers can answer identical requests in flight
    // together identically, and then a repeat measures nothing.
    for (let run = 0; run < runs; run++) {
      const inFull = await runCase(spec, evalCase, run, options);
      const cost = inFull.trace && costOf(inFull.trace, options.prices, options.modelId);
      if (cost !== undefined) inFull.trace!.cost = cost;
      const caseRun = redact ? redactRun(inFull, redact) : inFull;
      result.runs.push(caseRun);
      await report((reporter) => reporter.onRun?.(spec.name, result, caseRun));
    }

    return result;
  });

  const evalResult: EvalResult = {
    name: spec.name,
    startedAt,
    model: options.modelId ?? 'production',
    judgeModel: options.judge?.modelId,
    cases,
    skippedJudges: options.judge
      ? []
      : spec.scorers.filter(({ kind }) => kind === 'judge').map(({ name }) => name),
    warnings: sameFamilyWarning(cases, options),
    reporterErrors: [],
  };

  await report((reporter) => reporter.onEval?.(evalResult));
  evalResult.reporterErrors = [...reporterErrors];
  return evalResult;
}
