import { existsSync, globSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { basename, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { addCase, caseFrom, datasetFile } from './add-case.js';
import { runCaught } from './catch.js';
import { checkLines, checkMarkdown, checkResults, isBroken, isFor, judgesIn, reportOf, type Shown, spansInFile } from './checks.js';
import { CLOUD, conversationAt, sendReports } from './cloud.js';
import { runLines, summaryLines } from './console.js';
import { type ChecksDefinition, repeatedRule } from './define.js';
import { EVAL_FILE, evalIn } from './eval-file.js';
import { judgeFrom, NO_JUDGE } from './judge.js';
import { messageOf } from './message-of.js';
import { nearest } from './near.js';
import { print, printError } from './originals.js';
import { startReceiver } from './receiver.js';
import { RULES_FILE, rulesIn } from './rules.js';
import { runEval } from './runner.js';
import { type Found, readDay, type TracesFrom } from './sources.js';
import { resultsOf } from './spans.js';
import { gateFailures, percent } from './summary.js';
import type { EvalResult, Judge } from './types.js';
import { UsageError } from './usage-error.js';

// Node gives each address of a host 250 ms to connect, which is too little on a slow network.
setDefaultAutoSelectFamilyAttemptTimeout(5_000);

const EVALS = 'evals';

const USAGE = `wrongturn holds what your agent did against the rules in ${RULES_FILE}.

  wrongturn check                     yesterday's real conversations, from where \`traces\` in the file says they are
    --day <day>                       yesterday (default), today, or a date such as 2026-03-20. Days are in UTC
    --from <file>                     OpenTelemetry traces as JSON, in place of a day
    --details                         also in CI: show what was said, and why a rule broke
    --markdown <file>                 write a report for an issue
    --report                          put the result on your dashboard, in place of what is there for the day
    --allow-empty                     exit 0 when there was no conversation
  wrongturn catch -- <command>        what your agent does while a command runs, such as: -- pytest
  wrongturn run [name]                the golden dataset, in ${EVALS}/**/*.eval.yaml. Starts your agent for each case
    --case <text>                     only cases whose name contains it
    --runs <n>                        repeat each case
    --model <id>                      given to your agent as WRONGTURN_MODEL
    --at-least <share>                the share in which each exact rule has to hold, such as 90%. Default 100%

  wrongturn add-case <link>           make a case of a conversation on your dashboard. You fill in the right answer
    --turn <n>                        which message of the user, when there were several
    --to <file>                       a .jsonl file. Default: the one your eval reads, or evals/golden.jsonl

  --no-judge                          with any of them: leave out the rules that ask a judge

Each exits 1 when a rule broke, and 2 when something is written wrong.

Keys are in the environment, or in .env:
  wrongturn   WRONGTURN_API_KEY, from the settings of your project on ${CLOUD}
  Langfuse    LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY, LANGFUSE_BASE_URL
  a judge     WRONGTURN_JUDGE_MODEL, WRONGTURN_JUDGE_API_KEY, WRONGTURN_JUDGE_URL: any model behind the chat API of OpenAI`;

const EXAMPLE = `Make one, such as:

rules:
  - finished
  - before: [read_policy, issue_refund]
  - max_calls: { issue_refund: 1 }`;

function rules(isNeeded = true): ChecksDefinition[] {
  const file = [RULES_FILE, RULES_FILE.replace('.yaml', '.yml')].find((one) => existsSync(one));
  if (file === undefined) {
    if (isNeeded) throw new UsageError(`No ${RULES_FILE} here. ${EXAMPLE}`);
    return [];
  }
  const specs = rulesIn(readFileSync(file, 'utf8'), file);
  const repeated = repeatedRule(specs);
  if (repeated !== undefined) throw new UsageError(`Two rules are called "${repeated}" for the same agent`);
  return specs;
}

/** Fails before anything runs, because a rule that nobody asks about would look as if it held. */
function judgeFor(names: string[], isOff = false): Judge | undefined {
  if (isOff || names.length === 0) return undefined;
  const judge = judgeFrom(process.env);
  if (!judge) throw new UsageError(`"${names[0]}" asks a judge, and there is none. ${NO_JUDGE}`);
  return judge;
}

/** In UTC, like the days of every source. */
function dayNamed(name: string): string {
  const ago = { today: 0, yesterday: 1 }[name];
  if (ago !== undefined) return new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  const time = /^\d{4}-\d\d-\d\d$/.test(name) ? Date.parse(name) : NaN;
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== name) throw new UsageError(`--day is yesterday, today or a date such as 2026-03-20, got "${name}"`);
  return name;
}

/** Agents that a rule is for and that did nothing. A name that is spelled wrong would otherwise pass every day. */
const missingIn = (specs: ChecksDefinition[], results: EvalResult[]) => [...new Set(specs.map(({ agent }) => agent))].filter((agent) => !results.some((result) => isFor(agent, result)));
const noneOf = (agent: string | undefined, results: EvalResult[], when = '') => `No conversation of ${agent ?? 'any agent'}${when}${results.length > 0 ? `. There are some of ${results.map(({ name }) => name).join(', ')}` : ''}`;

const CLOUD_TRACES: TracesFrom = { from: 'wrongturn' };

/** The rules that read the same place, so that it is read once. */
function bySource(specs: ChecksDefinition[]): { traces: TracesFrom; specs: ChecksDefinition[] }[] {
  const groups = Map.groupBy(specs, ({ traces = CLOUD_TRACES }) => JSON.stringify([traces.from, traces.environment]));
  return [...groups.values()].map((group) => ({ traces: group[0]!.traces ?? CLOUD_TRACES, specs: group }));
}

async function check(args: string[]): Promise<number> {
  const { values: flags } = parseArgs({
    args,
    options: {
      day: { type: 'string' },
      from: { type: 'string' },
      details: { type: 'boolean' },
      markdown: { type: 'string' },
      report: { type: 'boolean' },
      'allow-empty': { type: 'boolean' },
      'no-judge': { type: 'boolean' },
    },
  });
  if (flags.day !== undefined && flags.from !== undefined) throw new UsageError('--day and --from are two ways to say which conversations. Use one of them');
  if (flags.report && flags.from !== undefined) throw new UsageError('--report is for a day on your dashboard, and not for a file');
  const day = dayNamed(flags.day ?? 'yesterday');
  const all = rules();
  const judge = judgeFor(judgesIn(all), flags['no-judge']);
  const when = flags.from === undefined ? day : basename(flags.from);

  const read: { specs: ChecksDefinition[]; found: Found; isCloud?: boolean }[] = [];
  if (flags.from !== undefined) read.push({ specs: all, found: { results: resultsOf(spansInFile(flags.from)), linkOf: () => undefined } });
  else for (const { traces, specs } of bySource(all)) read.push({ specs, found: await readDay(traces, day), isCloud: traces.from === 'wrongturn' });
  if (flags.report && !read.some(({ isCloud }) => isCloud)) throw new UsageError('--report is for traces that are on our cloud');

  let isGood = true;
  let markdown = '';
  for (const { specs, found: { results, linkOf }, isCloud } of read) {
    // Everyone who can see a public repository can read its logs and issues.
    const shown: Shown = { details: flags.details ?? !process.env.CI, linkOf };
    const reports = (await checkResults(results, specs, judge)).map((result) => reportOf(result, specs));
    for (const report of reports) print(`${checkLines(report, shown).join('\n')}\n`);
    if (flags.report && isCloud && reports.length > 0) print(`On your dashboard: ${await sendReports(day, reports)}\n`);
    const missing = missingIn(specs, results);
    for (const agent of missing) printError(`${noneOf(agent, results, ` in ${when}`)}. If that is fine, use --allow-empty`);
    if (reports.some(isBroken) || (missing.length > 0 && !flags['allow-empty'])) isGood = false;
    markdown += checkMarkdown(reports, when, { ...shown, details: flags.details ?? false }) + missing.map((agent) => `No conversation of ${agent ?? 'any agent'} in ${when}.\n`).join('\n');
    if (isCloud && reports.some(isBroken)) markdown += 'To keep one as a golden case: `npx wrongturn add-case` and its link.\n';
  }
  if (flags.markdown) writeFileSync(flags.markdown, markdown);
  return isGood ? 0 : 1;
}

/** `shell` is the environment without what `.env` adds, so that the command runs as it does without us. */
async function catchRuns(args: string[], shell: NodeJS.ProcessEnv): Promise<number> {
  const dashes = args.indexOf('--');
  const command = dashes < 0 ? [] : args.slice(dashes + 1);
  if (command.length === 0) throw new UsageError('catch needs a command: wrongturn catch -- npm test');
  const { values: flags } = parseArgs({ args: args.slice(0, dashes), options: { 'no-judge': { type: 'boolean' } } });
  // First, so that a mistake in them is found before the model calls are paid for.
  const checks = rules();
  const judge = judgeFor(judgesIn(checks), flags['no-judge']);

  const { results, status } = await runCaught(command, shell, { checks, judge });
  if (results.every(({ cases }) => cases.length === 0)) {
    for (const { warnings } of results) for (const warning of warnings) printError(warning);
    printError(
      '\nNo agent was seen. It sees version 7 of the Vercel AI SDK in Node, and every agent that sends OpenTelemetry traces over HTTP to where OTEL_EXPORTER_OTLP_ENDPOINT says. ' +
        'For Python there is a tracing.py: https://wrongturn.westringia.com/send/'
    );
    // Rules that saw nothing hold nothing.
    return status || 1;
  }

  const names = new Set(checks.flatMap((spec) => spec.checks.map(({ name }) => name)));
  print('\nCaught:');
  // What the rules say comes below, all together.
  for (const { cases } of results) for (const one of cases) for (const run of one.runs) print(runLines(one, { ...run, unjudged: undefined, scores: run.scores.filter(({ name }) => !names.has(name)) }).join('\n'));
  let broken = false;
  for (const result of results.filter((one) => checks.some(({ agent }) => isFor(agent, one)))) {
    const report = reportOf(result, checks);
    // An agent can be meant to throw, and only the test around it knows.
    const held = report.rules.filter(({ name }) => names.has(name));
    broken ||= isBroken({ ...report, rules: held });
    print(`\n${checkLines({ ...report, rules: held }, { details: true, linkOf: () => undefined }).join('\n')}\n`);
  }
  const missing = missingIn(checks, results);
  for (const agent of missing) printError(noneOf(agent, results));
  return status || (broken || missing.length > 0 ? 1 : 0);
}

function wholeNumber(flag: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new UsageError(`${flag} needs a whole number above 0, got "${value}"`);
  return number;
}

function share(flag: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const number = value.trim().endsWith('%') ? Number(value.trim().slice(0, -1)) / 100 : Number(value);
  if (!(number > 0 && number <= 1)) throw new UsageError(`${flag} needs a share, such as 90%, got "${value}"`);
  return number;
}

function evalFiles(name: string | undefined): string[] {
  if (name !== undefined && existsSync(name) && statSync(name).isFile()) return [resolve(name)];
  const files = existsSync(EVALS) ? readdirSync(EVALS, { recursive: true, encoding: 'utf8' }).filter((file) => EVAL_FILE.test(file) && !file.includes('node_modules')).sort() : [];
  const wanted = files.filter((file) => name === undefined || file.replace(EVAL_FILE, '') === name || file.startsWith(`${name}/`));
  if (wanted.length === 0) throw new UsageError(name === undefined ? `No *.eval.yaml under ${EVALS}` : `No eval "${name}" under ${EVALS}${files.length > 0 ? `. There are: ${files.map((file) => file.replace(EVAL_FILE, '')).join(', ')}` : ''}`);
  return wanted.map((file) => resolve(EVALS, file));
}

async function run(args: string[]): Promise<number> {
  const { values: flags, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { case: { type: 'string' }, runs: { type: 'string' }, model: { type: 'string' }, 'at-least': { type: 'string' }, 'no-judge': { type: 'boolean' } },
  });
  if (positionals.length > 1) throw new UsageError(`run takes one name, got: ${positionals.join(' ')}`);
  const [runs, atLeast] = [wholeNumber('--runs', flags.runs), share('--at-least', flags['at-least']) ?? 1];
  const files = evalFiles(positionals[0]);
  const shared = rules(false);

  const receiver = await startReceiver();
  try {
    // All of them, before the first call of a model is paid for.
    const evals = files.map((file) => evalIn(file, relative(process.cwd(), file), receiver, shared)).flatMap((one) => {
      const cases = one.cases.filter(({ id }) => flags.case === undefined || id.toLowerCase().includes(flags.case.toLowerCase()));
      return cases.length === 0 ? [] : [{ ...one, cases }];
    });
    if (evals.length === 0) throw new UsageError(`No case has "${flags.case}" in its name`);
    const judge = judgeFor(evals.flatMap(({ scorers }) => scorers.filter(({ kind }) => kind === 'judge').map(({ name }) => name)), flags['no-judge']);

    const results: EvalResult[] = [];
    for (const one of evals) {
      const result = await runEval(one, { runs, modelId: flags.model, judge, onRun: (found, ran) => print(runLines(found, ran).join('\n')) });
      results.push(result);
      print(summaryLines(result).join('\n'));
    }
    // A judge can be wrong, so what it says stops nothing.
    const hasOnlyJudges = new Set(evals.filter(({ scorers }) => scorers.every(({ kind }) => kind === 'judge')).map(({ name }) => name));
    const failures = results.flatMap((result) => gateFailures([result], atLeast).filter((line) => !(hasOnlyJudges.has(result.name) && line.endsWith('no check scored anything'))));
    if (failures.length === 0) return 0;
    printError(`Did not hold${atLeast < 1 ? `, at ${percent(atLeast)}` : ''}:\n${failures.map((line) => `  ✗ ${line}`).join('\n')}`);
    return 1;
  } finally {
    receiver.close();
  }
}

