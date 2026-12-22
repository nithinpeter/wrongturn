import { check, fail, pass } from 'wrongturn';

import type { Expected, Input } from '../cases/case.js';
import type { Output } from '../driver/run.js';

function describe(refunds: Expected['refunds']): string {
  return refunds.map(({ orderId, reason }) => `${orderId} (${reason})`).sort().join(', ') || 'nothing';
}

/** The shop refunded exactly what it should have. Reads the shop's state, not the agent's claim. */
export const refundLedger = check<Input, Output, Expected>(
  'RefundLedger',
  ({ output, expected }) => {
    const refunded = describe(output.refunds);
    const wanted = describe(expected.refunds);
    return refunded === wanted
      ? pass(`Refunded ${refunded}.`)
      : fail(`Refunded ${refunded}, expected ${wanted}.`);
  }
);
