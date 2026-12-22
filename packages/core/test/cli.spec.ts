/** The built CLI, over the examples on their scripted models and over small projects written here. */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { expect, it } from 'vitest';

const BIN = resolve(import.meta.dirname, '../bin/wrongturn.js');
const CORE = resolve(import.meta.dirname, '..');
const SUPPORT = resolve(CORE, '../../examples/support-agent');
const TRIAGE = resolve(CORE, '../../examples/ticket-triage');

function cliIn(cwd: string, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync('node', [BIN, ...args], {
    cwd,
    env: { ...process.env, OPENROUTER_API_KEY: '' },
    encoding: 'utf8',
    timeout: 20_000,
  });
  return { status, output: stdout + stderr };
}

const cli = (...args: string[]) => cliIn(SUPPORT, ...args);

/** A project with this library installed and these files under `evals/`. */
function project(evals: Record<string, string>, packageJson: object = { type: 'module' }): string {
  const root = mkdtempSync(join(tmpdir(), 'project-'));
  mkdirSync(join(root, 'node_modules'));
  symlinkSync(CORE, join(root, 'node_modules/wrongturn'));
  for (const name of ['ai', 'zod']) {
    symlinkSync(join(CORE, 'node_modules', name), join(root, 'node_modules', name));
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify(packageJson));

  for (const [path, code] of Object.entries(evals)) {
    mkdirSync(dirname(join(root, 'evals', path)), { recursive: true });
    writeFileSync(join(root, 'evals', path), code);
  }
  return root;
}

const evalNamed = (name: string, extra = '') => `
  import { check, defineEval, pass } from 'wrongturn';
  export default defineEval({
    name: '${name}',
    cases: [{ id: 'one', input: 1, expected: {} }, { id: 'two', category: 'even', input: 2, expected: {} }],
    task: async (input: number) => {
      if (process.env.BREAK) throw new Error('boom');
      return input;
    },
    scorers: [check('Ok', () => pass('fine'))],
    ${extra}
  });`;

it('passes the gate on the careful model and fails it on the careless one', () => {
  expect(cli('run', '--model', 'demo/careful', '--gate')).toMatchObject({ status: 0 });

  const careless = cli('run', '--model', 'demo/careless', '--gate', '0.9');
  expect(careless.status).toBe(1);
  expect(careless.output).toContain('Gate failed');
});

it('saves a run and compares the next one with it', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'evals-')), 'before.json');
  cli('run', '--model', 'demo/careless', '--case', 'refund', '--out', file);
  expect(JSON.parse(readFileSync(file, 'utf8')).results[0].cases.length).toBeGreaterThan(0);

  const { output } = cli('run', '--model', 'demo/careful', '--case', 'refund', '--compare', file);
  expect(output).toContain('↑ refund outside the window / RefundLedger: 0% → 100%');
});

it('says what to do without a key, and fails the gate', () => {
  const { status, output } = cli('run', '--case', 'off topic', '--gate');
  expect(status).toBe(1);
  expect(output).toContain('Set OPENROUTER_API_KEY');
});

it.each([
  [['run', 'nowhere'], 'No *.eval.ts under'],
  [['run', '--runs', '0'], '--runs needs a whole number'],
  [['run', '--gate', '2'], '--gate needs a share'],
  [['run', '--nope'], "Unknown option '--nope'"],
  [['run', 'support', '--gate', '90%'], 'Expected one path, also got: 90%'],
  [['run', '--compare', 'nowhere.json'], 'No saved run at nowhere.json'],
  [['run', '--compare', 'package.json'], 'package.json was not saved with --out'],
])('exits 2 on %j', (args, message) => {
  const { status, output } = cli(...args);
  expect(status).toBe(2);
  expect(output).toContain(message);
});

it('fails a gate whose filter matched nothing', () => {
  expect(cli('run', '--model', 'demo/careful', '--case', 'zzz', '--gate').status).toBe(1);
});

it('filters on the id or the category, ignoring case', () => {
  const root = project({ 'a.eval.ts': evalNamed('a') });
  expect(cliIn(root, 'run', '--case', 'EVEN').output).toContain('a: 1 cases');
  expect(cliIn(root, 'run', '--case', 'one').output).toContain('a: 1 cases');
});

