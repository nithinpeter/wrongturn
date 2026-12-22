/** The file `--out` writes and `--compare` reads. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { readable } from './readable.js';
import type { EvalResult } from './types.js';
import { UsageError } from './usage-error.js';

/** Raised when the format changes, since people keep these files as baselines. */
const VERSION = 1;

export function writeRun(file: string, results: EvalResult[]): void {
  mkdirSync(dirname(resolve(file)), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: VERSION, results }, readable, 2));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function readRun(file: string): EvalResult[] {
  if (!existsSync(file)) throw new UsageError(`No saved run at ${file}`);

  const saved = parseJson(readFileSync(file, 'utf8'));
  const isRun =
    typeof saved === 'object' &&
    saved !== null &&
    'version' in saved &&
    saved.version === VERSION &&
    'results' in saved &&
    Array.isArray(saved.results);
  if (!isRun) throw new UsageError(`${file} was not saved with --out by this version`);

  return saved.results as EvalResult[];
}
