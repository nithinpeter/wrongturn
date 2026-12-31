import { modelOf, percent, summarise } from './summary.js';
import type { CaseResult, CaseRun, EvalResult, PathStop, RunTrace } from './types.js';

const MOST_STOPS = 12;
const LONGEST_PATH = 100;

/** A reason as one line, whatever an error message put in it. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function kTokens(tokens: number): string {
  // The replies of a stand-in for the model are this short.
  return tokens < 100 ? String(tokens) : `${(tokens / 1000).toFixed(1)}k`;
}

function runLabel(result: CaseResult, { run }: CaseRun): string {
  return run === 0 ? result.id : `${result.id} (run ${run + 1})`;
}

/** `a→b+c`: `a`, and then `b` and `c` in one step. `[d]` is a graph node. */
function pathOf({ calls, tools }: RunTrace): string {
  if (!calls) return tools.join('→');
  // A graph passes many nodes. Beyond this only the calls say what a line has room for.
  const shown = calls.length > MOST_STOPS ? calls.filter(({ kind }) => !kind) : calls;
  let fits = Math.min(shown.length, MOST_STOPS);
  while (fits > 1 && joined(shown.slice(0, fits)).length > LONGEST_PATH) fits -= 1;
  const path = joined(shown.slice(0, fits));
  const all = shown.filter(({ kind }) => !kind).length;
  return shown.length > fits ? `${path}→… (${all} call${all === 1 ? '' : 's'})` : path;
}

function joined(calls: PathStop[]): string {
  return calls
    .map(({ name, step, kind }, index) => {
      const earlier = calls[index - 1];
      const together = earlier && !kind && !earlier.kind && earlier.step === step;
      return (earlier ? (together ? '+' : '→') : '') + (kind ? `[${name}]` : name);
    })
    .join('');
}

function traceLine(label: string, { durationMs, trace }: CaseRun): string {
  const parts = [label.padEnd(44), `${(durationMs / 1000).toFixed(1)}s`.padStart(6)];

  if (trace) {
    parts.push(`${trace.steps} step${trace.steps === 1 ? ' ' : 's'}`.padStart(8));
    if (trace.usage) {
      parts.push(
        `${kTokens(trace.usage.inputTokens).padStart(7)} tokens in`,
        `${kTokens(trace.usage.outputTokens).padStart(6)} out`
      );
    }
    parts.push(` ${pathOf(trace) || 'no tools'}`);
  }

  return parts.join(' ');
}

/** One line for a run, and `✗` lines for whatever fell short. */
export function runLines(result: CaseResult, run: CaseRun): string[] {
  const label = runLabel(result, run);
  return [
    `  · ${traceLine(label, run)}`,
    ...(run.error !== undefined ? [`  ✗ ${label}: failed: ${oneLine(run.error)}`] : []),
    ...run.scores.filter(({ score }) => score < 1).map(({ name, reason }) => `  ✗ ${label} / ${name}: ${oneLine(reason)}`),
    ...(run.unjudged ?? []).map(({ name, reason }) => `  ? ${label} / ${name}: could not judge: ${oneLine(reason)}`),
  ];
}

/** So that the numbers stand under each other. */
const widthOf = (scorers: { name: string }[]) => Math.min(60, Math.max(24, ...scorers.map(({ name }) => name.length)));

export function summaryLines(result: EvalResult): string[] {
  const summary = summarise(result.cases);
  const { seconds, steps, inputTokens, outputTokens } = summary.mean;
  const runCount = result.cases.reduce((sum, { runs }) => sum + runs.length, 0);
  const judge = result.judgeModel ? `, judge ${result.judgeModel}` : '';

  const cost = [`${seconds.toFixed(1)}s`];
  if (steps !== undefined) cost.push(`${steps.toFixed(1)} steps`);
  if (inputTokens !== undefined) cost.push(`${kTokens(inputTokens)} tokens in`);
  if (outputTokens !== undefined) cost.push(`${kTokens(outputTokens)} out`);

  const lines = [
    '',
    `${result.name}: ${result.cases.length} cases, ${runCount} runs, model ${modelOf(result).replace(/ \(production\)$/, '')}${judge}`,
  ];

  if (summary.errors.length > 0) {
    lines.push(`  ✗ ${summary.errors.length} of ${runCount} runs failed and are not in these scores`);
  }
  const width = widthOf(summary.scorers);
  for (const { name, kind, mean, scored } of summary.scorers) {
    lines.push(`  ${name.padEnd(width)} ${percent(mean).padStart(6)}  ${kind}, ${scored} scored`);
  }
  for (const name of new Set(summary.unjudged.map(({ scorer }) => scorer))) {
    const count = summary.unjudged.filter(({ scorer }) => scorer === name).length;
    lines.push(`  ? ${name} could not judge ${count} of ${runCount} runs, which are not in its score`);
  }
  lines.push(`  mean per run: ${cost.join(', ')}`);

  if (summary.flips.length > 0) lines.push('  flipped between runs:');
  for (const { caseId, scorer, passed, runs } of summary.flips) {
    lines.push(`    ${caseId} / ${scorer}: passed ${passed} of ${runs}`);
  }

  if (result.skippedJudges.length > 0) {
    lines.push(`  not judged (no judge, or --no-judge): ${result.skippedJudges.join(', ')}`);
  }
  for (const warning of result.warnings) lines.push(`  ! ${warning}`);

  return [...lines, ''];
}

