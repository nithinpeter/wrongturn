/** Sends results to Braintrust as experiments. The eval itself never depends on it. */
import { init } from 'braintrust';

import { readable } from './readable.js';
import type { Reporter } from './types.js';

export interface BraintrustOptions {
  project: string;
}

export function braintrustReporter({ project }: BraintrustOptions): Reporter {
  return {
    async onEval(result) {
      const experiment = init({
        project,
        experiment: `${result.name}-${result.startedAt}`,
        metadata: { model: result.model, judgeModel: result.judgeModel, environment: 'eval' },
      });

      for (const { id, category, input, expected, runs } of result.cases) {
        const readableExpected =
          expected === undefined ? undefined : JSON.parse(JSON.stringify(expected, readable));

        for (const { run, output, error, scores, trace, durationMs } of runs) {
          experiment.log({
            input,
            output,
            expected: readableExpected,
            error,
            scores: Object.fromEntries(scores.map(({ name, score }) => [name, score])),
            metadata: {
              caseId: id,
              category,
              run,
              tools: trace?.tools,
              reasons: Object.fromEntries(scores.map(({ name, reason }) => [name, reason])),
            },
            metrics: {
              case_seconds: durationMs / 1000,
              steps: trace?.steps,
              prompt_tokens: trace?.usage?.inputTokens,
              completion_tokens: trace?.usage?.outputTokens,
            },
          });
        }
      }

      await experiment.flush();
    },
  };
}
