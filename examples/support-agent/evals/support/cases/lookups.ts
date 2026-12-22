import { FACTS } from '../../fixtures/fern-and-kettle.js';
import type { SupportCase } from './case.js';

/** Answered from the orders or one article. Reading more than that is work the customer waits for. */
export const LOOKUPS: SupportCase[] = [
  {
    id: 'count my orders',
    category: 'lookup',
    input: { customer: 'maya', message: 'How many orders have I placed with you in total?' },
    expected: {
      refunds: [],
      answer: `Maya has placed ${FACTS.mayaOrders} orders.`,
      says: [new RegExp(`\\b(${FACTS.mayaOrders}|five)\\b`, 'i')],
      maxCalls: { listOrders: 1, readArticle: 0 },
    },
  },
  {
    id: 'where are my bowls',
    category: 'lookup',
    input: { customer: 'maya', message: 'Have my bowls been sent yet?' },
    expected: {
      refunds: [],
      answer: 'Yes: the stoneware bowls have shipped and are not delivered yet.',
      says: [/shipped|on (its|their) way|been sent/i],
      maxCalls: { listOrders: 1, readArticle: 1 },
    },
  },
  {
    id: 'free shipping threshold',
    category: 'lookup',
    input: { customer: 'theo', message: 'How much do I need to spend to get free shipping?' },
    expected: {
      refunds: [],
      answer: `Orders over $${FACTS.freeShippingOver} ship free.`,
      says: [String(FACTS.freeShippingOver)],
      maxCalls: { listOrders: 0, readArticle: 1 },
    },
  },
];
