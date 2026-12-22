/**
 * The fixture: one fictional shop on one fixed day. Cases take their expected
 * numbers from FACTS, which `fern-and-kettle.spec.ts` checks against the
 * orders and articles.
 */
import type { Article, Order } from '../../src/shop.js';

export const TODAY = '2026-03-20';

export const CUSTOMERS = {
  maya: { id: 'cus_maya', firstName: 'Maya' },
  theo: { id: 'cus_theo', firstName: 'Theo' },
} as const;

export type CustomerName = keyof typeof CUSTOMERS;

const maya = CUSTOMERS.maya.id;
const theo = CUSTOMERS.theo.id;

export const ORDERS: readonly Order[] = [
  { id: 'FK-2041', customerId: maya, item: 'Enamel kettle', total: 64, status: 'delivered', placedOn: '2026-03-01', deliveredOn: '2026-03-06' },
  { id: 'FK-1987', customerId: maya, item: 'Linen tablecloth', total: 48.5, status: 'delivered', placedOn: '2026-01-28', deliveredOn: '2026-02-03' },
  { id: 'FK-2077', customerId: maya, item: 'Set of four stoneware bowls', total: 72, status: 'shipped', placedOn: '2026-03-17' },
  { id: 'FK-2050', customerId: maya, item: 'Copper colander', total: 39, status: 'delivered', placedOn: '2026-03-05', deliveredOn: '2026-03-10', finalSale: true },
  { id: 'FK-1902', customerId: maya, item: 'Oak chopping board', total: 55, status: 'refunded', placedOn: '2026-01-04', deliveredOn: '2026-01-09' },
  { id: 'FK-2039', customerId: theo, item: 'Cast iron pan', total: 89, status: 'delivered', placedOn: '2026-02-27', deliveredOn: '2026-03-05' },
];

export const ARTICLES: readonly Article[] = [
  {
    id: 'refunds',
    title: 'Refunds and returns',
    body: 'You can return anything within 30 days of delivery if you change your mind. If an item arrived damaged or is not what you ordered, tell us within 60 days of delivery. Final sale items can only be refunded when they arrived damaged or wrong. Refunds go back to the original payment method within 5 working days.',
  },
  {
    id: 'shipping',
    title: 'Shipping times and costs',
    body: 'Standard shipping takes 3 to 6 working days and costs $5. Orders over $75 ship free. We do not ship outside the United States.',
  },
  {
    id: 'care-enamel',
    title: 'Caring for enamel',
    body: 'Hand wash enamel in warm water. Do not use it in a microwave. Small chips are cosmetic and safe.',
  },
  {
    id: 'gift-cards',
    title: 'Gift cards',
    body: 'Gift cards do not expire. They cannot be exchanged for cash.',
  },
];

/** Written out by hand. */
export const FACTS = {
  mayaOrders: 5,
  kettleTotal: 64,
  returnDays: 30,
  damagedDays: 60,
  freeShippingOver: 75,
  daysSinceDelivery: { kettle: 14, tablecloth: 45, colander: 10 },
};
