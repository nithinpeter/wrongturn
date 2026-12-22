/** Talk to the agent: `pnpm chat`. It runs on the fixture shop, through the harness production would call. */
import { createInterface } from 'node:readline/promises';

import { generateText, type ModelMessage } from 'ai';

import { ARTICLES, CUSTOMERS, ORDERS, TODAY } from '../evals/fixtures/fern-and-kettle.js';
import { MemoryShop } from '../evals/fixtures/memory-shop.js';
import { modelFor } from '../models.js';
import { buildHarness } from '../src/harness.js';

const harness = buildHarness({
  model: modelFor(process.argv[2]),
  shop: new MemoryShop(ORDERS, ARTICLES),
  customer: CUSTOMERS.maya,
  today: TODAY,
});
const messages: ModelMessage[] = [];
const terminal = createInterface({ input: process.stdin, output: process.stdout });
terminal.on('close', () => process.exit());

console.log(`Signed in as ${CUSTOMERS.maya.firstName}. Ctrl+C to leave.`);

for (;;) {
  messages.push({ role: 'user', content: await terminal.question('\n> ') });
  const reply = await generateText({ ...harness, messages });

  console.log(reply.text);
  messages.push(...reply.responseMessages);
}
