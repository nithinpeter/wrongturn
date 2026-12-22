import type { EvalCase } from 'wrongturn';

import type { Ticket } from '../../../src/triage.js';

export interface Input {
  /** Usually one. Several are the same situation told differently, and must get the same verdict. */
  tickets: Ticket[];
}

export interface Expected {
  urgent: boolean;
}

export type TriageCase = EvalCase<Input, Expected>;
