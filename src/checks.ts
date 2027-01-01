/** `wrongturn check`: rules, over conversations that already happened. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

import type { ChecksDefinition } from './define.js';
import { nearest } from './near.js';
import { applyScorer, pool } from './runner.js';
import { percent } from './summary.js';
import { type AgentSpan, canRead, NO_SERVICE, spansOf } from './spans.js';
import type { CaseResult, CaseRun, Conversation, EvalResult, Judge, ToolCall, Turn } from './types.js';
import { UsageError } from './usage-error.js';

/** In the report. The rest is a number. */
const MOST_SHOWN = 10;
const NO_ERRORS = 'Ran without an error';
/** Conversations that judges read at once. */
const AT_ONCE = 8;
const READABLE = 'Traces that can be read';

/** Without a service name nobody can tell which agent it was, so every rule is for it. */
export const isFor = (agent: string | undefined, result: Pick<EvalResult, 'name'>): boolean => agent === undefined || agent === result.name || result.name === NO_SERVICE;

/** The first ending that was not a reply, so that a turn that went wrong is not hidden by a later one. */
function endingOf(turns: Turn[]): string | null {
  const said = turns.some(({ text }) => text.trim() !== '');
  const endings = turns.map(({ text, finishReason }) => {
    if (said && text.trim() === '' && (finishReason ?? 'stop') === 'stop') return 'no reply';
    // Not every library says how it ended. A reply is there, so it did not stop on a tool.
    return finishReason ?? (text.trim() ? 'stop' : null);
  });
  return endings.find((ending) => ending !== 'stop') ?? endings.at(-1) ?? null;
}

export function conversationFor({ output, trace }: CaseRun): Conversation {
  const steps = trace?.steps ?? 0;
  const { text = '', finishReason = null, turns = [{ step: steps, text, finishReason }] } = (output ?? {}) as Partial<Conversation>;
  return {
    toolCalls: (trace?.calls ?? []).filter(({ kind }) => kind !== 'node') as ToolCall[],
    sent: trace?.sent,
    text: turns.map((turn) => turn.text).filter(Boolean).join('\n\n'),
    steps,
    finishReason: endingOf(turns),
    timedOut: false,
    usage: trace?.usage,
    modelId: trace?.modelId,
    turns,
  };
}

/** Rules that saw nothing hold nothing. */
function isUnread(run: CaseRun): boolean {
  if (run.error !== undefined) return false;
  const { steps, toolCalls, text } = conversationFor(run);
  return !canRead({ steps, calls: toolCalls.length, text });
}

const toolsIn = (check: ChecksDefinition['checks'][number]): string[] => check.tools ?? [];

/** Tools that a rule names and nothing called, while something with nearly that name was. Such a rule would hold for ever. */
function misspelled({ cases }: Pick<EvalResult, 'cases'>, specs: readonly ChecksDefinition[]): Map<string, { text: string; isSure: boolean }> {
  const called = new Set(cases.flatMap(({ runs }) => runs.flatMap(({ trace }) => trace?.tools ?? [])));
  const named = new Set(specs.flatMap(({ checks }) => checks.flatMap(toolsIn)));
  return new Map([...named].flatMap((name) => {
    const meant = called.has(name) ? undefined : nearest(name, called);
    // Whoever names both in the rules may well have both.
    return meant === undefined ? [] : [[name, { text: `Nothing called ${name}, but ${meant} was called. Is it spelled right?`, isSure: !named.has(meant) }]];
  }));
}

/** Always the same conversations, so that a second look at a day does not pay for others. */
const isInSample = (id: string, share: number) => createHash('sha256').update(id).digest().readUInt32BE() / 2 ** 32 < share;

/** What the rules say about one conversation. Nothing when it failed, as in an eval: that is reported as it is. */
export async function judged(specs: readonly ChecksDefinition[], { id, input, traceId }: Pick<CaseResult, 'id' | 'input' | 'traceId'>, run: CaseRun, judge?: Judge): Promise<CaseRun> {
  if (run.error !== undefined || isUnread(run)) return run;
  const output = conversationFor(run);
  const all = specs.flatMap(({ checks }) => checks)
    .filter((scorer) => scorer.kind === 'check' || scorer.sample === undefined || isInSample(traceId ?? id, scorer.sample));
  const found = (await Promise.all(all.map((scorer) => applyScorer(scorer as Parameters<typeof applyScorer>[0], { id, input, expected: undefined }, output, judge)))).filter((one) => one !== null);
  const unjudged = found.filter((one) => !('score' in one));
  return { ...run, scores: [...run.scores, ...found.filter((one) => 'score' in one)], ...(unjudged.length > 0 ? { unjudged } : {}) };
}

export const judgesIn = (specs: readonly ChecksDefinition[]): string[] => specs.flatMap(({ checks }) => checks.filter(({ kind }) => kind === 'judge').map(({ name }) => name));

