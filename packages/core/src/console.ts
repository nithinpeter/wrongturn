import type { Comparison } from './compare.js';
import { print } from './originals.js';
import type { LabelReport } from './replay.js';
import { dollars, modelOf, percent, summarise } from './summary.js';
import type { CaseResult, CaseRun, EvalResult, PathStop, Reporter, RunTrace } from './types.js';

const MOST_STOPS = 12;
const LONGEST_PATH = 100;

type Write = (line: string) => void;

/** A reason as one line, whatever an error message put in it. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function kTokens(tokens: number): string {
  return `${(tokens / 1000).toFixed(1)}k`;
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
        `in ${kTokens(trace.usage.inputTokens).padStart(6)}`,
        `out ${kTokens(trace.usage.outputTokens).padStart(5)}`
      );
    }
    parts.push(` ${pathOf(trace) || 'no tools'}`);
  }

  return parts.join(' ');
}

/** One line per run as it finishes, `✗` lines for whatever fell short, then the summary. */
export function consoleReporter(write: Write = print): Reporter {
  return {
    onRun(_evalName, result, run) {
      const label = runLabel(result, run);
      write(`  · ${traceLine(label, run)}`);
      if (run.error !== undefined) write(`  ✗ ${label}: failed: ${oneLine(run.error)}`);

      for (const { name, score, reason } of run.scores) {
        if (score < 1) write(`  ✗ ${label} / ${name}: ${oneLine(reason)}`);
      }
      for (const { name, reason } of run.unjudged ?? []) {
        write(`  ? ${label} / ${name}: could not judge: ${oneLine(reason)}`);
      }
    },

    onEval(result) {
      for (const line of summaryLines(result)) write(line);
    },
  };
}

