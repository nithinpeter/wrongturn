import { expect, it } from 'vitest';
import { z } from 'zod';

import { consoleReporter } from '../src/console.js';
import { check, defineEval, fail, fraction, judged, pass } from '../src/define.js';
import { redacted } from '../src/redact.js';
import { runEval } from '../src/runner.js';
import { gateFailures, summarise } from '../src/summary.js';
import type { Judge } from '../src/types.js';

const JUDGE: Judge = {
  modelId: 'acme/judge',
  ask: () => Promise.reject(new Error('cut off mid-JSON')),
  passFail: async () => pass('fine'),
};

const named = (...ids: string[]) => ids.map((id) => ({ id, input: id, expected: undefined }));

it('runs repeats of a case one after another, and different cases together', async () => {
  const running = new Set<string>();
  let together = 0;

  const result = await runEval(
    defineEval({
      name: 'repeats',
      cases: named('a', 'b', 'c'),
      task: async (id) => {
        expect(running.has(id)).toBe(false);
        running.add(id);
        together = Math.max(together, running.size);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running.delete(id);
        return id;
      },
      scorers: [],
      runs: 3,
    })
  );

  expect(result.cases.map((one) => one.runs.length)).toEqual([3, 3, 3]);
  expect(together).toBe(3);
});

it('reports a case that flips between repeats', async () => {
  const result = await runEval(
    defineEval({
      name: 'flips',
      cases: named('steady', 'borderline'),
      task: async (id, { run }) => id === 'steady' || run === 0,
      scorers: [check('Holds', ({ output }) => (output ? pass('held') : fail('did not')))],
      runs: 4,
    })
  );

  expect(summarise(result.cases).flips).toEqual([
    { caseId: 'borderline', scorer: 'Holds', kind: 'check', passed: 1, runs: 4 },
  ]);
});

it('scores 0 when a check throws, and leaves out a judge that cannot answer', async () => {
  const result = await runEval(
    defineEval({
      name: 'broken',
      cases: named('a'),
      task: async () => 'reply',
      scorers: [
        check('Throws', () => {
          throw new Error('oops');
        }),
        judged('Judged', async ({ judge }) => judge.ask('?', z.object({ score: z.number(), reason: z.string() }))),
      ],
    }),
    { judge: JUDGE }
  );

  expect(result.cases[0]!.runs[0]!.scores).toEqual([
    { name: 'Throws', kind: 'check', score: 0, reason: 'scorer threw: oops' },
  ]);
  expect(result.cases[0]!.runs[0]!.unjudged).toEqual([{ name: 'Judged', reason: 'cut off mid-JSON' }]);

  const { scorers, unjudged } = summarise(result.cases);
  expect(scorers.map(({ name }) => name)).toEqual(['Throws']);
  expect(unjudged).toEqual([{ caseId: 'a', run: 0, scorer: 'Judged', reason: 'cut off mid-JSON' }]);

  const lines: string[] = [];
  const reporter = consoleReporter((line) => lines.push(line));
  await reporter.onRun?.('broken', result.cases[0]!, result.cases[0]!.runs[0]!);
  await reporter.onEval?.(result);
  expect(lines).toContain('  ? a / Judged: could not judge: cut off mid-JSON');
  expect(lines).toContain('  ? Judged could not judge 1 of 1 runs, which are not in its score');
});

it('leaves judge scorers out, and says so, without a judge', async () => {
  const result = await runEval(
    defineEval({
      name: 'unjudged',
      cases: named('a'),
      task: async () => 'reply',
      scorers: [judged('Judged', ({ judge }) => judge.passFail('?'))],
    })
  );

  expect(result.cases[0]!.runs[0]!.scores).toEqual([]);
  expect(result.skippedJudges).toEqual(['Judged']);
});

it('warns when the judge is of the family it judges', async () => {
  const spec = (modelId: string) =>
    defineEval({
      name: 'family',
      cases: named('a'),
      task: async () => 'reply',
      trace: () => ({ steps: 1, tools: [], modelId }),
      scorers: [judged('Judged', ({ judge }) => judge.passFail('?'))],
    });

  expect((await runEval(spec('acme/agent'), { judge: JUDGE })).warnings).toHaveLength(1);
  expect((await runEval(spec('other/agent'), { judge: JUDGE })).warnings).toEqual([]);
});

