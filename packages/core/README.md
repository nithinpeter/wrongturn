# wrongturn

Offline evals for LLM agents: run the production harness, record the trajectory, score it with checks that say why.

```bash
npm install --save-dev wrongturn
```

Needs Node 22.18+. The `wrongturn/ai-sdk` entry point also needs `ai` 7 and `zod` 4.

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
npx wrongturn run support --runs 3
```

[Docs](https://peternith.in/projects/wrongturn/docs/) · [Examples](https://github.com/nithinpeter/wrongturn/tree/main/examples)
