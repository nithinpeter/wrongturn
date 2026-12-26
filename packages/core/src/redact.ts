import { readable } from './readable.js';
import type { Recording } from './recording.js';
import type { CaseResult, CaseRun, EvalResult } from './types.js';

/** Changes one text, and returns it unchanged when there is nothing to hide. */
export type Redact = (text: string) => string;

function inside(value: unknown, redact: Redact): unknown {
  if (typeof value === 'string') return redact(value);
  if (typeof value === 'number') {
    // A card or an account can be a number too.
    const text = String(value);
    const changed = redact(text);
    return changed === text ? value : changed;
  }
  if (Array.isArray(value)) return value.map((item) => inside(item, redact));
  if (typeof value !== 'object' || value === null) return value;
  const changed: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    // Two names can become the same one, and neither value may get lost.
    let name = redact(key);
    for (let count = 2; Object.hasOwn(changed, name); count++) name = `${redact(key)} (${count})`;
    Object.defineProperty(changed, name, { value: inside(item, redact), enumerable: true, configurable: true, writable: true });
  }
  return changed;
}

/** As it would be saved, so that no text hides in a class or a getter. */
export function redacted(value: unknown, redact: Redact): unknown {
  const json = JSON.stringify(value, readable);
  return json === undefined ? undefined : inside(JSON.parse(json), redact);
}

/** Everything a run holds of what people and models wrote. Names of tools, scorers and models stay. */
export function redactRun(run: CaseRun, redact: Redact): CaseRun {
  const { trace } = run;
  return {
    ...run,
    ...('output' in run ? { output: redacted(run.output, redact) } : {}),
    ...(run.error !== undefined ? { error: redact(run.error) } : {}),
    ...(trace && {
      trace: {
        ...trace,
        ...(trace.sent && { sent: redacted(trace.sent, redact) as typeof trace.sent }),
        ...(trace.calls && {
          calls: trace.calls.map((call) => ({
            ...call,
            ...('input' in call ? { input: redacted(call.input, redact) } : {}),
            ...('output' in call ? { output: redacted(call.output, redact) } : {}),
            ...(call.error !== undefined ? { error: redact(call.error) } : {}),
          })),
        }),
      },
    }),
    scores: run.scores.map((score) => ({ ...score, reason: redact(score.reason) })),
    ...(run.unjudged && { unjudged: run.unjudged.map((one) => ({ ...one, reason: redact(one.reason) })) }),
  };
}

/** For runs that were saved without it. */
export function redactResults(results: EvalResult[], redact: Redact): EvalResult[] {
  return results.map((result) => ({
    ...result,
    cases: result.cases.map((one) => ({ ...redactCase(one, redact), runs: one.runs.map((run) => redactRun(run, redact)) })),
  }));
}

export function redactCase(result: CaseResult, redact: Redact): CaseResult {
  return { ...result, input: redacted(result.input, redact), expected: redacted(result.expected, redact) };
}

export function redactRecording(recording: Recording, redact: Redact): Recording {
  return {
    ...recording,
    messages: redacted(recording.messages, redact) as unknown[],
    calls: recording.calls.map((call) => ({
      ...call,
      input: redacted(call.input, redact),
      ...('output' in call ? { output: redacted(call.output, redact) } : {}),
      ...(call.error !== undefined ? { error: redact(call.error) } : {}),
    })),
    reply: redact(recording.reply),
  };
}
