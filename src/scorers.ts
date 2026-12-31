/** The rules that need more than a line, for any agent that gives an `AgentTrace`. `rules.ts` gives them their names. */
import { check, fail, pass } from './define.js';
import type { AgentTrace, CheckScorer } from './types.js';

/** What a rule allows. */
export interface TraceExpectation {
  /** Tools that must not be called, not even in a call that was refused. */
  neverCalls?: string[];
  /** The most calls allowed per tool. */
  maxCalls?: Record<string, number>;
  maxSteps?: number;
}

type TraceScorer = CheckScorer<unknown, AgentTrace, TraceExpectation>;
/** Reads nothing from the expectation, so it fits any eval. */
type AnyTraceScorer = CheckScorer<unknown, AgentTrace, unknown>;

function countCalls({ toolCalls }: AgentTrace, tool: string): number {
  return toolCalls.filter((call) => call.name === tool).length;
}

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

/**
 * Whenever `then` is called, `first` was called before it, in an earlier step
 * and without failing. In the same step the model had not read its result yet.
 */
export function before(first: string, then: string): AnyTraceScorer {
  return check(`${first} before ${then}`, ({ output }) => {
    const later = output.toolCalls.filter(({ name }) => name === then);
    if (later.length === 0) return null;
    const ready = Math.min(...output.toolCalls.filter(({ name, error }) => name === first && error === undefined).map(({ step }) => step));
    const early = later.find(({ step }) => step <= ready);
    if (!early) return pass(`Called ${first} first.`);
    return fail(`Called ${then} in step ${early.step}, ${ready === Infinity ? `and never ${first}` : `and ${first} only in step ${ready}`}.`);
  });
}
