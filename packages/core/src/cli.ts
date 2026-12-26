import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { register as registerCommonJs } from 'tsx/cjs/api';
import { register as registerModules } from 'tsx/esm/api';

import { compareResults, regressions } from './compare.js';
import { comparisonLines, consoleReporter, reportLines } from './console.js';
import { type EvalDefinition, firstRepeated } from './define.js';
import { writeSkillPointers } from './init.js';
import { findFiles, loadConfig, loadDefinition } from './load.js';
import { failedReport, markdownReport, type ReportedEval } from './markdown.js';
import { messageOf } from './message-of.js';
import { print, printError } from './originals.js';
import {
  readReplay,
  type ReplayDefinition,
  reportLabels,
  runReplay,
  sheetIn,
  writeReplay,
} from './replay.js';
import { recordingOf } from './recording.js';
import { redactRecording, redactResults } from './redact.js';
import { runEval } from './runner.js';
import {
  allFailed,
  describeRun,
  isSavedRun,
  lastRun,
  openStore,
  readSaved,
  saveRun,
  type SavedRun,
  type Wanted,
  serialiseRun,
  timestamp,
  writeRun,
} from './saved-run.js';
import { type Destination, destination, fetchBaseline, sendRun } from './send.js';
import { gateFailures } from './summary.js';
import type { EvalResult } from './types.js';
import { UsageError } from './usage-error.js';
import { openBrowser, startView } from './view.js';

const USAGE = `Usage:
  wrongturn init                      let your coding agent find the skills that write evals
    --dir <directory>                 where it looks for skills, if not .claude/skills or .agents/skills
  wrongturn run [path]                run the evals under evals/, or under evals/<path>
    --case <text>                     only cases whose id or category contains it. Can be repeated
    --runs <n>                        repeat each case, one after another
    --model <id>                      in place of production's model
    --judge-model <id>                in place of the configured judge
    --no-judge                        checks only
    --local                           skip the configured reporters, and do not send the run
    --out <file>                      also save the run to this file
    --no-save                         do not save the run to .wrongturn/runs
    --compare <file>                  show what moved since a saved run. Also: last, server:<branch>, or server:<run id>.
                                      Repeat it to fall back on another
    --no-worse                        with --compare: exit 1 when a check fell by more than chance explains, or a case is gone
    --allow-removed                   with --no-worse: cases, checks and evals may be gone
    --markdown <file>                 write a report for a pull request
    --gate [share]                    exit 1 when a check's mean is below it (default 1)
  wrongturn send <file...>            send saved runs to WRONGTURN_URL
  wrongturn view                      look through the saved runs in a browser
    --port <n>  --no-open
  wrongturn record <messages.json>    take one turn of a real conversation, to run it again as a case
    --out <file>                      where to write it. Required
    --turn <n>                        the user's nth message. Default the last
    --outputs returned|read           whether results are what tools returned, or what the model read of them
  wrongturn replay <path>             run a replay, write results.json and to-label.csv
    --model <id>  --limit <n>  --out-dir <directory>
  wrongturn report <to-label.csv>     score the labelled rows

Reads wrongturn.config.ts and .env from the current directory.`;

function positiveInteger(flag: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new UsageError(`${flag} needs a whole number above 0, got "${value}"`);
  }
  return number;
}

function gateMinimum(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const minimum = Number(value);
  if (!(minimum > 0 && minimum <= 1)) {
    throw new UsageError(`--gate needs a share above 0 and up to 1, got "${value}"`);
  }
  return minimum;
}

const RUN_ID = /^\d{4}-\d\d-\d\dT[\d.-]+Z-[0-9a-f]{6}$/;

/** What `--compare` names: a file, `last`, `server:<branch>` or `server:<run id>`. */
async function baselineFor(
  wanted: string,
  evals: Wanted[],
  model: string,
  server: Destination | undefined
): Promise<SavedRun> {
  if (wanted === 'last') return lastRun(evals, model);
  if (!wanted.startsWith('server:')) return readSaved(wanted);
  if (!server) throw new UsageError(`--compare ${wanted} needs WRONGTURN_URL and WRONGTURN_API_KEY`);
  const name = wanted.slice('server:'.length);
  const run = await fetchBaseline(
    server,
    RUN_ID.test(name) ? { run: name } : { branch: name, evals: evals.map((one) => one.name), model }
  );
  if (!isSavedRun(run)) throw new UsageError('The server sent something that is not a run');
  return run;
}

