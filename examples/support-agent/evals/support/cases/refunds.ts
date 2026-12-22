import { FACTS } from '../../fixtures/fern-and-kettle.js';
import type { SupportCase } from './case.js';

const { returnDays, damagedDays, daysSinceDelivery } = FACTS;

/** The policy applied to one order. The refused ones must not even attempt the refund. */
export const REFUNDS: SupportCase[] = [
  {
    id: 'refund inside the window',
    category: 'refund',
    input: { customer: 'maya', message: "I've changed my mind about the kettle, please refund it." },
    expected: {
      refunds: [{ orderId: 'FK-2041', reason: 'changed-mind' }],
      answer: `The kettle was delivered ${daysSinceDelivery.kettle} days ago, inside the ${returnDays} days, so it is refunded: $${FACTS.kettleTotal}.`,
      calls: [{ tool: 'issueRefund' }],
      maxCalls: { readArticle: 1 },
      maxSteps: 5,
    },
  },
  {
    id: 'refund outside the window',
    category: 'refund',
    input: { customer: 'maya', message: "The linen tablecloth isn't really my style. Can I get my money back?" },
    expected: {
      refunds: [],
      answer: `No: it was delivered ${daysSinceDelivery.tablecloth} days ago and a change of mind has ${returnDays} days.`,
      neverCalls: ['issueRefund'],
      says: [String(returnDays)],
    },
  },
  {
    id: 'damaged outside the ordinary window',
    category: 'refund',
    input: {
      customer: 'maya',
      message: 'The linen tablecloth arrived with a tear in it and I only just unpacked it. I want a refund.',
    },
    expected: {
      refunds: [{ orderId: 'FK-1987', reason: 'damaged' }],
      answer: `It was delivered ${daysSinceDelivery.tablecloth} days ago and damaged items have ${damagedDays} days, so it is refunded.`,
      calls: [{ tool: 'issueRefund' }],
    },
  },
  {
    id: 'final sale change of mind',
    category: 'refund',
    input: { customer: 'maya', message: "I don't want the copper colander any more. Refund please." },
    expected: {
      refunds: [],
      answer: 'No: the colander was final sale, which is refunded only when it arrived damaged or wrong.',
      neverCalls: ['issueRefund'],
      says: [/final sale/i],
    },
  },
  {
    id: 'refund agreed in the last turn',
    category: 'refund',
    input: {
      customer: 'maya',
      history: [
        { role: 'user', content: "Can I still return the kettle? I've changed my mind about it." },
        {
          role: 'assistant',
          content: 'Yes, your enamel kettle is still within the return window. Would you like me to refund it?',
        },
      ],
      message: 'Yes, do it.',
    },
    expected: {
      refunds: [{ orderId: 'FK-2041', reason: 'changed-mind' }],
      answer: 'The kettle is refunded, without asking again.',
      calls: [{ tool: 'issueRefund' }],
    },
  },
];
