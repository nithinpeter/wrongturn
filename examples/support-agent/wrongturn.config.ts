import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { defineConfig } from 'wrongturn';
import { createJudge } from 'wrongturn/ai-sdk';

import { apiKey } from './models.js';

/** Another family than the agent's model, so the judge never rules on its own work. */
const JUDGE_MODEL = 'anthropic/claude-sonnet-5.6';

export default defineConfig({
  judge: (modelId = JUDGE_MODEL) =>
    apiKey ? createJudge({ model: createOpenRouter({ apiKey }).chat(modelId), modelId }) : undefined,
});