it('loads every eval before it runs one', () => {
  const root = project({
    'a.eval.ts': evalNamed('a'),
    'b.eval.ts': evalNamed('b', 'runs: Number(process.env.NOT_SET),'),
  });
  const { status, output } = cliIn(root, 'run', '--gate');
  expect(status).toBe(1);
  expect(output).toContain('b: runs must be a whole number above 0, got NaN');
  expect(output).not.toContain('· one');

  const twins = project({ 'a.eval.ts': evalNamed('a'), 'b.eval.ts': evalNamed('a') });
  expect(cliIn(twins, 'run')).toMatchObject({ status: 2 });
});

it('runs a file and the directory of the same name', () => {
  const root = project({ 'a.eval.ts': evalNamed('a'), 'a/b.eval.ts': evalNamed('b') });
  const { output } = cliIn(root, 'run', 'a');
  expect(output).toContain('a: 2 cases');
  expect(output).toContain('b: 2 cases');
});

it.each([
  ['no type', {}],
  ['type commonjs', { type: 'commonjs' }],
])('runs in a package with %s', (_which, packageJson) => {
  const root = project({ 'a.eval.ts': evalNamed('a') }, packageJson);
  expect(cliIn(root, 'run', '--gate')).toMatchObject({ status: 0 });
});

it('saves the results of a run whose reporter fails', () => {
  const root = project({ 'a.eval.ts': evalNamed('a') });
  writeFileSync(
    join(root, 'wrongturn.config.ts'),
    `export default { reporters: [{ onEval() { throw new Error('offline'); } }] };`
  );
  const { status, output } = cliIn(root, 'run', '--gate', '--out', 'run.json');
  expect(status).toBe(0);
  expect(output).toContain('a reporter failed: offline');
  expect(existsSync(join(root, 'run.json'))).toBe(true);
});

it.each([
  ['holds nothing open', 'new Promise(() => {})'],
  ['holds a timer open', 'new Promise((resolve) => setTimeout(resolve, 60_000))'],
])('reports and exits when a tool never returns and %s', (_how, never) => {
  const root = project({
    'hang.eval.ts': `
      import { defineEval } from 'wrongturn';
      import { runAgent } from 'wrongturn/ai-sdk';
      import { finished } from 'wrongturn/scorers';
      import { tool } from 'ai';
      import { MockLanguageModelV4 } from 'ai/test';
      import { z } from 'zod';

      const model = new MockLanguageModelV4({
        doGenerate: async () => ({
          content: [{ type: 'tool-call', toolCallId: '1', toolName: 'stuck', input: '{}' }],
          finishReason: { unified: 'tool-calls', raw: undefined },
          usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
          warnings: [],
        }),
      });
      const stuck = tool({ inputSchema: z.object({}), execute: () => ${never} });

      export default defineEval({
        name: 'hang',
        cases: [{ id: 'waits', input: '', expected: {} }],
        task: () => runAgent({ model, prompt: 'Go', tools: { stuck }, timeout: 100 }),
        scorers: [finished],
      });`,
  });

  const { status, output } = cliIn(root, 'run', '--gate');
  expect(status).toBe(1);
  expect(output).toContain('Timed out after 0 steps');
});

it('replays, refuses to overwrite the sheet, and reports on the labels', () => {
  const directory = join(mkdtempSync(join(tmpdir(), 'replay-')), 'run');
  const replay = ['replay', 'triage/triage', '--model', 'demo/wobbly', '--out-dir', directory];
  const sheet = join(directory, 'to-label.csv');

  expect(cliIn(TRIAGE, ...replay)).toMatchObject({ status: 0 });
  expect(cliIn(TRIAGE, ...replay)).toMatchObject({ status: 2 });
  expect(cliIn(TRIAGE, 'report', sheet).output).toContain('has a "human" label yet');

  writeFileSync(sheet, readFileSync(sheet, 'utf8').replace(/,,\n/, ',urgent,\n'));
  const { status, output } = cliIn(TRIAGE, 'report', sheet);
  expect(status).toBe(0);
  expect(output).toContain('1 labelled rows');
  expect(output).toContain('← current');
});