/** The conversations of the agents that a file is for, each with its scores. */
export async function checkResults(results: EvalResult[], specs: readonly ChecksDefinition[], judge?: Judge): Promise<EvalResult[]> {
  const checked: EvalResult[] = [];
  for (const result of results) {
    const mine = specs.filter(({ agent }) => isFor(agent, result));
    if (mine.length === 0) continue;
    const wrong = misspelled(result, mine);
    // It would look as if it held. The warning says why it is not there.
    const unsure = new Set(mine.flatMap(({ checks }) => checks.filter((check) => toolsIn(check).some((tool) => wrong.get(tool)?.isSure)).map(({ name }) => name)));
    const cases = await pool(result.cases, AT_ONCE, async (one): Promise<CaseResult> => {
      const runs: CaseRun[] = [];
      for (const run of one.runs) {
        const found = await judged(mine, one, { ...run, scores: [] }, judge);
        runs.push({ ...found, scores: found.scores.filter(({ name, score }) => score < 1 || !unsure.has(name)) });
      }
      return { ...one, runs };
    });
    checked.push({ ...result, cases, ...(judge ? { judgeModel: judge.modelId } : {}), skippedJudges: judge ? [] : judgesIn(mine), warnings: [...result.warnings, ...[...wrong.values()].map(({ text }) => text)] });
  }
  return checked;
}

/** OTLP as JSON: one request, or one on each line as a collector writes them. */
export function spansInFile(file: string): AgentSpan[] {
  if (!existsSync(file)) throw new UsageError(`No file ${file}`);
  const text = readFileSync(file, 'utf8');
  let whole: unknown;
  try {
    whole = JSON.parse(text);
  } catch {
    // More than one line of it.
  }
  const spans: AgentSpan[] = [];
  const requests = whole === undefined ? text.split('\n').filter((line) => line.trim() !== '') : [whole];
  for (const [index, request] of requests.entries()) {
    try {
      for (const span of spansOf(typeof request === 'string' ? JSON.parse(request) : request)) spans.push(span);
    } catch {
      throw new UsageError(`${file} is not OTLP as JSON${requests.length > 1 ? `, in line ${index + 1}` : ''}`);
    }
  }
  return spans;
}

interface Broken {
  title: string;
  traceId?: string;
  reason: string;
}

interface Rule {
  name: string;
  /** How many conversations it had something to say about. */
  applied: number;
  broken: Broken[];
  /** Why it cannot hold as it is written. */
  misspelled: string[];
  /** The share that has to hold. One unless a judge has another. */
  atLeast?: number;
  isJudge?: boolean;
  /** It reads only a share of the conversations. */
  isSampled?: boolean;
  /** Conversations that a judge gave no answer about, and why not, once. */
  unjudged?: { count: number; reason: string };
  /** There was no judge to ask. */
  isSkipped?: boolean;
}

export interface AgentReport {
  agent: string;
  conversations: number;
  rules: Rule[];
  warnings: string[];
}

export function reportOf(result: EvalResult, specs: readonly ChecksDefinition[]): AgentReport {
  const { name: agent, cases, warnings } = result;
  const mine = specs.filter((spec) => isFor(spec.agent, result));
  const wrong = misspelled(result, mine);
  const inRules = [...wrong.values()].filter(({ isSure }) => isSure).map(({ text }) => text);
  const all = cases.flatMap((one) => one.runs.map((run) => ({ title: one.id, traceId: one.traceId, run })));
  const failed = all.filter(({ run }) => run.error !== undefined);
  const unread = all.filter(({ run }) => isUnread(run));
  return {
    agent,
    conversations: all.length,
    warnings: [...new Set([...warnings, ...[...wrong.values()].map(({ text }) => text)])].filter((text) => !inRules.includes(text)),
    rules: [
      { name: NO_ERRORS, misspelled: [], applied: all.length, broken: failed.map(({ title, traceId, run }) => ({ title, traceId, reason: run.error! })) },
      // Some without anything in them are normal. All of them is a tracer that is set up wrong.
      ...(all.length > 0 && unread.length === all.length ? [{ name: READABLE, misspelled: [], applied: all.length, broken: unread.map(({ title, traceId }) => ({ title, traceId, reason: 'No call of a model or a tool in it.' })) }] : []),
      ...mine.flatMap(({ checks }) => checks).map((check): Rule => {
        const { name } = check;
        const silent = all.flatMap(({ run }) => run.unjudged?.filter((one) => one.name === name) ?? []);
        const scored = all.flatMap(({ title, traceId, run }) => run.scores.filter((score) => score.name === name).map((score) => ({ title, traceId, ...score })));
        const unknown = toolsIn(check).flatMap((tool) => wrong.get(tool) ?? []).filter(({ isSure }) => isSure).map(({ text }) => text);
        return {
          name, misspelled: unknown, applied: scored.length,
          ...(check.kind === 'judge' ? { isJudge: true } : {}),
          ...(check.kind === 'judge' && check.sample !== undefined && check.sample < 1 ? { isSampled: true } : {}),
          ...(check.kind === 'judge' && check.atLeast !== undefined ? { atLeast: check.atLeast } : {}),
          ...(silent[0] ? { unjudged: { count: silent.length, reason: silent[0].reason } } : {}),
          ...(result.skippedJudges.includes(name) ? { isSkipped: true } : {}),
          broken: scored.filter(({ score }) => score < 1).map(({ title, traceId, reason }) => ({ title, traceId, reason })),
        };
      }),
    ],
  };
}

