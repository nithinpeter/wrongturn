/** The report for a pull request: what got worse first, and why. */
import type { Comparison } from './compare.js';
import { dollars, percent, summarise, modelOf } from './summary.js';
import type { CaseResult, EvalResult } from './types.js';

/** The first line. A workflow finds its own comment by it, and does not write over another's. */
const REPORT_MARK = '<!-- wrongturn -->';
const MOST_ITEMS = 20;
const LONGEST_REASON = 300;

export interface ReportedEval {
  result: EvalResult;
  comparison?: Comparison;
}

export interface Report {
  evals: ReportedEval[];
  /** Evals the baseline has and this run does not. */
  removed?: string[];
  /** Why the gate failed. Undefined when nothing was gated. */
  failures?: string[];
  /** What it was compared with, in words. */
  baseline?: string;
  /** Where to see the run. */
  link?: string;
}

/**
 * Reasons quote what customers and models wrote. In code, a mention notifies
 * nobody and a link or a picture stays text.
 */
function quoted(text: string): string {
  const line = text.replace(/\s+/g, ' ').replaceAll('`', "'").trim();
  return `\`${line.length > LONGEST_REASON ? `${line.slice(0, LONGEST_REASON)}…` : line || ' '}\``;
}

function plain(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>|@#]/g, (character) => `\\${character}`);
}

function capped(items: string[]): string[] {
  if (items.length <= MOST_ITEMS) return items;
  return [...items.slice(0, MOST_ITEMS), `- and ${items.length - MOST_ITEMS} more`];
}

/** `2 of 5`, and the first reason why. */
function whyLow(result: CaseResult, scorer: string): string {
  const scores = result.runs.flatMap((run) => run.scores.filter(({ name }) => name === scorer));
  const low = scores.filter(({ score }) => score < 1);
  return low[0] ? `${low.length} of ${scores.length} fell short. ${quoted(low[0].reason)}` : '';
}

/** A case with nothing to compare with: what it scores now. */
function nowLines(one: CaseResult): string[] {
  const { scorers, errors } = summarise([one]);
  if (errors.length === one.runs.length) return [`- **${plain(one.id)}**: every run failed. ${quoted(errors[0]?.error ?? '')}`];
  const low = scorers.filter(({ mean }) => mean < 1);
  if (low.length === 0 && errors.length === 0) return [`- **${plain(one.id)}**: ${scorers.length > 0 ? `every score is full, over ${one.runs.length} run(s)` : 'no scorer applied to it'}`];
  return [
    ...(errors.length > 0 ? [`- **${plain(one.id)}**: ${errors.length} of ${one.runs.length} runs failed. ${quoted(errors[0]!.error)}`] : []),
    ...low.map(({ name, kind, mean }) => `- **${plain(one.id)}** / ${plain(name)}${kind === 'judge' ? ' (judge)' : ''}: ${percent(mean)}. ${whyLow(one, name)}`),
  ];
}

/** A scorer the saved run did not have, and the first reason it gave for a low score. */
function newScorerLines({ result, comparison }: Required<ReportedEval>): string[] {
  const shared = result.cases.filter(({ id }) => !comparison.added.includes(id));
  const known = new Set(comparison.scorersBefore);
  return summarise(shared).scorers.filter(({ name }) => !known.has(name)).map(({ name, kind, mean }) => {
    const low = shared.find((one) => one.runs.some((run) => run.scores.some((score) => score.name === name && score.score < 1)));
    return `- ${plain(name)}${kind === 'judge' ? ' (judge)' : ''}: ${percent(mean)}.${low ? ` **${plain(low.id)}**: ${whyLow(low, name)}` : ''}`;
  });
}