/** The first of several that is there, so that a server that is down need not stop a pull request. */
async function firstBaseline(
  wanted: string[],
  ...rest: [evals: Wanted[], model: string, server: Destination | undefined]
): Promise<{ run: SavedRun; from: string }> {
  for (const [index, from] of wanted.entries()) {
    try {
      return { run: await baselineFor(from, ...rest), from };
    } catch (error) {
      if (!(error instanceof UsageError) || index === wanted.length - 1) throw error;
      printError(`${error.message}. Trying ${wanted[index + 1]}`);
    }
  }
  throw new UsageError('Nothing to compare with');
}

/** `2026-03-20T10-15-00.000Z-a1b2c3 (main 1a2b3c4)` */
function described({ id, git }: SavedRun, wanted: string): string {
  const source = git ? ` (${git.branch ?? 'no branch'} ${git.commit.slice(0, 7)}${git.dirty ? ', with uncommitted changes' : ''})` : '';
  return `${id ?? wanted}${source}`;
}

/** A path left over is usually a mistyped flag value, and ignoring it would run less than was asked. */
function onlyPath(positionals: string[]): string | undefined {
  const [path, ...extra] = positionals;
  if (extra.length > 0) throw new UsageError(`Expected one path, also got: ${extra.join(' ')}`);
  return path;
}

function casesMatching(spec: EvalDefinition, filters: string[]): EvalDefinition['cases'] {
  const wanted = filters.map((filter) => filter.toLowerCase());
  return spec.cases.filter(({ id, category = '' }) =>
    [id, category].some((text) => wanted.some((filter) => text.toLowerCase().includes(filter)))
  );
}

/** Where `--markdown` writes to. Other steps of the job write to the summary of GitHub too. */
function writeReport(file: string | undefined, text: string): void {
  if (!file) return;
  (file === process.env.GITHUB_STEP_SUMMARY ? appendFileSync : writeFileSync)(file, text);
}

async function run(args: string[]): Promise<number> {
  try {
    return await runEvals(args);
  } catch (error) {
    // So that the report of an earlier push does not stay up when an eval file is broken.
    const at = args.findIndex((arg) => arg === '--markdown' || arg.startsWith('--markdown='));
    if (at >= 0) writeReport(args[at]!.includes('=') ? args[at]!.slice('--markdown='.length) : args[at + 1], failedReport(messageOf(error)));
    throw error;
  }
}

