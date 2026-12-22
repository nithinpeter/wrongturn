# wrongturn

Offline evals for LLM agents: run the production harness, record the trajectory, score it with checks that say why.

```ts
import { defineEval } from 'wrongturn';
import { runAgent } from 'wrongturn/ai-sdk';
import { traceScorers } from 'wrongturn/scorers';

export default defineEval({
  name: 'support',
  cases: CASES,
  task: (input, { modelId }) =>
    runAgent({ ...buildHarness(modelId), prompt: input.message }),
  scorers: [...traceScorers],
});
```

```bash
pnpm exec wrongturn run support --runs 3
```

The guide is in [`docs/`](../../docs/index.mdx).
