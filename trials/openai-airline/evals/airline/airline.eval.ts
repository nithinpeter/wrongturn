import { defineEval } from 'wrongturn';
import { groundedNumbers, traceScorers } from 'wrongturn/scorers';
import { type AirlineInput, CASES } from './cases.ts';
import { type AirlineRun, runAirline } from './driver.ts';
import { handsBack, looksUp, seatChange } from './scorers.ts';

/**
 * `--model scripted` plays each case's script and needs no API key. Without it,
 * the run calls the model production uses and needs OPENAI_API_KEY.
 */
export default defineEval({
  name: 'airline',
  cases: CASES,
  task: runAirline,
  scorers: [
    ...traceScorers,
    seatChange,
    looksUp,
    handsBack,
    // A figure is grounded if a tool returned it or the customer said it.
    groundedNumbers<AirlineInput, AirlineRun>(({ input }) => input.turns),
  ],
});
