import { check, fail, fraction, pass } from 'wrongturn';

import type { Triage } from '../../../src/triage.js';
import type { Expected, Input } from '../cases/case.js';

function describe({ urgent, urgency, reason }: Triage): string {
  return `${urgent ? 'urgent' : 'not urgent'} at ${urgency.toFixed(2)} (${reason})`;
}

/** Each ticket got the hand-written verdict. */
export const verdicts = check<Input, Triage[], Expected>('Verdicts', ({ output, expected }) => {
  const wrong = output.filter(({ urgent }) => urgent !== expected.urgent);
  return fraction(
    output.length - wrong.length,
    output.length,
    wrong.length > 0
      ? `Should be ${expected.urgent ? 'urgent' : 'not urgent'}: ${wrong.map(describe).join('; ')}`
      : 'As labelled.'
  );
});

/** Tickets telling the same story got the same verdict, whichever it was. */
export const sameVerdict = check<Input, Triage[], Expected>('SameVerdict', ({ output }) => {
  if (output.length < 2) return null;
  return new Set(output.map(({ urgent }) => urgent)).size === 1
    ? pass('Same verdict.')
    : fail(`Tone moved it: ${output.map(describe).join(' but ')}`);
});
