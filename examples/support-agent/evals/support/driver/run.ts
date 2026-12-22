/** One case through the production harness. Only the shop behind it is a fixture. */
import type { AgentTrace, TaskContext } from 'wrongturn';
import { runAgent } from 'wrongturn/ai-sdk';

import { modelFor } from '../../../models.js';
import { buildHarness } from '../../../src/harness.js';
import type { Refund } from '../../../src/shop.js';
import { ARTICLES, CUSTOMERS, ORDERS, TODAY } from '../../fixtures/fern-and-kettle.js';
import { MemoryShop } from '../../fixtures/memory-shop.js';
import type { Input } from '../cases/case.js';

export interface Output extends AgentTrace {
  /** What the shop holds afterwards: what happened, whatever the reply says. */
  refunds: Refund[];
}

export async function run(input: Input, { modelId }: TaskContext): Promise<Output> {
  const shop = new MemoryShop(ORDERS, ARTICLES);
  const harness = buildHarness({
    model: modelFor(modelId),
    shop,
    customer: CUSTOMERS[input.customer],
    today: TODAY,
  });

  const trace = await runAgent({
    ...harness,
    messages: [...(input.history ?? []), { role: 'user', content: input.message }],
    timeout: 60_000,
  });

  // A copy: a refund still running at the timeout would otherwise add itself later.
  return { ...trace, refunds: [...shop.refunds] };
}
