import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { register as registerCommonJs } from 'tsx/cjs/api';
import { register as registerModules } from 'tsx/esm/api';

import { compareResults } from './compare.js';
import { comparisonLines, consoleReporter, reportLines } from './console.js';
import { type EvalDefinition, firstRepeated } from './define.js';
import { writeSkillPointers } from './init.js';
import { findFiles, loadConfig, loadDefinition } from './load.js';
import { messageOf } from './message-of.js';
import {
  readReplay,
  type ReplayDefinition,
  reportLabels,
  runReplay,
  sheetIn,
  writeReplay,
} from './replay.js';
import { runEval } from './runner.js';
import {
  describeRun,
  openStore,
  readRun,
  readSaved,
  saveRun,
  serialiseRun,
  timestamp,
  writeRun,
} from './saved-run.js';
import { destination, sendRun } from './send.js';
import { gateFailures } from './summary.js';
import type { EvalResult } from './types.js';
import { UsageError } from './usage-error.js';
import { openBrowser, startView } from './view.js';

const USAGE = `Usage:
  wrongturn init                      let your coding agent find the skills that write evals
    --dir <directory>                 where it looks for skills, if not .claude/skills or .agents/skills
  wrongturn run [path]                run the evals under evals/, or under evals/<path>
    --case <text>                     only cases whose id or category contains it
    --runs <n>                        repeat each case, one after another
    --model <id>                      in place of production's model
    --judge-model <id>                in place of the configured judge
    --no-judge                        checks only
    --local                           skip the configured reporters, and do not send the run
    --out <file>                      also save the run to this file
    --no-save                         do not save the run to .wrongturn/runs
    --compare <file>                  show what moved since a saved run
    --gate [share]                    exit 1 when a check's mean is below it (default 1)
  wrongturn send <file...>            send saved runs to WRONGTURN_URL
  wrongturn view                      look through the saved runs in a browser
    --port <n>  --no-open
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

/** A path left over is usually a mistyped flag value, and ignoring it would run less than was asked. */
function onlyPath(positionals: string[]): string | undefined {
  const [path, ...extra] = positionals;
  if (extra.length > 0) throw new UsageError(`Expected one path, also got: ${extra.join(' ')}`);
  return path;
}

function casesMatching(spec: EvalDefinition, filter: string): EvalDefinition['cases'] {
  const wanted = filter.toLowerCase();
  return spec.cases.filter(({ id, category = '' }) =>
    [id, category].some((text) => text.toLowerCase().includes(wanted))
  );
}

async function run(args: string[]): Promise<number> {
  // `--gate` alone means 1; parseArgs has no optional values.
  const spelledOut = args.map((arg, index) =>
    arg === '--gate' && !/^[\d.]+$/.test(args[index + 1] ?? '') ? '--gate=1' : arg
  );
  const { values: flags, positionals } = parseArgs({
    args: spelledOut,
    allowPositionals: true,
    options: {
      case: { type: 'string' },
      runs: { type: 'string' },
      model: { type: 'string' },
      'judge-model': { type: 'string' },
      'no-judge': { type: 'boolean' },
      local: { type: 'boolean' },
      out: { type: 'string' },
      'no-save': { type: 'boolean' },
      compare: { type: 'string' },
      gate: { type: 'string' },
    },
  });
  const path = onlyPath(positionals);
  const runs = positiveInteger('--runs', flags.runs);
  const gate = gateMinimum(flags.gate);
  const saved = flags.compare === undefined ? undefined : readRun(flags.compare);
  const server = flags.local ? undefined : destination();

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

  const judge = flags['no-judge'] ? undefined : config.judge?.(flags['judge-model']);
  const reporters = [consoleReporter()];
  if (!flags.local) reporters.push(...(config.reporters ?? []));
  const results: EvalResult[] = [];
  const info = describeRun(args);
  let keep = !flags['no-save'] && config.save !== false;
  let kept: string | undefined;

  for (const spec of specs) {
    const cases = flags.case === undefined ? spec.cases : casesMatching(spec, flags.case);
    if (cases.length === 0) {
      console.log(`${spec.name}: no case matches "${flags.case}"`);
      continue;
    }

    const result = await runEval(
      { ...spec, cases },
      { runs, modelId: flags.model, judge, reporters }
    );
    results.push(result);
    // After each one, so that a later crash costs only what had not run.
    if (keep) {
      try {
        kept = saveRun(info, results);
      } catch (error) {
        // Nobody asked for this file, so a full or read-only disk must not cost the run.
        keep = false;
        console.error(`Could not save the run: ${messageOf(error)}`);
      }
    }
    if (flags.out) writeRun(flags.out, info, results);

    for (const error of result.reporterErrors) console.error(`${spec.name}: a reporter failed: ${error}`);

    if (saved) {
      const before = saved.find((earlier) => earlier.name === result.name);
      const lines = before
        ? comparisonLines(result.name, compareResults(before, result))
        : [`${result.name}: not in ${flags.compare}`];
      console.log(lines.join('\n'));
    }
  }

  const saves = results.length > 0 ? [kept, flags.out].filter((file) => file !== undefined) : [];
  if (saves.length > 0) console.log(`Saved to ${saves.join(' and ')}`);

  if (server && results.length > 0) {
    try {
      console.log(`Sent to ${await sendRun(server, serialiseRun(info, results))}`);
    } catch (error) {
      // The model calls are paid for, and the gate must not depend on the server.
      console.error(`Could not send the run: ${messageOf(error)}`);
      if (kept) console.error(`Try again with: wrongturn send ${kept}`);
    }
  }

  if (gate === undefined) return 0;
  const failures = gateFailures(results, gate);
  console.log(failures.length > 0 ? `Gate failed:\n  ${failures.join('\n  ')}` : 'Gate passed.');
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

  console.log(`${spec.name}: ${result.rows.length} items, model ${result.model}`);
  if (compared.length > 0) {
    console.log(`  differs from before on ${differing.length} of ${compared.length}`);
  }
  if (failed.length > 0) console.log(`  ${failed.length} failed, first: ${failed[0]!.error}`);
  console.log(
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

  console.log(reportLines(labels, result.threshold?.current).join('\n'));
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
  for (const { file, run } of runs) console.log(`${file}: ${await sendRun(server, JSON.stringify(run))}`);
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
  console.log(`Saved runs: ${url}\nPress Ctrl+C to stop.`);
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
    console.log(`  ${outcome.padEnd(9)}  ${path}${outcome === 'kept' ? ' (not ours, left alone)' : ''}`);
  }
  console.log(
    '\nCommit these. Then ask your coding agent: "add evals to my agent".\n' +
      'If it was already open, start a new session so that it sees them.'
  );
  return 0;
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  if (existsSync('.env')) process.loadEnvFile('.env');
  registerCommonJs();
  registerModules();

  if (command === 'init') return init(args);
  if (command === 'run') return run(args);
  if (command === 'send') return send(args);
  if (command === 'view') return view(args);
  if (command === 'replay') return replay(args);
  if (command === 'report') return report(args);

  console.log(USAGE);
  return command === undefined || command === 'help' || command === '--help' ? 0 : 2;
}

try {
  process.exitCode = await main();
} catch (error) {
  const isUsage =
    error instanceof UsageError ||
    (error instanceof TypeError && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS'));
  console.error(isUsage ? `${(error as Error).message}\n\n${USAGE}` : error);
  process.exitCode = isUsage ? 2 : 1;
}

// A tool abandoned at a timeout may still hold a socket or a timer open. Exits once the output is out.
process.stdout.write('', () => process.stderr.write('', () => process.exit()));
