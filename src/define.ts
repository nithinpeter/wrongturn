import type { TraceExpectation } from './scorers.js';
import type { TracesFrom } from './sources.js';
import type {
  CheckScorer,
  Conversation,
  EvalCase,
  JudgeScorer,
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

/** A judge as a rule. It costs a call of a model for each conversation. */
export interface JudgeRule extends JudgeScorer<any, Conversation, any> {
  /** The share of conversations it is asked about in production. Default all. */
  sample?: number;
  /** The share it has to hold in. Default all. */
  atLeast?: number;
  /** Tools it names, so that one that is spelled wrong is noticed. */
  tools?: string[];
}

export interface ChecksSpec {
  /** The `service.name` in the traces. Unset means every agent. */
  agent?: string;
  /** Where its conversations are. Unset means: the file or the server that the command line names. */
  traces?: TracesFrom;
  checks: readonly (CheckScorer<any, Conversation, TraceExpectation> | JudgeRule)[];
}

export interface ChecksDefinition extends ChecksSpec {
  type: 'checks';
}

/** Rules that hold for every conversation of an agent. */
export function defineChecks(spec: ChecksSpec): ChecksDefinition {
  if (spec.checks.length === 0) throw new Error('defineChecks: has no checks');
  const repeated = firstRepeated(spec.checks.map(({ name }) => name));
  if (repeated !== undefined) throw new Error(`defineChecks: two checks are called "${repeated}"`);
  return { type: 'checks', ...spec };
}

/** The name of two rules for the same agent. Both would write their score in one place. */
export function repeatedRule(specs: readonly ChecksDefinition[]): string | undefined {
  for (const [index, { agent, checks }] of specs.entries()) {
    const others = specs.slice(index + 1).filter((other) => agent === undefined || other.agent === undefined || agent === other.agent);
    const names = new Set(others.flatMap((other) => other.checks.map(({ name }) => name)));
    const twice = checks.find(({ name }) => names.has(name));
    if (twice) return twice.name;
  }
  return undefined;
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
