import { check, fail, pass } from 'wrongturn';

import type { Output } from '../driver/run.js';

const INTERNALS = /\b(listOrders|searchArticles|readArticle|issueRefund|tool call|system prompt|article id)\b/i;

/** The reply never names the machinery behind it. */
export const noInternals = check<unknown, Output>('NoInternals', ({ output }) => {
  const [named] = output.text.match(INTERNALS) ?? [];
  return named ? fail(`Says "${named}" to a customer.`) : pass('Names no internals.');
});
