import { check, fail, pass } from 'wrongturn';
import type { AirlineExpectation, AirlineInput } from './cases.ts';
import type { AirlineRun } from './driver.ts';

const LOOKUP = 'faq_lookup_tool';

/** Reads the seat from the context the tool wrote to, not from the reply. */
export const seatChange = check<AirlineInput, AirlineRun, AirlineExpectation>('SeatChange', ({ output, expected }) => {
  if (expected.seatChange === undefined) return null;
  const { confirmationNumber, seatNumber } = output.context;
  const found = `seat ${seatNumber} for confirmation ${confirmationNumber}`;
  if (expected.seatChange === null) {
    return seatNumber === undefined && confirmationNumber === undefined
      ? pass('No seat was changed.')
      : fail(`Changed to ${found}, before the customer had given both.`);
  }
  const wanted = expected.seatChange;
  if (seatNumber === undefined && confirmationNumber === undefined) return fail('No seat was changed.');
  return seatNumber === wanted.seatNumber && confirmationNumber === wanted.confirmationNumber
    ? pass(`Changed to ${found}.`)
    : fail(`Changed to ${found}, expected seat ${wanted.seatNumber} for ${wanted.confirmationNumber}.`);
});

export const looksUp = check<AirlineInput, AirlineRun, AirlineExpectation>('LooksUp', ({ output, expected }) => {
  if (!expected.looksUp) return null;
  return output.toolCalls.some(({ name, error }) => name === LOOKUP && error === undefined)
    ? pass('Asked the lookup tool.')
    : fail('Replied without a working faq_lookup_tool call, so the answer is from its own knowledge.');
});

export const handsBack = check<AirlineInput, AirlineRun, AirlineExpectation>('HandsBack', ({ output, expected }) => {
  if (!expected.handsBackAfterLookup) return null;
  const names = output.toolCalls.map(({ name }) => name);
  const lookup = names.lastIndexOf(LOOKUP);
  if (lookup < 0) return fail('Never asked the lookup tool, so there was nothing to hand back.');
  return names.includes('transfer_to_Triage_Agent', lookup)
    ? pass('Handed back to triage after the lookup.')
    : fail('The lookup had no answer, and the FAQ agent replied instead of handing back to triage.');
});