const isEnough = ({ applied, broken, atLeast = 1 }: Rule) => applied === 0 || (applied - broken.length) / applied >= atLeast;
/** A judge that answered nothing at all is no reason to be calm. */
export const hasHeld = (rule: Rule): boolean => isEnough(rule) && rule.misspelled.length === 0 && !(rule.applied === 0 && rule.unjudged);
export const isBroken = ({ rules }: AgentReport): boolean => !rules.every(hasHeld);

export interface Shown {
  /** What customers wrote, and the reasons, which can quote them. */
  details: boolean;
  linkOf: (traceId: string) => string | undefined;
}

const inOneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
const more = (count: number) => (count > MOST_SHOWN ? [`and ${count - MOST_SHOWN} more`] : []);
const where = ({ traceId }: Broken, { linkOf }: Shown) => (traceId === undefined ? undefined : (linkOf(traceId) ?? `trace ${traceId}`));

export function checkLines({ agent, conversations, rules, warnings }: AgentReport, shown: Shown): string[] {
  return [
    `${agent}: ${plural(conversations, 'conversation')}`,
    ...rules.flatMap((rule) => {
      const { name, applied, broken, misspelled: unknown, atLeast, unjudged, isSkipped, isSampled } = rule;
      // A tick alone would look like all of them.
      const some = isSampled ? ` (judged ${applied} of ${conversations})` : '';
      const questions = [...unknown, ...(unjudged ? [`${unjudged.count} not judged: ${inOneLine(unjudged.reason)}`] : [])].map((text) => `      ${text}`);
      const goal = atLeast === undefined ? '' : `. ${percent((applied - broken.length) / applied)} held, and it needs ${percent(atLeast)}`;
      if (isSkipped) return [`  · ${name}: not judged`];
      if (applied === 0 && unjudged) return [`  ✗ ${name}: could not be judged`, ...questions];
      if (broken.length === 0 && unknown.length > 0) return [`  ✗ ${name}: cannot be checked`, ...questions];
      if (applied === 0) return [`  · ${name}: did not come up${isSampled ? ' in the sample' : ''}`];
      if (broken.length === 0) return [`  ✓ ${name}: held in ${applied}${some}`, ...questions];
      return [
        `  ${isEnough(rule) ? '✓' : '✗'} ${name}: broken in ${broken.length} of ${applied}${some}${goal}`,
        ...broken.slice(0, MOST_SHOWN).flatMap((one) => {
          const at = where(one, shown);
          return shown.details ? [`      ${inOneLine(one.title)}`, `        ${inOneLine(one.reason)}`, ...(at ? [`        ${at}`] : [])] : [`      ${at ?? 'no trace id'}`];
        }),
        ...more(broken.length).map((line) => `      ${line}`),
        ...questions,
      ];
    }),
    ...warnings.map((warning) => `  ! ${warning}`),
  ];
}

/** Nothing in it is a link, a mention or a picture unless we wrote it. */
const plain = (text: string) => inOneLine(text).replace(/[\\`*_{}[\]()#+.!|<>@~&:-]/g, (character) => `&#${character.charCodeAt(0)};`);

/** For an issue: what broke, and where to read it. */
export function checkMarkdown(reports: AgentReport[], when: string, shown: Shown): string {
  const lines = reports.flatMap(({ agent, conversations, rules, warnings }) => [
    `### ${plain(agent)}, ${when}`,
    '',
    `${plural(conversations, 'conversation')}. ${rules.every(hasHeld) ? 'Every rule held.' : 'Broken:'}`,
    '',
    ...rules.filter((rule) => !hasHeld(rule)).flatMap(({ name, applied, broken, misspelled: unknown, unjudged }) => [
      `- **${plain(name)}** ${broken.length > 0 ? `in ${broken.length} of ${applied}` : unjudged ? 'could not be judged' : 'cannot be checked'}`,
      ...broken.slice(0, MOST_SHOWN).map((one) => {
        const link = one.traceId === undefined ? undefined : shown.linkOf(one.traceId);
        const at = link ? `[Read it](${link})` : one.traceId === undefined ? 'A conversation without a trace id' : `Trace ${plain(one.traceId)}`;
        return `  - ${at}${shown.details ? `: ${plain(one.title)}. ${plain(one.reason)}` : ''}`;
      }),
      ...more(broken.length).map((line) => `  - ${line}`),
      ...unknown.map((text) => `  - ${plain(text)}`),
    ]),
    ...warnings.map((warning) => `\n${plain(warning)}`),
    '',
  ]);
  return `${lines.join('\n')}\n`;
}
