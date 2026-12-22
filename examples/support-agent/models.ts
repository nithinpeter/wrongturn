import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type { LanguageModel } from 'ai';

import { carefulModel, carelessModel } from './demo/scripted-models.js';
import { DEFAULT_MODEL } from './src/harness.js';

export const apiKey = process.env.OPENROUTER_API_KEY || undefined;

/** Any OpenRouter id, or `demo/careful` and `demo/careless`, which need no key. */
export function modelFor(modelId = DEFAULT_MODEL): LanguageModel {
  if (modelId === 'demo/careful') return carefulModel();
  if (modelId === 'demo/careless') return carelessModel();
  if (!apiKey) {
    throw new Error('Set OPENROUTER_API_KEY in .env, or use --model demo/careful, which needs no key');
  }
  return createOpenRouter({ apiKey }).chat(modelId);
}
