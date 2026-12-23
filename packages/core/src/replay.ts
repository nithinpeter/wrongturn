/**
 * Replay: a decision the harness makes, run over real (de-identified) inputs
 * to learn how often it goes wrong, with a person as the ground truth.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { parseCsv, toCsv, withoutPrefix } from './csv.js';
import { firstRepeated, requireCount } from './define.js';
import { messageOf } from './message-of.js';
import { pool } from './runner.js';
import type { TaskContext } from './types.js';

export interface Decision {
  label: string;
  /** How sure it is of `threshold.positive`, 0 to 1. Lets the report sweep the threshold. */
  score?: number;
}

export interface ReplaySpec<Item, Output> {
  name: string;
  /** Every label a decision or a person can give. */
  labels: readonly string[];
  items: () => Promise<Item[]>;
  /** Unique: it matches a labelled row to its decision. */
  id: (item: Item) => string;
  /** What the labeller sees, by column. Never put a verdict here: labelling is blind. */
  show: (item: Item) => Record<string, string>;
  task: (item: Item, context: TaskContext) => Promise<Output>;
  decide: (output: NoInfer<Output>) => Decision;
  /** What production decided at the time. The thing under comparison, not the truth. */
  before?: (item: Item) => string;
  /** The label a score at or above `current` gives. */
  threshold?: { positive: string; current: number };
  /** Agreements to label as well, per label, to catch what both get wrong. Default 15. */
  agreements?: number;
  concurrency?: number;
}

export interface ReplayDefinition extends ReplaySpec<any, any> {
  type: 'replay';
}

export function defineReplay<Item, Output>(spec: ReplaySpec<Item, Output>): ReplayDefinition {
  if (spec.concurrency !== undefined) requireCount(`${spec.name}: concurrency`, spec.concurrency);
  return { type: 'replay', ...spec };
}

export interface ReplayRow {
  id: string;
  shown: Record<string, string>;
  before?: string;
  decision?: Decision;
  /** Whether the decision differs from `before`. Unset when either is missing. */
  differs?: boolean;
  output?: unknown;
  error?: string;
}

export interface ReplayResult {
  name: string;
  model: string;
  labels: readonly string[];
  threshold?: { positive: string; current: number };
  /** Agreements to label, per label. */
  agreements: number;
  rows: ReplayRow[];
}

/** The same order every time, so a re-run asks a person to label the same rows. */
function shuffled<T>(items: readonly T[]): T[] {
  const result = [...items];
  let state = 42;

  for (let at = result.length - 1; at > 0; at--) {
    state = (state * 1664525 + 1013904223) % 4294967296;
    const other = Math.floor((state / 4294967296) * (at + 1));
    [result[at], result[other]] = [result[other]!, result[at]!];
  }

  return result;
}

export async function runReplay(
  spec: ReplayDefinition,
  { modelId, limit = Infinity }: { modelId?: string; limit?: number } = {}
): Promise<ReplayResult> {
  const items = shuffled<unknown>(await spec.items());

  const repeated = firstRepeated(items.map(spec.id));
  if (repeated !== undefined) throw new Error(`${spec.name}: two items have the id "${repeated}"`);

  // Everything about the item is read before the first model call is paid for.
  const pending = items.slice(0, limit).map((item) => {
    const row: ReplayRow = { id: spec.id(item), shown: spec.show(item), before: spec.before?.(item) };
    return { item, row };
  });

  const rows = await pool(pending, spec.concurrency ?? 8, async ({ item, row }) => {
    try {
      row.output = await spec.task(item, { caseId: row.id, modelId, run: 0 });
      const decision = spec.decide(row.output);
      if (!spec.labels.includes(decision.label)) {
        throw new Error(`decided "${decision.label}", which is not one of: ${spec.labels.join(', ')}`);
      }

      row.decision = decision;
      if (row.before !== undefined) row.differs = row.before !== decision.label;
    } catch (error) {
      row.error = messageOf(error);
    }
    return row;
  });

  return {
    name: spec.name,
    model: modelId ?? 'production',
    labels: spec.labels,
    threshold: spec.threshold,
    agreements: spec.agreements ?? 15,
    rows,
  };
}