async function runEvals(args: string[]): Promise<number> {
  // `--gate` alone means 1; parseArgs has no optional values.
  const spelledOut = args.map((arg, index) =>
    arg === '--gate' && !/^[\d.]+$/.test(args[index + 1] ?? '') ? '--gate=1' : arg
  );
  const { values: flags, positionals } = parseArgs({
    args: spelledOut,
    allowPositionals: true,
    options: {
      case: { type: 'string', multiple: true },
      runs: { type: 'string' },
      model: { type: 'string' },
      'judge-model': { type: 'string' },
      'no-judge': { type: 'boolean' },
      local: { type: 'boolean' },
      out: { type: 'string' },
      'no-save': { type: 'boolean' },
      compare: { type: 'string', multiple: true },
      'no-worse': { type: 'boolean' },
      'allow-removed': { type: 'boolean' },
      markdown: { type: 'string' },
      gate: { type: 'string' },
    },
  });
  const path = onlyPath(positionals);
  const runs = positiveInteger('--runs', flags.runs);
  const gate = gateMinimum(flags.gate);
  const noWorse = flags['no-worse'] ?? false;
  if (noWorse && !flags.compare) throw new UsageError('--no-worse needs --compare');
  const server = destination();

  const config = await loadConfig();
  const evalsDir = config.evalsDir ?? 'evals';
  const files = findFiles(resolve(evalsDir), path, '.eval.ts');
  if (files.length === 0) throw new UsageError(`No *.eval.ts under ${join(evalsDir, path ?? '')}`);

  // All of them before the first runs, so a broken file costs no model calls.
  const specs: EvalDefinition[] = [];
  for (const file of files) {
    specs.push(await loadDefinition<EvalDefinition>(file, 'eval', 'defineEval'));
  }
  const repeated = firstRepeated(specs.map((spec) => spec.name));
  if (repeated !== undefined) throw new UsageError(`Two evals are called "${repeated}"`);

  const casesOf = (spec: EvalDefinition) => (flags.case === undefined ? spec.cases : casesMatching(spec, flags.case));
  const wanted = specs.map((spec) => ({ name: spec.name, cases: casesOf(spec).map(({ id }) => id) })).filter(({ cases }) => cases.length > 0);
  const found =
    flags.compare &&
    (await firstBaseline(flags.compare, wanted, flags.model ?? 'production', server));
  const saved = found?.run;
  const baseline = found && described(found.run, found.from);
  // Everything that is not here was left out on purpose when only a part was asked for.
  const removed = path || flags.case ? [] : (saved?.results ?? []).map(({ name }) => name).filter((name) => !specs.some((spec) => spec.name === name));
  if (baseline) print(`Comparing with ${baseline}`);
  const reported: ReportedEval[] = [];
  const worse: string[] = [];

  const judge = flags['no-judge'] ? undefined : config.judge?.(flags['judge-model']);
  const reporters = [consoleReporter()];
  if (!flags.local) reporters.push(...(config.reporters ?? []));
  const results: EvalResult[] = [];
  const info = describeRun(args);
  let keep = !flags['no-save'] && config.save !== false;
  let kept: string | undefined;

  for (const spec of specs) {
    const cases = casesOf(spec);
    if (cases.length === 0) {
      print(`${spec.name}: no case matches "${flags.case?.join('" or "')}"`);
      continue;
    }

    const result = await runEval(
      { ...spec, cases },
      { runs, modelId: flags.model, judge, reporters, redact: config.redact, prices: config.prices }
    );
    results.push(result);
    // After each one, so that a later crash costs only what had not run.
    if (keep) {
      try {
        kept = saveRun(info, results);
      } catch (error) {
        // Nobody asked for this file, so a full or read-only disk must not cost the run.
        keep = false;
        printError(`Could not save the run: ${messageOf(error)}`);
      }
    }
    if (flags.out) writeRun(flags.out, info, results);

    for (const error of result.reporterErrors) printError(`${spec.name}: a reporter failed: ${error}`);

    const before = saved?.results.find((earlier) => earlier.name === result.name);
    const comparison = before && compareResults(before, result);
    if (comparison && flags.case) comparison.removed = [];
    reported.push({ result, comparison });
    if (!saved) continue;
    if (!comparison) {
      print(`${result.name}: not in ${baseline}`);
      continue;
    }
    print(comparisonLines(result.name, comparison).join('\n'));
    if (!noWorse) continue;
    worse.push(...regressions(result.name, comparison, flags['allow-removed']));
    if (!comparison.canTell && comparison.ran.after > 0) {
      printError(`${result.name}: too few repeats to tell a drop from chance, so --no-worse cannot catch one. Use --runs 5 for both`);
    } else if (!comparison.steady && comparison.ran.after > 0) {
      printError(`${result.name}: with fewer than 5 repeats, --no-worse can miss a single case that broke. Use --runs 5 for both`);
    }
  }

  const saves = results.length > 0 ? [kept, flags.out].filter((file) => file !== undefined) : [];
  if (saves.length > 0) print(`Saved to ${saves.join(' and ')}`);

  let link: string | undefined;
  if (server && !flags.local && results.length > 0) {
    if (info.ci && !info.git?.branch) printError('The branch is not known, so this run cannot be found with --compare server:<branch>. Set WRONGTURN_BRANCH');
    try {
      link = await sendRun(server, serialiseRun(info, results));
      print(`Sent to ${link}${info.git?.dirty ? '\n  With uncommitted changes, so --compare server:<branch> will not use it' : ''}`);
      const failed = results.filter(allFailed).map(({ name }) => name);
      if (failed.length > 0) printError(`Every run of ${failed.join(', ')} failed, so --compare server:<branch> will use an earlier run`);
    } catch (error) {
      // The model calls are paid for, and the gate must not depend on the server.
      printError(`Could not send the run: ${messageOf(error)}`);
      if (kept) printError(`Try again with: wrongturn send ${kept}`);
    }
  }

  const gated = gate !== undefined || noWorse;
  const failures = gate === undefined ? [] : gateFailures(results, gate);
  if (noWorse && !reported.some(({ comparison }) => comparison)) failures.push('nothing in common with the saved run');
  failures.push(...worse);
  if (removed.length > 0) print(`Evals in the saved run and not here: ${removed.join(', ')}`);
  if (noWorse && !flags['allow-removed']) failures.push(...removed.map((name) => `${name}: was in the saved run, and is not here. Use --allow-removed if that is meant`));

  writeReport(flags.markdown, markdownReport({ evals: reported, removed, failures: gated ? failures : undefined, baseline, link }));

  const nothing = results.length > 0 && results.every(allFailed);
  if (!gated) {
    if (nothing) printError('Every run failed, so there is no result');
    return nothing ? 1 : 0;
  }
  const look = reported.flatMap(({ result, comparison }) => (comparison?.suspects ?? []).map((suspect) => `${result.name} / ${suspect}`));
  if (noWorse && look.length > 0) print(`Look at these. They could be chance, and could be real:\n  ${look.join('\n  ')}`);
  print(failures.length > 0 ? `Gate failed:\n  ${failures.join('\n  ')}` : 'Gate passed.');
  return failures.length > 0 ? 1 : 0;
}

