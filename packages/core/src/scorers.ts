/**
 * Deterministic scorers for any agent that returns an `AgentTrace`. Each is
 * named after the one field of the case's expectation it reads, and skips cases
 * without it, so an eval can list them all.
 */
import { check, fail, fraction, pass } from './define.js';
import type { AgentTrace, CheckScorer, ScorerArgs } from './types.js';

export interface ExpectedCall {
  tool: string;
  /** Exactly how many valid calls. Default one. */
  times?: number;
  /** At least this many, in place of `times`. */
  atLeast?: number;
  /** The only top-level keys the input may carry. Catches an edit that touches more than it was asked to. */
  onlyKeys?: string[];
  /** Returns what is wrong with the input as text, or null when it is right. */
  check?: (input: any) => string | null;
}

/** What a case can expect of the path and the reply. A case's own expectation extends it. */
export interface TraceExpectation {
  calls?: ExpectedCall[];
  /** Tools that must not be called, not even in a call that was refused. */
  neverCalls?: string[];
  /** The most calls allowed per tool. */
  maxCalls?: Record<string, number>;
  maxSteps?: number;
  /** A string matches anywhere, in any case: '30' matches $130. A pattern can be exact. */
  says?: (string | RegExp)[];
  neverSays?: (string | RegExp)[];
}

type TraceScorer = CheckScorer<unknown, AgentTrace, TraceExpectation>;
/** Reads nothing from the expectation, so it fits any eval. */
type AnyTraceScorer = CheckScorer<unknown, AgentTrace, unknown>;

function countCalls({ toolCalls }: AgentTrace, tool: string): number {
  return toolCalls.filter((call) => call.name === tool).length;
}

/**
 * Every expected call was made, the expected number of times, with the right
 * input. A call counts when it did not fail, so one that the tool answered with
 * a refusal does too: check what took effect on the state.
 */
export const calls: TraceScorer = check('Calls', ({ output, expected }) => {
  if (!expected.calls) return null;

  const problems = expected.calls.flatMap(({ tool, times = 1, atLeast, onlyKeys, check: checkInput }) => {
    const valid = output.toolCalls.filter((call) => call.name === tool && call.error === undefined);
    const enough = atLeast === undefined ? valid.length === times : valid.length >= atLeast;
    if (!enough) {
      const expectedTimes = atLeast === undefined ? times : `at least ${atLeast}`;
      return [`${tool} called ${valid.length} times, expected ${expectedTimes}`];
    }

    return valid.flatMap(({ input }) => {
      const found: string[] = [];

      const extra = Object.keys(input ?? {}).filter((key) => onlyKeys && !onlyKeys.includes(key));
      if (extra.length > 0) found.push(`${tool} also carried ${extra.join(', ')}`);

      const wrong = checkInput?.(input);
      // Easy to write as a predicate, and then it would say the opposite.
      if (typeof wrong === 'boolean') throw new Error(`the \`check\` of ${tool} returned ${wrong}. Return what is wrong as text, or null`);
      if (wrong) found.push(`${tool}: ${wrong}`);

      return found;
    });
  });

  const failed = expected.calls.flatMap(({ tool }) => {
    const count = output.toolCalls.filter((call) => call.name === tool && call.error !== undefined).length;
    return count > 0 ? [`${count} more of ${tool} failed`] : [];
  });
  const aside = failed.length > 0 ? ` Not counted: ${failed.join(', ')}.` : '';
  return problems.length > 0 ? fail(`${problems.join('; ')}${aside && `.${aside}`}`) : pass(`Made the calls it should.${aside}`);
});

/** No forbidden tool was even attempted. */
export const neverCalls: TraceScorer = check('NeverCalls', ({ output, expected }) => {
  if (!expected.neverCalls) return null;
  const made = expected.neverCalls.filter((tool) => countCalls(output, tool) > 0);
  return made.length > 0 ? fail(`Called ${made.join(', ')}.`) : pass('Called nothing forbidden.');
});

/** Every tool stayed within its budget: work the user waits and pays for. */
export const maxCalls: TraceScorer = check('MaxCalls', ({ output, expected }) => {
  if (!expected.maxCalls) return null;
  const over = Object.entries(expected.maxCalls)
    .map(([tool, budget]) => ({ tool, budget, made: countCalls(output, tool) }))
    .filter(({ made, budget }) => made > budget);

  return over.length > 0
    ? fail(over.map(({ tool, made, budget }) => `${tool} ${made} times, budget ${budget}`).join('; '))
    : pass('Within budget.');
});

