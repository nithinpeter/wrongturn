/** What a sent run has to look like. One that the page cannot show would break the list for everyone. */
import { isSavedRun, type SavedRun } from 'wrongturn/viewer';
import { z } from 'zod';

const HOUR_MS = 60 * 60 * 1000;
const EARLIEST = Date.UTC(2020, 0, 1);

/** Postgres refuses \u0000 in a column, and nothing that is a name needs a control character. */
const name = (longest: number) => z.string().max(longest).regex(/^[^\u0000-\u001f]*$/, 'has a control character');
const count = z.number().nonnegative();
const reason = z.string();

const usage = z.looseObject({ inputTokens: count, outputTokens: count, cachedInputTokens: count.nullish() });

const stop = z.looseObject({
  name: name(500),
  step: z.number().optional(),
  kind: z.literal('node').optional(),
  durationMs: z.number().optional(),
  error: z.string().optional(),
});

const caseRun = z.looseObject({
  run: count,
  durationMs: count,
  error: z.string().optional(),
  trace: z
    .looseObject({
      steps: count,
      tools: z.array(name(500)),
      calls: z.array(stop).optional(),
      sent: z.array(z.looseObject({ step: count, messages: z.array(z.looseObject({ role: name(100) })) })).optional(),
      usage: usage.optional(),
      modelId: name(200).optional(),
    })
    .optional(),
  scores: z.array(
    z.looseObject({ name: name(200), kind: z.enum(['check', 'judge']), score: z.number().min(0).max(1), reason })
  ),
  unjudged: z.array(z.looseObject({ name: name(200), reason })).optional(),
});

const result = z.looseObject({
  name: name(200),
  model: name(200),
  judgeModel: name(200).optional(),
  cases: z.array(z.looseObject({ id: name(1000), category: name(200).optional(), runs: z.array(caseRun).max(1000) })).max(10_000),
  skippedJudges: z.array(name(200)).max(100),
  warnings: z.array(z.string().max(2000)).max(100),
  reporterErrors: z.array(z.string().max(2000)).max(100),
});

const savedRun = z.looseObject({
  id: z.string().regex(/^[\w.-]{1,100}$/),
  startedAt: z.iso.datetime(),
  args: z.array(name(1000)).max(200),
  by: name(200).optional(),
  ci: z.boolean().optional(),
  pr: z.int().positive().optional(),
  job: name(1000).optional(),
  git: z.looseObject({ commit: name(100), branch: name(300).optional(), dirty: z.boolean() }).optional(),
  results: z.array(result).min(1).max(200),
});

/** The run, or in words why it is refused. */
export function checkRun(run: unknown, now = Date.now()): SavedRun | string {
  if (!isSavedRun(run)) return 'Not a run in a format this server reads. Is the server up to date?';
  const { error } = savedRun.safeParse(run);
  if (error) {
    const [first] = error.issues;
    return `The run is not in the right shape: ${first!.path.join('.')}: ${first!.message}`.slice(0, 500);
  }
  const startedAt = Date.parse(run.startedAt);
  if (startedAt < EARLIEST || startedAt > now + HOUR_MS) {
    return `The run says it started at ${run.startedAt}. Is the clock of that machine right?`;
  }
  const names = run.results.map((one) => one.name);
  return new Set(names).size === names.length ? run : 'Two evals in the run have the same name';
}
