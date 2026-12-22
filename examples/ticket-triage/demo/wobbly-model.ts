/**
 * Stands in for a model without a key: scores a ticket by keyword, then moves
 * the score a little at random, so borderline tickets flip between runs the
 * way they do on a real model.
 */
import type { LanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

const SIGNALS: [RegExp, number][] = [
  [/\bdown\b|offline|500 error|not loading/i, 0.8],
  [/charged (?:me )?(twice|three times)|wrong amount/i, 0.65],
  [/leaked|exposed|someone else's/i, 0.85],
  [/today|tonight|in an hour/i, 0.55],
  [/slow/i, 0.45],
];
const WOBBLE = 0.1;

export function wobblyModel(): LanguageModel {
  return new MockLanguageModelV4({
    provider: 'demo',
    modelId: 'demo/wobbly',
    doGenerate: async ({ prompt }) => {
      const text = JSON.stringify(prompt.filter(({ role }) => role === 'user'));
      const found = SIGNALS.filter(([pattern]) => pattern.test(text)).map(([, score]) => score);
      const shouting = /[A-Z]{4,} [A-Z]{4,}/.test(text) ? 0.15 : 0;
      const wobble = (Math.random() * 2 - 1) * WOBBLE;
      const urgency = Math.min(1, Math.max(0, Math.max(0.15, ...found) + shouting + wobble));

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ reason: `matched ${found.length} signals`, urgency }),
          },
        ],
        finishReason: { unified: 'stop', raw: undefined },
        usage: {
          inputTokens: { total: 200, noCache: 200, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 20, text: 20, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
}