async function add(args: string[]): Promise<number> {
  const { values: flags, positionals } = parseArgs({ args, allowPositionals: true, options: { turn: { type: 'string' }, to: { type: 'string' } } });
  const [link] = positionals;
  if (link === undefined || positionals.length > 1) throw new UsageError('add-case needs the link to one conversation: wrongturn add-case https://…');
  const file = flags.to ?? datasetFile();
  const turn = wholeNumber('--turn', flags.turn);
  const { one, page } = await conversationAt(link);
  addCase(file, caseFrom(one, page, turn));
  print(`Added to ${file}. Two things to do there, in the last line:
  1. Write what your agent should have answered in "expected".
  2. These are a customer's own words. Take out names and numbers before you commit them.`);
  if (globSync(`${EVALS}/**/*.eval.{yaml,yml}`).length === 0) {
    print(`
Nothing reads it yet. Make ${EVALS}/golden.eval.yaml, with the command that starts your agent:

command: python ask.py     # gets the message on its standard input
cases: ${relative(EVALS, file)}
rules:
  - judge: The reply says the same as the expected answer.`);
  }
  return 0;
}

const COMMANDS = ['check', 'catch', 'run', 'add-case'];

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  // After `--`, it is for the command.
  const ours = args.slice(0, args.includes('--') ? args.indexOf('--') : undefined);
  if (command === undefined || command === 'help' || command === '--help' || ours.includes('--help')) {
    print(USAGE);
    return 0;
  }
  if (command === '--version' || command === '-v') {
    print(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
    return 0;
  }
  const shell = { ...process.env };
  if (existsSync('.env')) process.loadEnvFile('.env');
  if (command === 'check') return check(args);
  if (command === 'catch') return catchRuns(args, shell);
  if (command === 'run') return run(args);
  if (command === 'add-case') return add(args);
  const meant = nearest(command, COMMANDS);
  throw new UsageError(`There is no command "${command}". ${meant ? `Did you mean ${meant}?` : `There are: ${COMMANDS.join(', ')}`}`);
}

try {
  process.exitCode = await main();
} catch (error) {
  const isUsage = error instanceof UsageError || (error instanceof TypeError && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS'));
  printError(isUsage ? `${messageOf(error)}\nSee wrongturn --help` : error);
  process.exitCode = isUsage ? 2 : 1;
}

// A tool abandoned at a timeout may still hold a socket or a timer open. Exits once the output is out.
process.stdout.write('', () => process.stderr.write('', () => process.exit()));