function summaryLines(result: EvalResult): string[] {
  const summary = summarise(result.cases);
  const { seconds, steps, inputTokens, outputTokens } = summary.mean;
  const runCount = result.cases.reduce((sum, { runs }) => sum + runs.length, 0);
  const judge = result.judgeModel ? `, judge ${result.judgeModel}` : '';

  const cost = [`${seconds.toFixed(1)}s`];
  if (steps !== undefined) cost.push(`${steps.toFixed(1)} steps`);
  if (inputTokens !== undefined) cost.push(`in ${kTokens(inputTokens)}`);
  if (outputTokens !== undefined) cost.push(`out ${kTokens(outputTokens)}`);

  if (summary.mean.cost !== undefined) cost.push(dollars(summary.mean.cost));

  const lines = [
    '',
    `${result.name}: ${result.cases.length} cases, ${runCount} runs, model ${modelOf(result)}${judge}`,
  ];

  if (summary.errors.length > 0) {
    lines.push(`  ✗ ${summary.errors.length} of ${runCount} runs failed and are not in these scores`);
  }
  for (const { name, kind, mean, scored } of summary.scorers) {
    lines.push(`  ${name.padEnd(24)} ${percent(mean).padStart(6)}  ${kind}, ${scored} scored`);
  }
  for (const name of new Set(summary.unjudged.map(({ scorer }) => scorer))) {
    const count = summary.unjudged.filter(({ scorer }) => scorer === name).length;
    lines.push(`  ? ${name} could not judge ${count} of ${runCount} runs, which are not in its score`);
  }
  lines.push(`  mean per run: ${cost.join(', ')}`);
  if (summary.cost !== undefined) lines.push(`  all runs: ${dollars(summary.cost)}, without the judge`);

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

export function comparisonLines(name: string, comparison: Comparison): string[] {
  const { before, after, changes, moves, gone, newlyFailing, recovered, unscored, added, removed, edited } = comparison;
  const moved = new Map(moves.map((move) => [move.scorer, move]));
  const later = new Set(after.scorers.map((scorer) => scorer.name));
  const lines = [`${name}, compared with the saved run (cases both have):`];
  const known = new Set(before.scorers.map((scorer) => scorer.name));
  const unsure = new Set(moves.filter((move) => !move.real && move.before !== move.after).map(({ scorer }) => scorer));
  if (comparison.models) {
    lines.push(`  ! another model: ${comparison.models.before} → ${comparison.models.after}`);
  }

  if (before.errors.length > 0 || after.errors.length > 0) {
    const failedBefore = String(before.errors.length).padStart(6);
    lines.push(`  ${'failed runs'.padEnd(24)} ${failedBefore} → ${after.errors.length}`);
  }

  for (const { name: scorer, mean } of after.scorers) {
    // Over the cases it scored both times: any other mean would compare different cases.
    const move = moved.get(scorer);
    const from = move ? percent(move.before) : known.has(scorer) ? '-' : 'new';
    lines.push(`  ${scorer.padEnd(24)} ${from.padStart(6)} → ${percent(move?.after ?? mean)}${unsure.has(scorer) ? '  could be chance' : ''}`);
  }

  for (const { name: scorer, mean } of before.scorers) {
    if (later.has(scorer)) continue;
    lines.push(`  ${scorer.padEnd(24)} ${percent(mean).padStart(6)} → not scored`);
  }

  const costs: [string, number | undefined, number | undefined, (value: number) => string][] = [
    ['steps', before.mean.steps, after.mean.steps, (value) => value.toFixed(1)],
    ['input tokens', before.mean.inputTokens, after.mean.inputTokens, kTokens],
    ['output tokens', before.mean.outputTokens, after.mean.outputTokens, kTokens],
    ['cost', before.mean.cost, after.mean.cost, dollars],
  ];
  for (const [label, was, is, format] of costs) {
    if (was === undefined || is === undefined) continue;
    lines.push(`  ${label.padEnd(24)} ${format(was).padStart(6)} → ${format(is)}`);
  }

  for (const change of changes) {
    const mark = change.after < change.before ? '↓' : '↑';
    lines.push(
      `  ${mark} ${change.caseId} / ${change.scorer}: ${percent(change.before)} → ${percent(change.after)}`
    );
  }
  for (const { caseId, scorer, after: now } of comparison.newlyLow) lines.push(`  ↓ ${caseId} / ${scorer}: did not apply before → ${percent(now)}`);
  if (gone.length > 0) lines.push(`  ✗ no longer run: ${gone.join(', ')}`);
  const sometimes = newlyFailing.filter((caseId) => !gone.includes(caseId));
  if (sometimes.length > 0) lines.push(`  ✗ failed to run at least once: ${sometimes.join(', ')}`);
  if (recovered.length > 0) lines.push(`  runs again: ${recovered.join(', ')}`);
  if (unscored.length > 0) {
    const pairs = unscored.map(({ caseId, scorer }) => `${caseId} / ${scorer}`);
    lines.push(`  no longer scored: ${pairs.join(', ')}`);
  }
  if (edited.length > 0) {
    const left = comparison.comparedEdited ? '' : ', so its scores are not compared';
    lines.push(`  ! the case itself changed${left}: ${edited.join(', ')}`);
  }
  if (added.length > 0) lines.push(`  new cases: ${added.join(', ')}`);
  if (removed.length > 0) lines.push(`  cases not run: ${removed.join(', ')}`);

  return [...lines, ''];
}

export function reportLines(report: LabelReport, current: number | undefined): string[] {
  const line = (name: string, { agreed, of }: LabelReport['now']) =>
    `  ${name.padEnd(8)} agrees with the person on ${agreed} of ${of} (${percent(agreed / of)})`;
  const lines = [`${report.labelled} labelled rows`, line('now', report.now)];
  if (report.before) lines.push(line('before', report.before));

  if (report.sweep) {
    lines.push('', '  threshold  false positives  missed');
    for (const { threshold, falsePositives, missed } of report.sweep) {
      const mark = threshold === current ? '  ← current' : '';
      lines.push(
        `  ${threshold.toFixed(2).padEnd(9)}  ${String(falsePositives).padStart(15)}  ${String(missed).padStart(6)}${mark}`
      );
    }
  }

  return [
    ...lines,
    '',
    '  These rows are mostly disagreements, so the shares compare the two; they are not production rates.',
  ];
}
