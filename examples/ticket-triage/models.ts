import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type { LanguageModel } from 'ai';

import { wobblyModel } from './demo/wobbly-model.js';
import { DEFAULT_MODEL } from './src/triage.js';

/** Any OpenRouter id, or `demo/wobbly`, which needs no key. */
export function modelFor(modelId = DEFAULT_MODEL): LanguageModel {
  if (modelId === 'demo/wobbly') return wobblyModel();

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error('Set OPENROUTER_API_KEY in .env, or use --model demo/wobbly, which needs no key');
  }
  return createOpenRouter({ apiKey }).chat(modelId);
}
