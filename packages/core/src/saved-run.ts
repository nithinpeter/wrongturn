/** Saved runs: the history under `.wrongturn/`, and the files `--out` writes. `--compare` reads both. */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { readable } from './readable.js';
import type { EvalResult } from './types.js';
import { UsageError } from './usage-error.js';

/** Raised when an older reader could not make sense of the file. Fields that are only added do not count. */
const VERSION = 1;

/** Where runs and replays go, relative to the current directory. */
export const STORE = '.wrongturn';

export interface GitState {
  commit: string;
  /** Unset when no branch is checked out, as in most CI. */
  branch?: string;
  /** There were uncommitted changes, so the commit alone does not say what ran. */
  dirty: boolean;
}

export interface RunInfo {
  /** Sorts by time, and is the file's name in the history. */
  id: string;
  startedAt: string;
  /** What followed `wrongturn run`. It shows when a run covered only some of the cases. */
  args: string[];
  /** Unset outside a repository. */
  git?: GitState;
}

export interface SavedRun extends RunInfo {
  results: EvalResult[];
}

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function gitState(): GitState | undefined {
  try {
    const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
    return {
      commit: git('rev-parse', 'HEAD'),
      branch: branch === 'HEAD' ? undefined : branch,
      dirty: git('status', '--porcelain') !== '',
    };
  } catch {
    return undefined;
  }
}

/** Sortable, and safe as a file name on every system. */
export function timestamp(date = new Date()): string {
  return date.toISOString().replaceAll(':', '-');
}

/** Call it before the first case, while the files on disk are still the ones that run. */
export function describeRun(args: string[]): RunInfo {
  const now = new Date();
  return {
    id: `${timestamp(now)}-${randomBytes(3).toString('hex')}`,
    startedAt: now.toISOString(),
    args,
    git: gitState(),
  };
}

/** Creates the store. It ignores itself in git, because it holds inputs and replies. */
export function openStore(): string {
  mkdirSync(STORE, { recursive: true });
  const ignore = join(STORE, '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, '*\n');
  return STORE;
}

export function writeRun(file: string, info: RunInfo, results: EvalResult[]): void {
  mkdirSync(dirname(resolve(file)), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: VERSION, ...info, results }, readable, 2));
}

/** Adds the run to the history, or updates it there, and returns its file. */
export function saveRun(info: RunInfo, results: EvalResult[]): string {
  const file = join(openStore(), 'runs', `${info.id}.json`);
  writeRun(file, info, results);
  return file;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Files saved by 0.2.0 have only `results`. */
export function readSaved(file: string): SavedRun {
  if (!existsSync(file)) throw new UsageError(`No saved run at ${file}`);

  const saved = parseJson(readFileSync(file, 'utf8'));
  const isRun =
    typeof saved === 'object' &&
    saved !== null &&
    'version' in saved &&
    saved.version === VERSION &&
    'results' in saved &&
    Array.isArray(saved.results);
  if (!isRun) throw new UsageError(`${file} is not a run saved by this version`);

  return saved as unknown as SavedRun;
}

export function readRun(file: string): EvalResult[] {
  return readSaved(file).results;
}
