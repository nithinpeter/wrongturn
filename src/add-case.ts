/** `wrongturn add-case`: a conversation that went wrong, as a case of the golden dataset. */
import { appendFileSync, existsSync, globSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { parse } from 'yaml';

import type { CaseResult, Conversation } from './types.js';
import { UsageError } from './usage-error.js';

const TITLE_LENGTH = 100;
const DEFAULT_FILE = 'evals/golden.jsonl';

export interface GoldenCase {
  input: string;
  /** Empty until somebody who knows the right answer fills it in. `wrongturn run` refuses it until then. */
  expected: '';
  /** What the agent said then, to start from. Nothing reads it. */
  said: string;
  from: string;
}

/** `turn` counts the messages of the user from 1. */
export function caseFrom({ input, runs }: CaseResult, from: string, turn?: number): GoldenCase {
  const asked = [input].flat().filter((one): one is string => typeof one === 'string' && one !== '');
  if (asked.length === 0) throw new UsageError('That conversation does not say what the user wrote, so it cannot be a case');
  if (turn === undefined && asked.length > 1) {
    const lines = asked.map((text, index) => `  ${index + 1}. ${text.replace(/\s+/g, ' ').slice(0, TITLE_LENGTH)}`);
    throw new UsageError(`The user wrote ${asked.length} messages, and a case is one. Say which with --turn, such as --turn 1:\n${lines.join('\n')}`);
  }
  const at = (turn ?? 1) - 1;
  if (asked[at] === undefined) throw new UsageError(`There is no message ${turn}: the user wrote ${asked.length}`);
  const turns = ((runs[0]?.output ?? {}) as Partial<Conversation>).turns ?? [];
  const said = turns.filter((one) => one.asked)[at]?.text ?? '';
  return { input: asked[at], expected: '', said, from };
}

/** The dataset that is there, or where a first one goes. */
export function datasetFile(): string {
  const files = new Set(globSync('evals/**/*.eval.{yaml,yml}').flatMap((file) => {
    const cases: unknown = parse(readFileSync(file, 'utf8'))?.cases;
    return typeof cases === 'string' && cases.endsWith('.jsonl') ? [join(dirname(file), cases)] : [];
  }));
  if (files.size > 1) throw new UsageError(`There are several datasets. Say which with --to: ${[...files].join(', ')}`);
  return [...files][0] ?? DEFAULT_FILE;
}

export function addCase(file: string, one: GoldenCase): void {
  if (!file.endsWith('.jsonl')) throw new UsageError(`--to needs a .jsonl file, got "${file}"`);
  const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const isThere = before.split('\n').filter((line) => line.trim() !== '').some((line, index) => {
    try {
      const other = JSON.parse(line) as Partial<GoldenCase> | null;
      return other?.input === one.input && other.from === one.from;
    } catch {
      throw new UsageError(`${file} is not JSON in line ${index + 1}`);
    }
  });
  if (isThere) throw new UsageError(`That case is in ${file} already`);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${before === '' || before.endsWith('\n') ? '' : '\n'}${JSON.stringify(one)}\n`);
}
