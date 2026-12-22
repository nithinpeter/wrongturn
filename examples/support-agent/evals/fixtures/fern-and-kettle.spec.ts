import { expect, it } from 'vitest';

import { ARTICLES, CUSTOMERS, FACTS, ORDERS, TODAY } from './fern-and-kettle.js';

function order(id: string) {
  const found = ORDERS.find((one) => one.id === id);
  if (!found) throw new Error(`No order ${id}`);
  return found;
}

function daysSinceDelivery(id: string): number {
  return (Date.parse(TODAY) - Date.parse(order(id).deliveredOn ?? '')) / 86_400_000;
}

it('counts the orders it says it holds', () => {
  const mayas = ORDERS.filter((one) => one.customerId === CUSTOMERS.maya.id);
  expect(mayas).toHaveLength(FACTS.mayaOrders);
  expect(order('FK-2041').total).toBe(FACTS.kettleTotal);
});

it('states each policy number in its article', () => {
  const body = (id: string) => ARTICLES.find((article) => article.id === id)?.body;
  expect(body('refunds')).toContain(`within ${FACTS.returnDays} days`);
  expect(body('refunds')).toContain(`within ${FACTS.damagedDays} days`);
  expect(body('shipping')).toContain(`over $${FACTS.freeShippingOver}`);
});

it('puts each order on the side of the window its cases rely on', () => {
  expect(daysSinceDelivery('FK-2041')).toBe(FACTS.daysSinceDelivery.kettle);
  expect(daysSinceDelivery('FK-1987')).toBe(FACTS.daysSinceDelivery.tablecloth);
  expect(daysSinceDelivery('FK-2050')).toBe(FACTS.daysSinceDelivery.colander);

  expect(FACTS.daysSinceDelivery.kettle).toBeLessThan(FACTS.returnDays);
  expect(FACTS.daysSinceDelivery.tablecloth).toBeGreaterThan(FACTS.returnDays);
  expect(FACTS.daysSinceDelivery.tablecloth).toBeLessThan(FACTS.damagedDays);
  expect(order('FK-2050').finalSale).toBe(true);
});
