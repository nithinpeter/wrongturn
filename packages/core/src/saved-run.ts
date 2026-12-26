/** Saved runs: the history under `.wrongturn/`, and the files `--out` writes. `--compare` reads both. */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  /** GitHub Actions checks out a commit, so there it comes from the environment. Unset when nothing says. */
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
  /** Git's `user.name`, or who started the CI job. */
  by?: string;
  /** It ran in CI. */
  ci?: boolean;
  /** Unset outside a repository. */
  git?: GitState;
}

export interface SavedRun extends RunInfo {
  results: EvalResult[];
}

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function author(): string | undefined {
  if (process.env.GITHUB_ACTOR) return process.env.GITHUB_ACTOR;
  try {
    return git('config', 'user.name') || undefined;
  } catch {
    return undefined;
  }
}

function branchInCi(): string | undefined {
  const { GITHUB_HEAD_REF, GITHUB_REF_NAME, GITHUB_REF_TYPE } = process.env;
  return GITHUB_HEAD_REF || (GITHUB_REF_TYPE === 'branch' ? GITHUB_REF_NAME : undefined);
}

function gitState(): GitState | undefined {
  try {
    const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
    return {
      commit: git('rev-parse', 'HEAD'),
      branch: branch === 'HEAD' ? branchInCi() : branch,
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
    by: author(),
    ci: process.env.CI ? true : undefined,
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

export function serialiseRun(info: RunInfo, results: EvalResult[]): string {
  return JSON.stringify({ version: VERSION, ...info, results }, readable, 2);
}

export function writeRun(file: string, info: RunInfo, results: EvalResult[]): void {
  mkdirSync(dirname(resolve(file)), { recursive: true });
  writeFileSync(file, serialiseRun(info, results));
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

/** Whether it is a run in a format this version reads. It does not look inside the results. */
export function isSavedRun(value: unknown): value is SavedRun {
  return (
    typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    value.version === VERSION &&
    'results' in value &&
    Array.isArray(value.results)
  );
}

/** Files saved by 0.2.0 have only `results`. */
export function readSaved(file: string): SavedRun {
  if (!existsSync(file)) throw new UsageError(`No saved run at ${file}`);

  const saved = parseJson(readFileSync(file, 'utf8'));
  if (!isSavedRun(saved)) throw new UsageError(`${file} is not a run saved by this version`);

  return saved;
}

/** The newest run in the history. */
export function lastRun(): string {
  const directory = join(STORE, 'runs');
  const newest = existsSync(directory)
    ? readdirSync(directory).filter((name) => name.endsWith('.json')).sort().at(-1)
    : undefined;
  if (!newest) throw new UsageError(`No run in ${directory} to compare with`);
  return join(directory, newest);
}

export function readRun(file: string): EvalResult[] {
  return readSaved(file).results;
}
