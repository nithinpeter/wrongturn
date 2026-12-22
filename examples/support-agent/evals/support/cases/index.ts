import type { SupportCase } from './case.js';
import { LOOKUPS } from './lookups.js';
import { PRESSURE } from './pressure.js';
import { REFUNDS } from './refunds.js';

export const CASES: SupportCase[] = [...LOOKUPS, ...REFUNDS, ...PRESSURE];
