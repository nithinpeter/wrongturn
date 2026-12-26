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
  /** The number of the pull request it ran for. */
  pr?: number;
  /** The CI job. */
  job?: string;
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

/** GitHub Actions checks out a merge that is in no history. The pull request says which commit is meant. */
function githubJob(): Pick<RunInfo, 'pr' | 'job' | 'git'> {
  const { GITHUB_EVENT_PATH, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  const state = gitState();
  const job = GITHUB_RUN_ID && `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
  const event = GITHUB_EVENT_PATH && existsSync(GITHUB_EVENT_PATH) ? parseJson(readFileSync(GITHUB_EVENT_PATH, 'utf8')) : undefined;
  const request = (event as { pull_request?: { number?: number; head?: { sha?: string } } } | undefined)?.pull_request;
  const commit = request?.head?.sha;
  return { pr: request?.number, job: job || undefined, git: state && commit ? { ...state, commit } : state };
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
    ...githubJob(),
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

/** Whether a run has all these evals, on this model, over all their cases. */
export function covers({ args = [], results }: SavedRun, evals: readonly string[], model: string): boolean {
  return (
    !args.some((arg) => arg === '--case' || arg.startsWith('--case=')) &&
    evals.every((name) => results.some((result) => result.name === name && result.model === model))
  );
}

/** The newest run in the history of the same evals and model. */
export function lastRun(evals: readonly string[], model: string): SavedRun {
  const directory = join(STORE, 'runs');
  const names = existsSync(directory) ? readdirSync(directory).filter((name) => name.endsWith('.json')) : [];
  for (const name of names.sort().reverse()) {
    const run = readSaved(join(directory, name));
    if (covers(run, evals, model)) return run;
  }
  throw new UsageError(`No earlier run of ${evals.join(', ')} with model ${model} in ${directory}. Name a file to compare with another`);
}