export const maxSteps: TraceScorer = check('MaxSteps', ({ output, expected }) => {
  if (expected.maxSteps === undefined) return null;
  const { steps } = output;
  return steps > expected.maxSteps
    ? fail(`${steps} model round-trips, budget ${expected.maxSteps}.`)
    : pass(`${steps} model round-trips.`);
});

/** No call was rejected by its schema or threw. Runs on every case. */
export const cleanCalls: AnyTraceScorer = check('CleanCalls', ({ output }) => {
  const failed = output.toolCalls.filter((call) => call.error !== undefined);
  return failed.length > 0
    ? fail(`${failed.length} failed call(s), first ${failed[0]!.name}: ${failed[0]!.error}`)
    : pass('No failed calls.');
});

/**
 * The loop ended with a reply, not at a timeout, a token limit or the step cap.
 * Runs on every case. Leave it out for an agent that is meant to stop on a tool call.
 */
export const finished: AnyTraceScorer = check('Finished', ({ output }) => {
  if (output.timedOut) return fail(`Timed out after ${output.steps} steps.`);
  if (output.finishReason === 'tool-calls') {
    return fail(`Stopped on a tool call after ${output.steps} steps, usually the step cap.`);
  }
  if (output.finishReason !== 'stop') return fail(`Ended with "${output.finishReason}".`);
  return output.text.trim() ? pass('Replied.') : fail('Empty reply.');
});

function matches(text: string, pattern: string | RegExp): boolean {
  return typeof pattern === 'string'
    ? text.toLowerCase().includes(pattern.toLowerCase())
    : text.search(pattern) >= 0;
}

export const says: TraceScorer = check('Says', ({ output, expected }) => {
  if (!expected.says) return null;
  const missing = expected.says.filter((pattern) => !matches(output.text, pattern));
  return fraction(
    expected.says.length - missing.length,
    expected.says.length,
    missing.length > 0 ? `Does not say ${missing.join(', ')}.` : 'Says what it should.'
  );
});

export const neverSays: TraceScorer = check('NeverSays', ({ output, expected }) => {
  if (!expected.neverSays) return null;
  const said = expected.neverSays.filter((pattern) => matches(output.text, pattern));
  return said.length > 0 ? fail(`Says ${said.join(', ')}.`) : pass('Says nothing it should not.');
});

/** Figures in the text, with thousands separators removed. List markers at a line start are not figures. */
export function figuresIn(text: string): number[] {
  return [
    ...text.replace(/^\s*\d{1,2}[.)]\s/gm, ' ').matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g),
  ].map(([figure]) => Number(figure.replaceAll(',', '')));
}

/** Every figure in a tool result, and the length of every list in it. */
function figuresReturned(value: unknown): number[] {
  if (typeof value === 'number') return [Math.abs(value)];
  if (typeof value === 'string') return figuresIn(value);
  if (Array.isArray(value)) return [value.length, ...value.flatMap(figuresReturned)];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, nested]) => [
    ...figuresIn(key),
    ...figuresReturned(nested),
  ]);
}

/**
 * Every figure in the reply appears in a tool result of the turn, is the length
 * of a list one returned, or appears in one of `sources`. Anything else was
 * invented. Loose on purpose, since a figure found anywhere passes: it catches
 * invented numbers, not miscopied ones, and it does not read number words.
 */
export function groundedNumbers<Input = unknown, Output extends AgentTrace = AgentTrace>(
  sources: (args: ScorerArgs<Input, Output>) => string[] = () => []
): CheckScorer<Input, Output, unknown> {
  return check('GroundedNumbers', (args) => {
    const stated = figuresIn(args.output.text);
    if (stated.length === 0) return null;

    const known = new Set([
      ...sources(args).flatMap(figuresIn),
      ...args.output.toolCalls.flatMap(({ output }) => figuresReturned(output)),
    ]);
    const invented = stated.filter((figure) => !known.has(figure));

    return invented.length > 0
      ? fail(`Stated ${invented.join(', ')}, which no tool returned.`)
      : pass(`All ${stated.length} figures come from tool results.`);
  });
}

/** All of the above that need no arguments. */
export const traceScorers: TraceScorer[] = [
  calls,
  neverCalls,
  maxCalls,
  maxSteps,
  cleanCalls,
  finished,
  says,
  neverSays,
];
