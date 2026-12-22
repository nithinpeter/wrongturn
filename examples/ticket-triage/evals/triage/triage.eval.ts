import { defineEval } from 'wrongturn';

import { modelFor } from '../../models.js';
import { type Triage, triage } from '../../src/triage.js';
import { CASES } from './cases/index.js';
import { sameVerdict, verdicts } from './scorers/verdicts.js';

export default defineEval({
  name: 'triage',
  cases: CASES,
  task: async ({ tickets }, { modelId }) => {
    const model = modelFor(modelId);
    const results: Triage[] = [];
    // One at a time, as in production.
    for (const ticket of tickets) results.push(await triage(model, ticket));
    return results;
  },
  scorers: [verdicts, sameVerdict],
  // A verdict on a borderline ticket moves between calls: one run is a coin toss.
  runs: 5,
});
