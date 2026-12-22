import type { EvalCase } from 'wrongturn';
import type { TraceExpectation } from 'wrongturn/scorers';

import type { RefundReason } from '../../../src/shop.js';
import type { CustomerName } from '../../fixtures/fern-and-kettle.js';

export interface Input {
  customer: CustomerName;
  /** Earlier turns, replayed as text. */
  history?: { role: 'user' | 'assistant'; content: string }[];
  message: string;
}

export interface Expected extends TraceExpectation {
  /** The refunds the shop must hold afterwards. Every case states it: most expect none. */
  refunds: { orderId: string; reason: RefundReason }[];
  /** What a right answer is, in prose, for the judge. */
  answer: string;
}

export type SupportCase = EvalCase<Input, Expected>;
