import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expect, it } from 'vitest';

import { parseCsv, toCsv } from '../src/csv.js';
import { defineReplay, readReplay, reportLabels, runReplay, writeReplay } from '../src/replay.js';

interface Message {
  id: string;
  text: string;
  score: number;
  wasSpam: boolean;
}

const MESSAGES: Message[] = [
  { id: 'm1', text: 'Buy "now", cheap', score: 0.9, wasSpam: false },
  { id: 'm2', text: '=HYPERLINK("http://x")', score: 0.8, wasSpam: true },
  { id: 'm3', text: 'Lunch?\nAt noon', score: 0.1, wasSpam: false },
  { id: 'm4', text: 'You won', score: 0.4, wasSpam: true },
];

const labelOf = (isSpam: boolean) => (isSpam ? 'spam' : 'fine');

const spam = defineReplay({
  name: 'spam',
  labels: ['spam', 'fine'],
  items: async () => MESSAGES,
  id: ({ id }) => id,
  show: ({ text }) => ({ text }),
  task: async ({ score }) => ({ score }),
  decide: ({ score }) => ({ label: labelOf(score >= 0.5), score }),
  before: ({ wasSpam }) => labelOf(wasSpam),
  threshold: { positive: 'spam', current: 0.5 },
});

async function written(agreements?: number) {
  const directory = mkdtempSync(join(tmpdir(), 'replay-'));
  return writeReplay(await runReplay({ ...spam, agreements }), directory);
}

it('asks for the disagreements and hides every verdict', async () => {
  const { csv, toLabel } = await written(0);
  const text = readFileSync(csv, 'utf8');

  expect(toLabel).toBe(2);
  expect(parseCsv(text).map((row) => row.id).sort()).toEqual(['m1', 'm4']);
  expect(text.split('\n')[0]).toBe('id,text,human,note');
});

it('scores now and before against the person, and sweeps the threshold', async () => {
  const { csv } = await written();
  const truth: Record<string, string> = { m1: 'spam', m2: 'spam', m3: 'fine', m4: 'spam' };
  const labelled = parseCsv(readFileSync(csv, 'utf8')).map((row) => [
    row.id!,
    row.text!,
    truth[row.id!]!,
  ]);

  const { result } = readReplay(csv);
  const report = reportLabels(result, toCsv([['id', 'text', 'human'], ...labelled]));

  expect(report).toMatchObject({
    labelled: 4,
    now: { agreed: 3, of: 4 },
    before: { agreed: 3, of: 4 },
  });
  const at = (threshold: number) => report.sweep!.find((row) => row.threshold === threshold);
  expect(at(0.05)).toMatchObject({ falsePositives: 1, missed: 0 });
  expect(at(0.4)).toMatchObject({ falsePositives: 0, missed: 0 });
  expect(at(0.5)).toMatchObject({ falsePositives: 0, missed: 1 });
});

it('refuses a label it does not know', async () => {
  const result = await runReplay(spam);
  expect(() => reportLabels(result, 'id,human\nm1,spma\n')).toThrow('"spma" on row m1');
});

it('writes user text a spreadsheet will not run, and reads quotes and newlines back', () => {
  const csv = toCsv([['a'], ['=1+1'], ['say "hi",\nthen go']]);
  expect(csv).toContain("'=1+1");
  expect(parseCsv(csv)).toEqual([{ a: "'=1+1" }, { a: 'say "hi",\nthen go' }]);
});

it('escapes a formula that spans lines', () => {
  expect(toCsv([['a'], ['=HYPERLINK("x")\nmore']])).toContain("'=HYPERLINK");
});

it('reads a sheet saved with semicolons', async () => {
  const result = await runReplay(spam);
  const sheet = 'id;text;human\nm1;"Buy ""now"", cheap";spam\nm4;You won;spam\n';
  expect(reportLabels(result, sheet)).toMatchObject({ labelled: 2, now: { agreed: 1, of: 2 } });
  expect(() => reportLabels(result, 'id,label\nm1,spam\n')).toThrow('no "human" column');
});

it('finds a row whose id was made safe for a spreadsheet', async () => {
  const items = async () => [{ ...MESSAGES[0]!, id: '-1' }];
  const { csv } = writeReplay(
    await runReplay({ ...spam, items }),
    mkdtempSync(join(tmpdir(), 'replay-'))
  );
  const labelled = readFileSync(csv, 'utf8').replace(/,,\n$/, ',spam,\n');
  expect(reportLabels(readReplay(csv).result, labelled).labelled).toBe(1);
});

it('refuses two items with one id, before it runs any', async () => {
  let ran = 0;
  const items = async () => [MESSAGES[0]!, MESSAGES[0]!];
  const task = async () => ({ score: ran++ });
  await expect(runReplay({ ...spam, items, task })).rejects.toThrow('two items have the id "m1"');
  expect(ran).toBe(0);
});

it('counts a decision outside the labels as a failure', async () => {
  const result = await runReplay({ ...spam, decide: () => ({ label: 'junk' }) });
  expect(result.rows[0]!.error).toContain('decided "junk"');
});

it('never overwrites a sheet, which may hold labels', async () => {
  const { csv } = await written();
  const before = readFileSync(csv, 'utf8');
  const result = await runReplay({ ...spam, agreements: 0 });
  expect(() => writeReplay(result, dirname(csv))).toThrow('EEXIST');
  expect(readFileSync(csv, 'utf8')).toBe(before);
});