it('refuses a spec that would run nothing, or mix up its results', () => {
  const spec = { name: 'bad', cases: named('a'), task: async () => 0, scorers: [] };
  const twins = [check('Same', () => pass('')), judged('Same', () => pass(''))];

  expect(() => defineEval({ ...spec, cases: [] })).toThrow('has no cases');
  expect(() => defineEval({ ...spec, cases: named('a', 'a') })).toThrow('two cases are called "a"');
  expect(() => defineEval({ ...spec, scorers: twins })).toThrow('two scorers are called "Same"');
  expect(() => defineEval({ ...spec, runs: NaN })).toThrow('runs must be a whole number');
  expect(() => defineEval({ ...spec, concurrency: 0 })).toThrow('concurrency must be a whole number');
});

it.each([
  ['NaN', { score: 0 / 0, reason: 'none seen' }],
  ['a score above 1', fraction(4, 2, 'four of two')],
  ['a score below 0', { score: -1, reason: '' }],
  ['undefined', undefined as never],
])('scores 0 when a check gives %s', async (_what, value) => {
  const result = await runEval(
    defineEval({
      name: 'invalid',
      cases: named('a'),
      task: async () => 0,
      scorers: [check('Odd', () => value)],
    })
  );

  expect(result.cases[0]!.runs[0]!.scores).toMatchObject([
    { score: 0, reason: expect.stringContaining('gave no score from 0 to 1') },
  ]);
  expect(gateFailures([result], 1)).toHaveLength(1);
});

it('fails a run whose trace throws, and finishes the others', async () => {
  const result = await runEval(
    defineEval({
      name: 'traces',
      cases: named('a', 'b'),
      task: async (id) => id,
      trace: (id) => {
        if (id === 'a') throw new Error('no turns');
        return { steps: 1, tools: [] };
      },
      scorers: [],
    })
  );

  expect(result.cases.map(({ runs }) => runs[0]!.error)).toEqual(['trace: no turns', undefined]);
});

it('keeps the results when reporters fail', async () => {
  const result = await runEval(
    defineEval({ name: 'reported', cases: named('a', 'b'), task: async () => 0, scorers: [] }),
    {
      reporters: [
        {
          onRun: async () => {
            throw new Error('offline');
          },
          onEval: () => {
            throw new Error('still offline');
          },
        },
      ],
    }
  );

  expect(result.cases).toHaveLength(2);
  expect(result.reporterErrors).toEqual(['offline', 'still offline']);
});

it('gates on checks and errors, never on judges, and never passes an empty run', async () => {
  const result = await runEval(
    defineEval({
      name: 'gate',
      cases: named('good', 'crash'),
      task: async (id) => {
        if (id === 'crash') throw new Error('no such tool');
        return id;
      },
      scorers: [
        check('Half', () => fraction(1, 2, 'one of two')),
        judged('Judged', () => fail('no')),
      ],
    }),
    { judge: JUDGE }
  );

  expect(gateFailures([result], 1)).toEqual([
    'gate / crash: no such tool',
    'gate / Half: 50%, needs 100%',
  ]);
  expect(gateFailures([result], 0.5)).toEqual(['gate / crash: no such tool']);
  expect(gateFailures([], 1)).toEqual(['no case ran']);
});

it('fails a gate in which no check scored, and forgives rounding', async () => {
  const run = (scorers: Parameters<typeof defineEval<string, number, undefined>>[0]['scorers']) =>
    runEval(defineEval({ name: 'gate', cases: named('a'), task: async () => 0, scorers, runs: 3 }), {
      judge: JUDGE,
    });

  const judgedOnly = await run([judged('Judged', () => pass('')), check('Skips', () => null)]);
  expect(gateFailures([judgedOnly], 1)).toEqual(['gate: no check scored anything']);

  const atTheMinimum = await run([check('Most', () => fraction(7, 10, ''))]);
  expect(gateFailures([atTheMinimum], 0.7)).toEqual([]);
});

