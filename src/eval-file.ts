/** Evals in `*.eval.yaml`: a command that answers one message, and cases for it. For an agent in any language. */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { runOf, startHook } from './catch.js';
import { conversationFor } from './checks.js';
import { type ChecksDefinition, defineEval, type EvalDefinition, firstRepeated } from './define.js';
import type { Receiver } from './receiver.js';
import { type Rule, RULES_FILE, RulesReader } from './rules.js';
import { type AgentSpan, resultsOf } from './spans.js';
import { withTrace } from './trace.js';
import type { CaseRun, Conversation, EvalCase, Scorer } from './types.js';
import { UsageError } from './usage-error.js';

export const EVAL_FILE = /\.eval\.ya?ml$/;
const TIMEOUT_MS = 5 * 60_000;
const MAX_SAID = 2000;
const TITLE_LENGTH = 80;
const FIELDS = ['command', 'agent', 'cases', 'rules', 'runs'];
const CASE_FIELDS = ['name', 'input', 'expected', 'rules'];

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const textOf = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

/** An object with one text in it, such as `{"question": "…"}`, reads best as that text. */
function titleOf({ name, input }: Fields): string {
  if (name !== undefined && name !== null) return textOf(name);
  const texts = isFields(input) ? Object.values(input).filter((value) => typeof value === 'string') : [];
  return texts.length === 1 ? texts[0]! : textOf(input);
}

/** Starts the agent for one case, and gives back what it said on its way out when it failed. */
function start(command: string, input: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise((done, failed) => {
    const child = spawn(command, { shell: true, env, stdio: ['pipe', 'ignore', 'pipe'] });
    let said = '';
    let isLate = false;
    const timer = setTimeout(() => {
      isLate = true;
      child.kill('SIGKILL');
    }, TIMEOUT_MS);
    child.stderr.on('data', (data) => (said = `${said}${data}`.slice(-MAX_SAID)));
    child.on('error', failed);
    // One that does not read its input is fine.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (isLate) done(`It was still running after ${TIMEOUT_MS / 60_000} minutes`);
      else done(code === 0 ? undefined : `It ended with code ${code}${said.trim() ? `: ${said.trim()}` : ''}`);
    });
  });
}

/** Everything that one start of the command did is one conversation, whatever ids it gave. */
function conversationIn(spans: AgentSpan[]): CaseRun | undefined {
  const [first] = spans;
  if (!first) return undefined;
  const [result] = resultsOf(spans.map((span) => ({ ...span, service: first.service, attributes: { ...span.attributes, 'gen_ai.conversation.id': 'case' } })));
  return result?.cases[0]?.runs[0];
}

function rowsIn(file: string, refuse: (what: string) => UsageError): unknown[] {
  if (!existsSync(file)) throw refuse(`no file ${file}`);
  const text = readFileSync(file, 'utf8');
  try {
    const rows: unknown = file.endsWith('.jsonl') ? text.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line)) : JSON.parse(text);
    if (Array.isArray(rows)) return rows;
  } catch {
    // Said below.
  }
  throw refuse(`${file} is not a list in JSON, or JSON on each line of a .jsonl`);
}

/** The rules of `wrongturn.yaml` for the agent that this starts. They hold for every conversation, so for these too. */
function sharedFor(agent: unknown, specs: readonly ChecksDefinition[], refuse: (what: string) => UsageError): Rule[] {
  const known = [...new Set(specs.flatMap((spec) => spec.agent ?? []))];
  if (agent !== undefined && !known.includes(String(agent))) throw refuse(`there is no agent "${agent}" in ${RULES_FILE}${known.length > 0 ? `. There are: ${known.join(', ')}` : ''}`);
  if (agent === undefined && known.length > 1) throw refuse(`${RULES_FILE} has rules for ${known.join(' and ')}. Say which one this starts, such as \`agent: ${known[0]}\``);
  return specs.filter((spec) => agent === undefined || spec.agent === undefined || spec.agent === agent).flatMap(({ checks }) => checks) as Rule[];
}