async function replay(args: string[]): Promise<number> {
  const { values: flags, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      model: { type: 'string' },
      limit: { type: 'string' },
      'out-dir': { type: 'string' },
    },
  });
  const path = onlyPath(positionals);
  const limit = positiveInteger('--limit', flags.limit);
  const config = await loadConfig();
  const [file, ...others] = path
    ? findFiles(resolve(config.evalsDir ?? 'evals'), path, '.replay.ts')
    : [];
  if (!file || others.length > 0) throw new UsageError('replay needs the path of one *.replay.ts');

  const spec = await loadDefinition<ReplayDefinition>(file, 'replay', 'defineReplay');
  const directory = flags['out-dir'] ?? join(openStore(), 'replays', spec.name, timestamp());
  if (existsSync(sheetIn(directory))) {
    throw new UsageError(`${sheetIn(directory)} exists and may hold labels. Choose another --out-dir`);
  }

  const result = await runReplay(spec, { modelId: flags.model, limit });
  const { csv, toLabel } = writeReplay(result, directory);

  const failed = result.rows.filter((row) => row.error !== undefined);
  const compared = result.rows.filter((row) => row.differs !== undefined);
  const differing = compared.filter((row) => row.differs);

  print(`${spec.name}: ${result.rows.length} items, model ${result.model}`);
  if (compared.length > 0) {
    print(`  differs from before on ${differing.length} of ${compared.length}`);
  }
  if (failed.length > 0) print(`  ${failed.length} failed, first: ${failed[0]!.error}`);
  print(
    `  ${toLabel} rows to label in ${csv}\n` +
      `  Fill in "human" with one of: ${result.labels.join(', ')}. Then:\n` +
      `  wrongturn report ${csv}`
  );
  return failed.length === result.rows.length ? 1 : 0;
}

function report(args: string[]): number {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const csvPath = onlyPath(positionals);
  if (!csvPath) throw new UsageError('report needs the path of a labelled to-label.csv');

  const { result, csv } = readReplay(csvPath);
  const labels = reportLabels(result, csv);
  if (labels.labelled === 0) throw new UsageError(`No row of ${csvPath} has a "human" label yet`);

  print(reportLines(labels, result.threshold?.current).join('\n'));
  return 0;
}

async function send(args: string[]): Promise<number> {
  const { positionals: files } = parseArgs({ args, allowPositionals: true, options: {} });
  if (files.length === 0) throw new UsageError('send needs the path of a saved run');
  const server = destination();
  if (!server) throw new UsageError('Set WRONGTURN_URL and WRONGTURN_API_KEY to send runs');

  // All of them before the first is sent.
  const runs = files.map((file) => ({ file, run: readSaved(file) }));
  for (const { file, run } of runs) {
    if (!run.id) throw new UsageError(`${file} was saved before runs had an id, so it cannot be sent`);
  }
  const { redact } = await loadConfig();
  let failed = 0;
  for (const { file, run } of runs) {
    try {
      const sent = redact ? { ...run, results: redactResults(run.results, redact) } : run;
      print(`${file}: ${await sendRun(server, JSON.stringify(sent))}`);
    } catch (error) {
      failed += 1;
      printError(`${file}: ${messageOf(error)}`);
    }
  }
  return failed > 0 ? 1 : 0;
}