function comparedLines({ result, comparison }: Required<ReportedEval>): string[] {
  const caseOf = new Map(result.cases.map((one) => [one.id, one]));
  const real = new Set(comparison.moves.filter((move) => move.real && move.after < move.before).map(({ scorer }) => scorer));
  const drops = comparison.changes.filter(({ after, before }) => after < before);
  const line = ({ caseId, scorer, kind, before, after }: (typeof drops)[number]) =>
    `- **${plain(caseId)}** / ${plain(scorer)}${kind === 'judge' ? ' (judge)' : ''}: ${percent(before)} → ${percent(after)}. ${whyLow(caseOf.get(caseId)!, scorer)}`;

  const worse = [
    ...comparison.newlyLow
      .filter(({ certain }) => certain)
      .map(({ caseId, scorer }) => `- **${plain(caseId)}** / ${plain(scorer)}: did not apply before, and now 0%. ${whyLow(caseOf.get(caseId)!, scorer)}`),
    ...drops.filter(({ scorer }) => real.has(scorer)).map(line),
  ];
  const maybe = drops.filter(({ scorer }) => !real.has(scorer)).map(line);
  const better = comparison.moves.filter((move) => move.real && move.after > move.before);
  const rises = comparison.changes.filter(({ after, before }) => after > before).toReversed();
  const rise = ({ caseId, scorer, before, after }: (typeof rises)[number]) => `${plain(caseId)} / ${plain(scorer)}: ${percent(before)} → ${percent(after)}`;
  const certainly = new Set(better.map(({ scorer }) => scorer));
  const maybeBetter = rises.filter(
    ({ scorer, caseId, before, after }) => !certainly.has(scorer) && after - before >= 0.5 && caseOf.get(caseId)!.runs.length >= 3
  );
  const lines: string[] = [];

  const { gone, newlyFailing } = comparison;
  const sometimes = newlyFailing.filter((caseId) => !gone.includes(caseId));
  const failedRun = (caseId: string) => {
    const runs = caseOf.get(caseId)!.runs;
    const errors = runs.flatMap(({ error }) => error ?? []);
    return `- **${plain(caseId)}**: ${errors.length} of ${runs.length} runs failed. ${quoted(errors[0] ?? '')}`;
  };
  if (gone.length > 0) lines.push('**No longer run**', '', ...capped(gone.map(failedRun)), '');
  if (sometimes.length > 0) lines.push('**Failed to run at least once**', '', ...capped(sometimes.map(failedRun)), '');
  if (worse.length > 0) lines.push('**Got worse**', '', ...capped(worse), '');
  if (comparison.suspects.length > 0) lines.push('**Look at these.** They could be chance, and could be real', '', ...capped(comparison.suspects.map((one) => `- ${plain(one)}`)), '');
  if (better.length > 0) {
    const inCases = (scorer: string) => rises.filter((one) => one.scorer === scorer).map((one) => `  - ${rise(one)}`);
    lines.push(
      '**Got better**',
      '',
      ...better.flatMap(({ scorer, before, after }) => [`- ${plain(scorer)}: ${percent(before)} → ${percent(after)}`, ...capped(inCases(scorer))]),
      ''
    );
  }
  if (maybeBetter.length > 0) lines.push('**Looks better.** It could be chance', '', ...capped(maybeBetter.map((one) => `- ${rise(one)}`)), '');
  if (comparison.recovered.length > 0) lines.push(`**Run again without failing:** ${comparison.recovered.map(plain).join(', ')}`, '');
  const { edited, added } = comparison;
  if (comparison.comparedEdited) lines.push('**Every case changed** (its input or what it expects). They are compared all the same.', '');
  else if (edited.length > 0) {
    lines.push('**The case itself changed** (its input or what it expects), so it is not compared. It scores now:', '', ...capped(edited.flatMap((id) => nowLines(caseOf.get(id)!))), '');
  }
  if (added.length > 0) lines.push('**New cases**', '', ...capped(added.flatMap((id) => nowLines(caseOf.get(id)!))), '');
  const newScorers = newScorerLines({ result, comparison });
  if (newScorers.length > 0) lines.push('**New checks and judges**', '', ...capped(newScorers), '');
  const nowScored = new Set(comparison.after.scorers.map(({ name }) => name));
  const lost = comparison.before.scorers.filter(({ name }) => !nowScored.has(name));
  if (lost.length > 0) lines.push(`**Scored before, and not now:** ${lost.map(({ name }) => plain(name)).join(', ')}`, '');
  if (comparison.removed.length > 0) lines.push(`**Cases that were there before, and are not now:** ${comparison.removed.map(plain).join(', ')}`, '');
  if (lines.length === 0) lines.push('Nothing moved by more than chance explains.', '');
  if (maybe.length > 0) {
    lines.push(`<details><summary>${maybe.length} smaller drops that could be chance</summary>`, '', ...capped(maybe), '', '</details>', '');
  }

  const rows = comparison.moves.map(
    ({ scorer, kind, before, after, real: certain }) =>
      `| ${plain(scorer)}${kind === 'judge' ? ' (judge)' : ''} | ${percent(before)} | ${percent(after)} | ${before === after ? '' : certain ? (after < before ? 'worse' : 'better') : 'could be chance'} |`
  );
  const [was, is] = [comparison.before.mean.cost, comparison.after.mean.cost];
  if (was !== undefined && is !== undefined) rows.push(`| cost a run | ${dollars(was)} | ${dollars(is)} | |`);
  lines.push('<details><summary>All scores</summary>', '', '| | Before | Now | |', '|---|---:|---:|---|', ...rows, '', '</details>', '');
  return lines;
}