it('tells the task which case and repeat it is running', async () => {
  const seen: unknown[] = [];
  await runEval(
    defineEval({
      name: 'context',
      cases: [{ id: 'one', input: 1, expected: {} }],
      task: async (_input, context) => seen.push(context),
      scorers: [],
    }),
    { modelId: 'scripted', runs: 2 }
  );
  expect(seen).toEqual([
    { caseId: 'one', modelId: 'scripted', run: 0 },
    { caseId: 'one', modelId: 'scripted', run: 1 },
  ]);
});

it('keeps what the agent did before the task threw', async () => {
  const trace = { toolCalls: [{ id: '1', step: 1, name: 'lookUp', input: {}, output: 'none' }], text: '', steps: 1, finishReason: null, timedOut: false };
  const result = await runEval(
    defineEval({
      name: 'refuses',
      cases: [{ id: 'a', input: '', expected: undefined }],
      task: () => {
        throw Object.assign(new Error('guard refused'), { trace });
      },
      scorers: [check('Any', () => pass('yes'))],
    })
  );
  expect(result.cases[0]!.runs[0]).toMatchObject({ error: 'guard refused', scores: [], trace: { tools: ['lookUp'] } });
});

it('redacts every text after scoring, and before a reporter sees it', async () => {
  const seen: unknown[] = [];
  const result = await runEval(
    defineEval({
      name: 'private',
      cases: [{ id: 'a', input: { mail: 'maya@acme.com' }, expected: ['maya@acme.com'] }],
      task: async (input: { mail: string }) => ({
        toolCalls: [{ id: '1', step: 1, name: 'send', input, output: { [input.mail]: 4111111111111111 } }],
        text: `Sent to ${input.mail}`, steps: 1, finishReason: 'stop', timedOut: false,
      }),
      scorers: [check<{ mail: string }, { text: string }>('Sent', ({ output }) => (output.text.includes('maya@acme.com') ? pass(`to maya@acme.com`) : pass('lost')))],
    }),
    { redact: (text) => text.replaceAll('maya@acme.com', '[mail]').replace('4111111111111111', '[card]'), reporters: [{ onRun: (...args) => void seen.push(structuredClone(args)) }] }
  );
  expect(result.cases[0]!.runs[0]!.scores[0]!.reason).toBe('to [mail]');
  expect(JSON.stringify([result, seen])).not.toMatch(/maya@acme.com|4111/);
  expect(JSON.stringify(result)).toContain('Sent to [mail]');
});

it('adds up what the runs cost, and only for models with a price', async () => {
  const run = (modelId: string) =>
    runEval(
      defineEval({
        name: 'priced', cases: named('a', 'b'), scorers: [],
        task: async () => ({
          toolCalls: [], text: '', steps: 1, finishReason: 'stop', timedOut: false, modelId,
          usage: { inputTokens: 1_000_000, cachedInputTokens: 500_000, outputTokens: 100_000 },
        }),
      }),
      { prices: { 'acme/one': { input: 2, cachedInput: 1, output: 10 } } }
    );
  const { cost, mean } = summarise((await run('acme/one')).cases);
  expect([cost, mean.cost]).toEqual([5, 2.5]);
  expect(summarise((await run('acme/two')).cases).cost).toBeUndefined();
});

it('says once that every run failed', async () => {
  const result = await runEval(defineEval({ name: 'down', cases: named('a', 'b'), task: () => Promise.reject(new Error('overloaded')), scorers: [], runs: 5 }));
  expect(gateFailures([result], 1)).toEqual(['down: all 10 runs failed. overloaded']);
});

it('loses nothing when two field names are redacted to the same', () => {
  const hide = (text: string) => text.replace(/\S+@\S+/, '[email]');
  expect(redacted({ 'a@x.com': 1, 'b@x.com': 2, __proto__x: 3 }, hide)).toEqual({ '[email]': 1, '[email] (2)': 2, __proto__x: 3 });
});