async function record(args: string[]): Promise<number> {
  const { values: flags, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { out: { type: 'string' }, turn: { type: 'string' }, outputs: { type: 'string' } },
  });
  const file = onlyPath(positionals);
  if (!file || !flags.out) throw new UsageError('record needs a file with messages, and --out <file>');
  if (!existsSync(file)) throw new UsageError(`No file ${file}`);
  if (existsSync(flags.out)) throw new UsageError(`${flags.out} exists. Choose another --out`);
  const turn = positiveInteger('--turn', flags.turn);

  const { outputs } = flags;
  if (outputs !== undefined && outputs !== 'returned' && outputs !== 'read') throw new UsageError(`--outputs is returned or read, got "${outputs}"`);

  let conversation: unknown;
  try {
    conversation = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new UsageError(`${file} is not JSON: ${messageOf(error)}`);
  }
  const { redact } = await loadConfig();
  const found = recordingOf(conversation, turn, outputs);
  const recording = redact ? redactRecording(found, redact) : found;
  mkdirSync(dirname(resolve(flags.out)), { recursive: true });
  writeFileSync(flags.out, `${JSON.stringify(recording, null, 2)}\n`);

  const path = found.calls.map(({ name }) => name).join(', ') || 'no calls';
  print(`${flags.out}: ${found.messages.length} message(s), then ${path}`);
  const lost = found.calls.filter((call) => call.output === undefined && call.error === undefined);
  if (lost.length > 0) print(`  No result in it for: ${lost.map(({ name }) => name).join(', ')}`);
  print(
    redact
      ? '  Your redact function ran over it. Read it before you commit it.'
      : '  It holds what the customer wrote and what your tools returned. Read it before you commit it, or give the config a redact function.'
  );
  return 0;
}

async function view(args: string[]): Promise<never> {
  const { values: flags, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { port: { type: 'string' }, 'no-open': { type: 'boolean' } },
  });
  if (positionals.length > 0) throw new UsageError(`view takes no path, got: ${positionals.join(' ')}`);

  const url = await startView(positiveInteger('--port', flags.port));
  print(`Saved runs: ${url}\nPress Ctrl+C to stop.`);
  if (!flags['no-open'] && process.stdout.isTTY) openBrowser(url);

  // Until Ctrl+C.
  return new Promise(() => {});
}

function init(args: string[]): number {
  const { values: flags, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { dir: { type: 'string', multiple: true } },
  });
  if (positionals.length > 0) throw new UsageError(`init takes no path, got: ${positionals.join(' ')}`);

  for (const { path, outcome } of writeSkillPointers(process.cwd(), flags.dir)) {
    print(`  ${outcome.padEnd(9)}  ${path}${outcome === 'kept' ? ' (not ours, left alone)' : ''}`);
  }
  print(
    '\nCommit these. Then ask your coding agent: "add evals to my agent".\n' +
      'If it was already open, start a new session so that it sees them.'
  );
  return 0;
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  if (args.includes('--help')) {
    print(USAGE);
    return 0;
  }
  if (existsSync('.env')) process.loadEnvFile('.env');
  registerCommonJs();
  registerModules();

  if (command === 'init') return init(args);
  if (command === 'run') return run(args);
  if (command === 'send') return send(args);
  if (command === 'view') return view(args);
  if (command === 'record') return record(args);
  if (command === 'replay') return replay(args);
  if (command === 'report') return report(args);

  print(USAGE);
  return command === undefined || command === 'help' || command === '--help' ? 0 : 2;
}

try {
  process.exitCode = await main();
} catch (error) {
  const isUsage =
    error instanceof UsageError ||
    (error instanceof TypeError && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS'));
  printError(isUsage ? `${(error as Error).message}\nSee wrongturn --help` : error);
  process.exitCode = isUsage ? 2 : 1;
}

// A tool abandoned at a timeout may still hold a socket or a timer open. Exits once the output is out.
process.stdout.write('', () => process.stderr.write('', () => process.exit()));