function firstRunLines({ result }: ReportedEval): string[] {
  const { scorers, errors } = summarise(result.cases);
  const low = result.cases.flatMap((one) => {
    const names = new Set(one.runs.flatMap((run) => run.scores.filter(({ score }) => score < 1).map(({ name }) => name)));
    return [...names].map((name) => `- **${plain(one.id)}** / ${plain(name)}: ${whyLow(one, name)}`);
  });
  return [
    ...(errors.length > 0 ? ['**Did not run**', '', ...capped(errors.map(({ caseId, error }) => `- **${plain(caseId)}**: ${quoted(error)}`)), ''] : []),
    ...(low.length > 0 ? ['**Fell short**', '', ...capped(low), ''] : ['Every score was full.', '']),
    '<details><summary>All scores</summary>', '', '| | Score |', '|---|---:|',
    ...scorers.map(({ name, kind, mean }) => `| ${plain(name)}${kind === 'judge' ? ' (judge)' : ''} | ${percent(mean)} |`),
    '', '</details>', '',
  ];
}

/** In place of a report when there was nothing to report, so that an old one does not stay up. */
export function failedReport(reason: string): string {
  return [REPORT_MARK, '### Evals: did not run', '', quoted(reason), ''].join('\n');
}

export function markdownReport({ evals, removed = [], failures, baseline, link }: Report): string {
  const verdict = failures === undefined ? '' : failures.length > 0 ? ': failed' : ': passed';
  const lines = [REPORT_MARK, `### Evals${verdict}`, ''];
  if (failures && failures.length > 0) lines.push(...capped(failures.map((failure) => `- ${quoted(failure)}`)), '');
  if (baseline) lines.push(`Compared with ${plain(baseline)}.`, '');

  if (removed.length > 0) lines.push(`**Evals that were there before, and are not now:** ${removed.map(plain).join(', ')}`, '');

  for (const one of evals) {
    const runs = one.result.cases.reduce((sum, { runs }) => sum + runs.length, 0);
    lines.push(`#### ${plain(one.result.name)}`, '', `${one.result.cases.length} cases, ${runs} runs, ${plain(modelOf(one.result))}`, '');
    lines.push(...(one.comparison ? comparedLines({ result: one.result, comparison: one.comparison }) : firstRunLines(one)));
  }
  if (link) lines.push(`[See every run and tool call](${link})`, '');
  return lines.join('\n');
}