export function evalIn(file: string, shown: string, receiver: Receiver, specs: readonly ChecksDefinition[] = []): EvalDefinition {
  const reader = new RulesReader(readFileSync(file, 'utf8'), shown);
  const [document, ...more] = reader.documents();
  if (!document || more.length > 0) throw reader.refuse('has one eval in it, with `command` and `cases`');
  reader.onlyFields(document, FIELDS);
  const { command, runs, agent } = document.toJS() as Fields;
  if (typeof command !== 'string' || command.trim() === '') throw reader.refuse('`command` starts your agent for one message, such as `command: python agent.py`');
  if (runs !== undefined && !(Number.isInteger(runs) && (runs as number) > 0)) throw reader.refuse('`runs` needs a whole number above 0');
  const written = document.has('rules') ? reader.rules(document, document.get('rules', true)) : [];
  // One that is written here too is meant to be another here.
  const common = [...sharedFor(agent, specs, (what) => reader.refuse(what)).filter(({ name }) => !written.some((one) => one.name === name)), ...written];

  const listed: unknown = (document.toJS() as Fields).cases;
  const rows = typeof listed === 'string' ? rowsIn(join(dirname(file), listed), (what) => reader.refuse(what)) : listed;
  if (!Array.isArray(rows) || rows.length === 0) throw reader.refuse('`cases` needs a list, or the name of a .jsonl or .json file');

  const names = new Set<string>();
  const ofCase = new Map<string, Rule[]>();
  const cases = rows.map((row, index): EvalCase<unknown, unknown> => {
    const refuse = (what: string) => reader.refuse(`case ${index + 1}: ${what}`);
    if (!isFields(row) || row.input === undefined || row.input === null) throw refuse('needs an `input`, which your agent is sent');
    const unknown = Object.keys(row).find((key) => !CASE_FIELDS.includes(key));
    // In a file of data there can be other columns.
    if (unknown !== undefined && typeof listed !== 'string') throw refuse(`has ${CASE_FIELDS.map((key) => `\`${key}\``).join(', ')}, and not "${unknown}"`);
    if (typeof row.expected === 'string' && row.expected.trim() === '') throw refuse('fill in `expected`: what should your agent have answered? Or take it out, when the rules say enough');
    const line = titleOf(row).replace(/\s+/g, ' ').trim();
    const title = line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1)}…` : line || `case ${index + 1}`;
    let id = title;
    for (let count = 2; names.has(id); count++) id = `${title} (${count})`;
    names.add(id);
    const own = row.rules === undefined || row.rules === null ? [] : reader.plainRules(row.rules, `case ${index + 1}`);
    const twice = firstRepeated([...written, ...own].map(({ name }) => name));
    if (twice !== undefined) throw refuse(`"${twice}" is there twice`);
    const all = [...common.filter(({ name }) => !own.some((one) => one.name === name)), ...own];
    if (all.length === 0) throw refuse('has no rules, and there are none for all cases');
    ofCase.set(id, all);
    return { id, input: row.input, expected: row.expected === undefined || row.expected === null ? undefined : textOf(row.expected) };
  });

  // An eval has one list of scorers. A rule of one case has nothing to say about the others.
  const scorers = [...new Map([...ofCase.values()].flat().map((rule) => [rule.name, rule])).values()].map(({ name, kind }) => ({
    kind,
    name,
    score: (args: { caseId: string }) => ofCase.get(args.caseId)?.find((rule) => rule.name === name)?.score(args as never) ?? null,
  })) as Scorer<unknown, Conversation, unknown>[];

  let started = 0;
  return defineEval<unknown, Conversation, unknown>({
    name: basename(file).replace(EVAL_FILE, ''),
    cases,
    scorers,
    ...(runs === undefined ? {} : { runs: runs as number }),
    async task(input, { modelId }) {
      const key = String(started++);
      const env = { ...process.env, ...(modelId === undefined ? {} : { WRONGTURN_MODEL: modelId }) };
      const hook = startHook();
      let failed: string | undefined;
      let run: CaseRun | undefined;
      try {
        failed = await start(command, textOf(input), hook.envFor(receiver.envFor(key, env)));
        const { loops } = hook.read();
        const spans = receiver.take(key);
        const error = loops.find((loop) => loop.error !== undefined)?.error;
        run = loops.length > 0 ? { run: 0, durationMs: 0, scores: [], ...runOf(loops), ...(error === undefined ? {} : { error }) } : conversationIn(spans);
      } finally {
        hook.close();
      }
      const why = failed ?? run?.error;
      if (why !== undefined) throw run ? withTrace(new Error(why), conversationFor(run)) : new Error(why);
      if (!run) throw new Error('No conversation was seen. In Python, import tracing.py where your agent starts: https://wrongturn.westringia.com/send/');
      return conversationFor(run);
    },
  });
}
