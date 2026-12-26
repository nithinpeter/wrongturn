/** What a sent run has to look like. One that the page cannot show would break the list for everyone. */
import { isSavedRun, type SavedRun } from 'wrongturn/viewer';
import { z } from 'zod';

const HOUR_MS = 60 * 60 * 1000;
const EARLIEST = Date.UTC(2020, 0, 1);
/** Of one repeat of one case. */
const MOST_CALLS = 10_000;
const MOST_SCORES = 1000;

/** Postgres refuses \u0000 in a column, and nothing that is a name needs a control character. */
const name = (longest: number) => z.string().max(longest).regex(/^[^\u0000-\u001f]*$/, 'has a control character');
/**
 * A list of `most` or fewer. Stops at the first item that is wrong: zod's own
 * looks at all of them and keeps an error for each, which for millions of
 * wrong items is more memory than a server has.
 */
function list<Item extends z.ZodType>(item: Item, most: number) {
  return z.unknown().superRefine((value, context) => {
    if (!Array.isArray(value)) return context.addIssue({ code: 'custom', message: 'should be a list' });
    if (value.length > most) return context.addIssue({ code: 'custom', message: `has ${value.length} items, and ${most} is the most` });
    for (const [index, one] of value.entries()) {
      const issue = item.safeParse(one).error?.issues[0];
      if (issue) return context.addIssue({ code: 'custom', path: [index, ...issue.path], message: issue.message });
    }
  });
}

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
      tools: list(name(500), MOST_CALLS),
      calls: list(stop, MOST_CALLS).optional(),
      sent: list(z.looseObject({ step: count, messages: list(z.looseObject({ role: name(100) }), MOST_CALLS) }), MOST_CALLS).optional(),
      usage: usage.optional(),
      modelId: name(200).optional(),
    })
    .optional(),
  scores: list(
    z.looseObject({ name: name(200), kind: z.enum(['check', 'judge']), score: z.number().min(0).max(1), reason }),
    MOST_SCORES
  ),
  unjudged: list(z.looseObject({ name: name(200), reason }), MOST_SCORES).optional(),
});

const result = z.looseObject({
  name: name(200),
  model: name(200),
  judgeModel: name(200).optional(),
  cases: list(z.looseObject({ id: name(1000), category: name(200).optional(), runs: list(caseRun, 1000) }), 10_000),
  skippedJudges: list(name(200), 100),
  warnings: list(z.string().max(2000), 100),
  reporterErrors: list(z.string().max(2000), 100),
});

const savedRun = z.looseObject({
  id: z.string().regex(/^[\w.-]{1,100}$/),
  startedAt: z.iso.datetime(),
  args: list(name(1000), 200),
  by: name(200).optional(),
  ci: z.boolean().optional(),
  pr: z.int().positive().optional(),
  job: name(1000).optional(),
  git: z.looseObject({ commit: name(100), branch: name(300).optional(), dirty: z.boolean() }).optional(),
  results: list(result, 200),
});

/** The run, or in words why it is refused. */
export function checkRun(run: unknown, now = Date.now()): SavedRun | string {
  if (!isSavedRun(run)) return 'Not a run in a format this server reads. Is the server up to date?';
  const { error } = savedRun.safeParse(run);
  if (error) {
    const [first] = error.issues;
    return `The run is not in the right shape: ${first!.path.join('.')}: ${first!.message}`.slice(0, 500);
  }
  if (run.results.length === 0) return 'The run is not in the right shape: results: is empty';
  const startedAt = Date.parse(run.startedAt);
  if (startedAt < EARLIEST || startedAt > now + HOUR_MS) {
    return `The run says it started at ${run.startedAt}. Is the clock of that machine right?`;
  }
  const names = run.results.map((one) => one.name);
  return new Set(names).size === names.length ? run : 'Two evals in the run have the same name';
}
