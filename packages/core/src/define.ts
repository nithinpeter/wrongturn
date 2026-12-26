import type {
  CheckScorer,
  EvalCase,
  Judge,
  JudgeScorer,
  Reporter,
  RunTrace,
  ScoreValue,
  Scorer,
  TaskContext,
} from './types.js';

export interface EvalSpec<Input, Output, Expected> {
  name: string;
  cases: readonly EvalCase<Input, Expected>[];
  /** The driver: one case in, one run of the production harness out. */
  task: (input: Input, context: TaskContext) => Promise<Output>;
  scorers: readonly Scorer<NoInfer<Input>, Output, NoInfer<Expected>>[];
  /**
   * What a run did and cost. Only needed when the output is not itself an
   * `AgentTrace`, such as a conversation of several loops: `(o) => traceOf(...o.turns)`.
   */
  trace?: (output: NoInfer<Output>) => RunTrace;
  /** Runs per case unless `--runs` says otherwise. Raise it for stages that rule on borderline input. */
  runs?: number;
  /** Cases in flight at once. Repeats of one case are always sequential. */
  concurrency?: number;
}

export interface EvalDefinition extends EvalSpec<any, any, any> {
  type: 'eval';
}

/** The first value that appears twice, if any. */
export function firstRepeated(values: readonly string[]): string | undefined {
  return values.find((value, index) => values.indexOf(value) !== index);
}

/** An unset environment variable arrives here as NaN, and would run nothing. */
export function requireCount(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a whole number above 0, got ${value}`);
  }
}

export function defineEval<Input, Output, Expected>(
  spec: EvalSpec<Input, Output, Expected>
): EvalDefinition {
  const { name, cases, scorers, runs, concurrency } = spec;

  if (cases.length === 0) throw new Error(`${name}: has no cases`);

  const repeatedCase = firstRepeated(cases.map(({ id }) => id));
  if (repeatedCase !== undefined) throw new Error(`${name}: two cases are called "${repeatedCase}"`);

  const repeatedScorer = firstRepeated(scorers.map((scorer) => scorer.name));
  if (repeatedScorer !== undefined) {
    throw new Error(`${name}: two scorers are called "${repeatedScorer}"`);
  }

  if (runs !== undefined) requireCount(`${name}: runs`, runs);
  if (concurrency !== undefined) requireCount(`${name}: concurrency`, concurrency);

  return { type: 'eval', ...spec };
}

/** In dollars per million tokens. */
export interface Price {
  input: number;
  /** Input the provider had in its cache. Default the same as `input`. */
  cachedInput?: number;
  output: number;
}

export interface Config {
  /** Where `*.eval.ts` files live, relative to the config. Default `evals`. */
  evalsDir?: string;
  /**
   * Builds the judge, given the `--judge-model` id if there was one. Return
   * undefined when it cannot be built (no API key) and judge scorers are skipped.
   */
  judge?: (modelId: string | undefined) => Judge | undefined;
  /** Extra places results go. The console reporter is always on. */
  reporters?: Reporter[];
  /** By model id, to show what a run cost: `{ 'openai/gpt-5.4': { input: 1.25, output: 10 } }`. */
  prices?: Record<string, Price>;
  /** Save every run to `.wrongturn/runs/`. Default true. The files hold inputs and replies. */
  save?: boolean;
  /**
   * Changes every text in a run: inputs, expectations, replies, calls and
   * reasons. It runs after scoring and before the console, the saved file, the
   * server and the reporters see it. Case ids are not changed.
   */
  redact?: (text: string) => string;
}

export function defineConfig(config: Config): Config {
  return config;
}

/** A deterministic scorer. Return null to skip a case it does not apply to. */
export function check<Input = unknown, Output = unknown, Expected = unknown>(
  name: string,
  score: CheckScorer<Input, Output, Expected>['score']
): CheckScorer<Input, Output, Expected> {
  return { kind: 'check', name, score };
}

/** A scorer that asks the judge. Return null to skip a case it does not apply to. */
export function judged<Input = unknown, Output = unknown, Expected = unknown>(
  name: string,
  score: JudgeScorer<Input, Output, Expected>['score']
): JudgeScorer<Input, Output, Expected> {
  return { kind: 'judge', name, score };
}

export function pass(reason: string): ScoreValue {
  return { score: 1, reason };
}

export function fail(reason: string): ScoreValue {
  return { score: 0, reason };
}

/** `passed` of `total` things checked. 1 when there was nothing to check. */
export function fraction(passed: number, total: number, reason: string): ScoreValue {
  return { score: total === 0 ? 1 : passed / total, reason };
}
