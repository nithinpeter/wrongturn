/** The built CLI, over the examples on their scripted models and over small projects written here. */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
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

// Without what GitHub sets when these tests run there, which describes this repository and not the small ones.
const HERE = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => name !== 'CI' && !name.startsWith('GITHUB_')),
);

function cliIn(cwd: string, ...args: string[]) {
  return cliWith({}, cwd, ...args);
}

function cliWith(env: Record<string, string>, cwd: string, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync('node', [BIN, ...args], {
    cwd,
    env: { ...HERE, OPENROUTER_API_KEY: '', WRONGTURN_URL: '', WRONGTURN_API_KEY: '', ...env },
    encoding: 'utf8',
    timeout: 20_000,
  });
  return { status, output: stdout + stderr };
}

/** Over an example, leaving no history behind in it. */
const cli = (...args: string[]) => cliIn(SUPPORT, ...args, '--no-save');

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

const historyOf = (root: string) => {
  const directory = join(root, '.wrongturn/runs');
  return existsSync(directory) ? readdirSync(directory).map((name) => join(directory, name)) : [];
};

it('keeps every run, out of git, in a form --compare reads', () => {
  const root = project({ 'a.eval.ts': evalNamed('a'), 'b.eval.ts': evalNamed('b') });
  const git = (...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' });
  git('init', '-b', 'trunk');
  git('add', 'evals', 'package.json');
  git('commit', '-m', 'first');

  expect(cliIn(root, 'run', '--case', 'one').output).toContain('Saved to .wrongturn/runs/');
  cliIn(root, 'run');

  const [first, second] = historyOf(root);
  expect(historyOf(root)).toHaveLength(2);
  const saved = JSON.parse(readFileSync(first!, 'utf8'));
  expect(saved).toMatchObject({
    args: ['--case', 'one'],
    git: { branch: 'trunk', commit: git('rev-parse', 'HEAD').stdout.trim() },
    results: [{ name: 'a' }, { name: 'b' }],
  });
  expect(first).toContain(saved.id);
  expect(git('status', '--porcelain').stdout).not.toContain('.wrongturn');
  expect(cliIn(root, 'run', '--compare', second!).output).toContain('a, compared with');
});

it('keeps nothing when told not to, by the flag or the config', () => {
  const root = project({ 'a.eval.ts': evalNamed('a') });
  expect(cliIn(root, 'run', '--no-save').output).not.toContain('Saved to');
  writeFileSync(join(root, 'wrongturn.config.ts'), 'export default { save: false };');
  cliIn(root, 'run');
  expect(existsSync(join(root, '.wrongturn'))).toBe(false);
});

it('finishes the run and the gate when the history cannot be written', () => {
  const root = project({ 'a.eval.ts': evalNamed('a') });
  writeFileSync(join(root, '.wrongturn'), 'a file, not a directory');
  const { status, output } = cliIn(root, 'run', '--gate');
  expect(status).toBe(0);
  expect(output).toContain('Could not save the run');
});

it('finishes the run and the gate when the server does not answer, and says how to send it later', () => {
  const root = project({ 'a.eval.ts': evalNamed('a') });
  // Nothing listens on port 1.
  const server = { WRONGTURN_URL: 'http://127.0.0.1:1', WRONGTURN_API_KEY: 'wt_x' };
  const { status, output } = cliWith(server, root, 'run', '--gate');
  expect(status).toBe(0);
  expect(output).toContain('Could not send the run');
  expect(output).toContain('Try again with: wrongturn send .wrongturn/runs/');
  expect(cliWith(server, root, 'run', '--local').output).not.toContain('Could not send');
});

it('saves the pull request a run is for, and its own commit rather than the merge', () => {
  const root = project({ 'a.eval.ts': evalNamed('a') });
  for (const args of [['init'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'x']]) {
    spawnSync('git', args, { cwd: root });
  }
  writeFileSync(join(root, 'event.json'), JSON.stringify({ pull_request: { number: 7, head: { sha: 'abc123' } } }));
  const github = {
    CI: 'true',
    GITHUB_ACTOR: 'maya',
    GITHUB_EVENT_PATH: join(root, 'event.json'),
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: 'acme/shop',
    GITHUB_RUN_ID: '42',
  };
  cliWith(github, root, 'run');
  expect(JSON.parse(readFileSync(historyOf(root)[0]!, 'utf8'))).toMatchObject({
    by: 'maya',
    ci: true,
    pr: 7,
    job: 'https://github.com/acme/shop/actions/runs/42',
    git: { commit: 'abc123' },
  });
});

it('prints one line for each run that cannot be sent', () => {
  const root = project({ 'a.eval.ts': evalNamed('a') });
  cliIn(root, 'run', '--out', 'run.json');
  const { status, output } = cliWith({ WRONGTURN_URL: 'http://127.0.0.1:1', WRONGTURN_API_KEY: 'wt_x' }, root, 'send', 'run.json');
  expect(status).toBe(1);
  expect(output).toContain('run.json: ');
  expect(output).not.toContain('    at ');
});

it('says so when only half of the server is set', () => {
  const root = project({ 'a.eval.ts': evalNamed('a') });
  expect(cliWith({ WRONGTURN_URL: 'http://127.0.0.1:1' }, root, 'run')).toMatchObject({ status: 2 });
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
  [['run', '--compare', 'package.json'], 'package.json is not a run saved by this version'],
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

it('fails when a check fell since the last run by more than chance explains', () => {
  const root = project({
    'a.eval.ts': `
      import { check, defineEval, fraction } from 'wrongturn';
      export default defineEval({
        name: 'a', cases: [{ id: 'one', input: 1, expected: {} }, { id: 'two', input: 1, expected: {} }], task: async () => 0,
        scorers: [check('Share', () => fraction(Number(process.env.SHARE), 10, 'some'))],
      });`,
  });
  const withShare = (share: string, ...flags: string[]) => cliWith({ SHARE: share }, root, 'run', ...flags);
  expect(withShare('10', '--compare', 'last')).toMatchObject({ status: 2 });
  withShare('10', '--runs', '5');
  // Neither covers what is being run, so neither is "last".
  withShare('0', '--case', 'one');
  withShare('0', '--model', 'other');

  const flags = ['--no-save', '--compare', 'last', '--no-worse'];
  expect(withShare('10', ...flags, '--runs', '5')).toMatchObject({ status: 0 });
  const worse = withShare('0', ...flags, '--runs', '5', '--markdown', 'report.md');
  expect(worse.status).toBe(1);
  expect(worse.output).toContain('a / Share: 100% → 0%');
  expect(readFileSync(join(root, 'report.md'), 'utf8')).toContain('- **one** / Share: 100% → 0%. 5 of 5 fell short. `some`');

  expect(withShare('0', '--no-worse')).toMatchObject({ status: 2 });
});

it('says when there are too few repeats to tell', () => {
  const root = project({ 'a.eval.ts': evalNamed('a') });
  cliIn(root, 'run');
  expect(cliIn(root, 'run', '--compare', 'last', '--no-worse').output).toContain('too few repeats');
});

it('compares a filtered run with the last one that has its cases', () => {
  const root = project({ 'a.eval.ts': evalNamed('a') });
  cliIn(root, 'run', '--case', 'one');
  expect(cliIn(root, 'run', '--case', 'one', '--compare', 'last')).toMatchObject({ status: 0 });
  expect(cliIn(root, 'run', '--case', 'even', '--compare', 'last')).toMatchObject({ status: 2 });
});

it('does not let a case or an eval disappear', () => {
  const both = { 'a.eval.ts': evalNamed('a'), 'b.eval.ts': evalNamed('b') };
  const root = project(both);
  cliIn(root, 'run', '--runs', '5', '--out', 'all.json');
  rmSync(join(root, 'evals/b.eval.ts'));
  writeFileSync(join(root, 'evals/a.eval.ts'), evalNamed('a').replace(/id: 'one'/, "id: 'renamed'"));

  const flags = ['--runs', '5', '--compare', 'all.json', '--no-worse', '--markdown', 'report.md'];
  const gone = cliIn(root, 'run', ...flags);
  expect(gone.status).toBe(1);
  expect(gone.output).toContain('a / one: was in the saved run');
  expect(gone.output).toContain('b: was in the saved run');
  expect(readFileSync(join(root, 'report.md'), 'utf8')).toMatch(/not now:\*\* b[\s\S]*not now:\*\* one/);
  expect(cliIn(root, 'run', ...flags, '--allow-removed').status).toBe(0);
  // Asked for a part, so the rest is not missing.
  expect(cliIn(root, 'run', 'a', ...flags, '--case', 'even').status).toBe(0);
});

it('falls back on another baseline when the server is down', () => {
  const root = project({ 'a.eval.ts': evalNamed('a') });
  cliIn(root, 'run', '--out', 'base.json');
  const down = { WRONGTURN_URL: 'http://127.0.0.1:9', WRONGTURN_API_KEY: 'k' };
  const alone = cliWith(down, root, 'run', '--compare', 'server:main');
  expect(alone).toMatchObject({ status: 2 });
  expect(alone.output).toContain('http://127.0.0.1:9 did not answer');
  const both = cliWith(down, root, 'run', '--compare', 'server:main', '--compare', 'base.json');
  expect(both).toMatchObject({ status: 0 });
  expect(both.output).toContain('Trying base.json');
});

it('explains itself after a command too', () => {
  const { status, output } = cliIn(SUPPORT, 'run', '--help');
  expect(status).toBe(0);
  expect(output).toContain('--no-worse');
});

it('takes several filters', () => {
  const root = project({ 'a.eval.ts': evalNamed('a') });
  expect(cliIn(root, 'run', '--case', 'one', '--case', 'even').output).toContain('a: 2 cases');
});

it('prints and sends although the eval silences the console and stubs fetch', () => {
  const stubs = `console.log = () => {}; console.error = () => {};
    globalThis.fetch = () => { throw new Error('not stubbed'); };`;
  const root = project({ 'a.eval.ts': stubs + evalNamed('a') });
  const { output } = cliWith({ WRONGTURN_URL: 'http://127.0.0.1:1', WRONGTURN_API_KEY: 'wt_x' }, root, 'run');
  expect(output).toContain('a: 2 cases');
  expect(output).toContain('Could not send the run');
  expect(output).not.toContain('not stubbed');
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

it('records a turn of a conversation, redacted, and never over a file that is there', () => {
  const root = project({});
  writeFileSync(join(root, 'wrongturn.config.ts'), "export default { redact: (text) => text.replaceAll('maya@example.com', '[email]') };");
  const conversation = [
    { role: 'user', content: 'I am maya@example.com' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'a', function: { name: 'find', arguments: '{"email":"maya@example.com"}' } }] },
    { role: 'tool', tool_call_id: 'a', content: 'maya@example.com has 2 orders' },
    { role: 'assistant', content: 'Hello maya@example.com' },
  ];
  writeFileSync(join(root, 'messages.json'), JSON.stringify(conversation));
  const { status, output } = cliIn(root, 'record', 'messages.json', '--out', 'evals/recordings/hello.json');
  expect(output).toContain('1 message(s), then find');
  expect(status).toBe(0);
  const text = readFileSync(join(root, 'evals/recordings/hello.json'), 'utf8');
  expect(text).not.toContain('maya@');
  expect(JSON.parse(text)).toMatchObject({ calls: [{ name: 'find', input: { email: '[email]' }, output: '[email] has 2 orders' }] });

  expect(cliIn(root, 'record', 'messages.json', '--out', 'evals/recordings/hello.json')).toMatchObject({ status: 2 });
  expect(cliIn(root, 'record', 'messages.json')).toMatchObject({ status: 2 });
  expect(cliIn(root, 'record', 'messages.json', '--turn', '2', '--out', 'x.json').output).toContain('There is no turn 2');
});

it('fails when nothing ran, never compares with that, and says in the report when it could not start', () => {
  const root = project({ 'a.eval.ts': evalNamed('a') });
  const good = cliIn(root, 'run');
  expect(good.status).toBe(0);
  expect(cliWith({ BREAK: '1' }, root, 'run')).toMatchObject({ status: 1 });
  const [first] = historyOf(root);
  expect(cliIn(root, 'run', '--compare', 'last').output).toContain(JSON.parse(readFileSync(first!, 'utf8')).id);

  writeFileSync(join(root, 'evals/a.eval.ts'), 'export default 5;');
  expect(cliIn(root, 'run', '--markdown', 'report.md')).toMatchObject({ status: 2 });
  expect(readFileSync(join(root, 'report.md'), 'utf8')).toContain('did not run');
});