/** Rows worth a person's time: every disagreement with `before`, and some agreements per label. */
function rowsToLabel({ rows, labels, agreements }: ReplayResult): ReplayRow[] {
  const disagreed = rows.filter((row) => row.differs);
  const agreed = labels.flatMap((label) =>
    shuffled(rows.filter((row) => !row.differs && row.decision?.label === label)).slice(
      0,
      agreements
    )
  );

  return shuffled([...disagreed, ...agreed]);
}

/** The sheet a replay writes to `directory`. */
export function sheetIn(directory: string): string {
  return join(directory, 'to-label.csv');
}

/**
 * Writes `results.json` and a blind `to-label.csv`. Returns the CSV's path and
 * its row count. Throws when the directory already has a sheet, which may hold labels.
 */
export function writeReplay(
  result: ReplayResult,
  directory: string
): { csv: string; toLabel: number } {
  const rows = rowsToLabel(result);
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row.shown)))];
  const csv = sheetIn(directory);

  mkdirSync(directory, { recursive: true });
  writeFileSync(
    csv,
    toCsv([
      ['id', ...columns, 'human', 'note'],
      ...rows.map((row) => [row.id, ...columns.map((name) => row.shown[name] ?? ''), '', '']),
    ]),
    { flag: 'wx' }
  );
  writeFileSync(join(directory, 'results.json'), JSON.stringify(result, null, 2));

  return { csv, toLabel: rows.length };
}

export interface Agreement {
  agreed: number;
  of: number;
}

export interface ThresholdRow {
  threshold: number;
  /** Called positive, and a person says it is not. */
  falsePositives: number;
  /** Called negative, and a person says it is positive. */
  missed: number;
}

export interface LabelReport {
  labelled: number;
  now: Agreement;
  before?: Agreement;
  sweep?: ThresholdRow[];
}

/** Scores decisions against the `human` column. Unlabelled rows are left out. */
export function reportLabels(result: ReplayResult, csv: string): LabelReport {
  const byId = new Map(result.rows.map((row) => [row.id, row]));
  const sheet = parseCsv(csv);

  for (const column of ['id', 'human']) {
    if (sheet[0] && !(column in sheet[0])) throw new Error(`The sheet has no "${column}" column`);
  }

  const labelled = sheet.flatMap(({ id = '', human = '' }) => {
    const label = human.trim();
    if (!label) return [];
    if (!result.labels.includes(label)) {
      throw new Error(`"${label}" on row ${id} is not one of: ${result.labels.join(', ')}`);
    }

    const row = byId.get(id) ?? byId.get(withoutPrefix(id));
    if (!row?.decision) throw new Error(`Row ${id} is not in results.json`);
    return [{ label, before: row.before, decision: row.decision }];
  });

  const agreement = (said: (row: (typeof labelled)[number]) => string | undefined): Agreement => ({
    agreed: labelled.filter((row) => said(row) === row.label).length,
    of: labelled.length,
  });

  const report: LabelReport = {
    labelled: labelled.length,
    now: agreement((row) => row.decision.label),
  };
  if (labelled.some((row) => row.before !== undefined)) {
    report.before = agreement((row) => row.before);
  }

  const { threshold } = result;
  if (threshold && labelled.every((row) => row.decision.score !== undefined)) {
    report.sweep = Array.from({ length: 19 }, (_, at) => (at + 1) / 20).map((candidate) => {
      const calledPositive = (row: (typeof labelled)[number]) => row.decision.score! >= candidate;
      const isPositive = (row: (typeof labelled)[number]) => row.label === threshold.positive;
      return {
        threshold: candidate,
        falsePositives: labelled.filter((row) => calledPositive(row) && !isPositive(row)).length,
        missed: labelled.filter((row) => !calledPositive(row) && isPositive(row)).length,
      };
    });
  }

  return report;
}

/** Reads `results.json` from beside the CSV. */
export function readReplay(csvPath: string): { result: ReplayResult; csv: string } {
  return {
    result: JSON.parse(readFileSync(join(dirname(csvPath), 'results.json'), 'utf8')),
    csv: readFileSync(csvPath, 'utf8'),
  };
}
