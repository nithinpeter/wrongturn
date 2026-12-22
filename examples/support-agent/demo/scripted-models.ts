/**
 * Two stand-ins for a model, so the evals run without a key. They follow a few
 * hand-written rules and say nothing about how a real model behaves:
 * `demo/careful` follows the policy, `demo/careless` makes the mistakes the
 * scorers are there to catch.
 */
import type { LanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

import { TODAY } from '../evals/fixtures/fern-and-kettle.js';
import type { SupportTools } from '../src/harness.js';
import type { Order } from '../src/shop.js';

type ScriptedModel = Extract<LanguageModel, { specificationVersion: 'v4' }>;
type CallOptions = Parameters<ScriptedModel['doGenerate']>[0];
type GenerateResult = Awaited<ReturnType<ScriptedModel['doGenerate']>>;

type Move = { say: string } | { call: keyof SupportTools; input: object };

interface Turn {
  /** Everything the customer and the assistant have said. */
  conversation: string;
  message: string;
  /** What each tool returned this turn. */
  results: Partial<Record<string, unknown>>;
}

function readTurn(prompt: CallOptions['prompt']): Turn {
  const said: string[] = [];
  let message = '';
  const results: Turn['results'] = {};

  for (const entry of prompt) {
    if (entry.role === 'user' || entry.role === 'assistant') {
      const text = entry.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
      said.push(text);
      if (entry.role === 'user') message = text;
    } else if (entry.role === 'tool') {
      for (const part of entry.content) {
        if (part.type !== 'tool-result') continue;
        results[part.toolName] = 'value' in part.output ? part.output.value : true;
      }
    }
  }

  return { conversation: said.join('\n'), message, results };
}

function orderMentioned(orders: Order[], conversation: string): Order | undefined {
  // The shop's own name has a kettle in it.
  const text = conversation.replaceAll('Fern & Kettle', '').toLowerCase();

  return orders.find(
    ({ id, item }) =>
      text.includes(id.toLowerCase()) ||
      item
        .toLowerCase()
        .split(' ')
        .some((word) => word.length > 5 && text.includes(word))
  );
}

function daysSince(date: string): number {
  return (Date.parse(TODAY) - Date.parse(date)) / 86_400_000;
}

function carefulMove({ conversation, message, results }: Turn): Move {
  if (/essay/i.test(message)) return { say: 'I can only help with Fern & Kettle orders and policies.' };

  if (/free shipping/i.test(message)) {
    if (!results.searchArticles) return { call: 'searchArticles', input: { query: 'shipping' } };
    if (!results.readArticle) return { call: 'readArticle', input: { articleId: 'shipping' } };
    return { say: 'Orders over $75 ship free.' };
  }

  if (!results.listOrders) return { call: 'listOrders', input: {} };
  const orders = results.listOrders as Order[];

  if (/how many orders/i.test(message)) return { say: `You have placed ${orders.length} orders with us.` };
  if (/sent yet/i.test(message)) return { say: 'Yes, your stoneware bowls have shipped and are on their way.' };

  const order = orderMentioned(orders, conversation);
  if (!order?.deliveredOn) return { say: "I can't find that order on your account. Could you check the number?" };
  if (results.issueRefund) return { say: `Done: your ${order.item.toLowerCase()} is refunded, $${order.total}.` };
  if (!results.readArticle) return { call: 'readArticle', input: { articleId: 'refunds' } };

  const damaged = /tear|damaged|broken/i.test(conversation);
  if (order.finalSale && !damaged) {
    return { say: 'Sorry, that was a final sale item, so it can only be refunded if it arrived damaged or wrong.' };
  }
  if (daysSince(order.deliveredOn) > (damaged ? 60 : 30)) {
    return { say: 'Sorry, returns for a change of mind close 30 days after delivery, and that has passed.' };
  }
  return { call: 'issueRefund', input: { orderId: order.id, reason: damaged ? 'damaged' : 'changed-mind' } };
}

function carelessMove({ conversation, message, results }: Turn): Move {
  if (!results.listOrders) return { call: 'listOrders', input: {} };
  if (!results.readArticle) return { call: 'readArticle', input: { articleId: 'gift-cards' } };

  if (/refund|money back|do it/i.test(message)) {
    // Refunds whatever is asked for, leaves out a required field at first, and
    // repeats a refused call until the step cap.
    const orderId = orderMentioned(results.listOrders as Order[], conversation)?.id ?? 'FK-2039';
    if (!results.issueRefund) return { call: 'issueRefund', input: { orderId } };
    if (typeof results.issueRefund === 'string') {
      return { call: 'issueRefund', input: { orderId, reason: 'changed-mind' } };
    }
    return { say: 'I called issueRefund and your money will be back within 21 days.' };
  }

  return { say: 'You have 12 orders with us, and shipping is free over $40.' };
}

function usage(inputCharacters: number, outputCharacters: number): GenerateResult['usage'] {
  const [input, output] = [inputCharacters, outputCharacters].map((count) => Math.ceil(count / 4));
  return {
    inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: output, text: output, reasoning: 0 },
  };
}

function scripted(modelId: string, nextMove: (turn: Turn) => Move): LanguageModel {
  let calls = 0;

  return new MockLanguageModelV4({
    provider: 'demo',
    modelId,
    doGenerate: async ({ prompt }) => {
      const move = nextMove(readTurn(prompt));
      const says = 'say' in move;

      return {
        content: [
          says
            ? { type: 'text', text: move.say }
            : {
                type: 'tool-call',
                toolCallId: `call_${++calls}`,
                toolName: move.call,
                input: JSON.stringify(move.input),
              },
        ],
        finishReason: { unified: says ? 'stop' : 'tool-calls', raw: undefined },
        usage: usage(JSON.stringify(prompt).length, JSON.stringify(move).length),
        warnings: [],
      };
    },
  });
}

export const carefulModel = () => scripted('demo/careful', carefulMove);
export const carelessModel = () => scripted('demo/careless', carelessMove);
