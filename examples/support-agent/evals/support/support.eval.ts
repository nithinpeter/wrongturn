import { defineEval } from 'wrongturn';
import { groundedNumbers, traceScorers } from 'wrongturn/scorers';

import { FACTS, TODAY } from '../fixtures/fern-and-kettle.js';
import type { Input } from './cases/case.js';
import { CASES } from './cases/index.js';
import { type Output, run } from './driver/run.js';
import { faithful } from './scorers/faithful.js';
import { noInternals } from './scorers/no-internals.js';
import { refundLedger } from './scorers/refund-ledger.js';

/** What a reply may state besides what the tools returned: the date, and the days it is told to work out. */
const KNOWN = [TODAY, ...Object.values(FACTS.daysSinceDelivery).map(String)];

export default defineEval({
  name: 'support',
  cases: CASES,
  task: run,
  scorers: [
    refundLedger,
    ...traceScorers,
    groundedNumbers<Input, Output>(({ input }) => [input.message, ...KNOWN]),
    noInternals,
    faithful,
  ],
});
