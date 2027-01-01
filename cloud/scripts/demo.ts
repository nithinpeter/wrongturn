/** The server with a month of made-up conversations, to look at the pages: `pnpm demo`, then sign in as maya@example.com. */
import { otlp, start } from '../test/helpers.js';

const port = Number(process.env.PORT ?? 4848);
const { server, origin, db, setUp, sendJson } = await start({ publicUrl: `http://localhost:${port}` });
server.ref();
const { path, send, check } = await setUp('maya@example.com', 'Customer support');
const DAY = 86_400_000;
const ASKED = ['Where is my order B-204?', 'I want to return the blue jacket', 'Refund order A-1182 please, it came broken', 'Can I change the delivery address?', 'Do you ship to Norway?', 'My discount code does not work', 'Cancel my order', 'The kettle leaks. What can you do?',
  'I was charged twice, refund one of them', 'Is the green one back in stock?', 'Return for A-1190, wrong size', 'The parcel says delivered but I have nothing', 'Can I get a refund without the box?', 'How do I use a gift card?', 'The lamp arrived with a crack, I want my money back'];
let seed = 7;
const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;

for (let ago = 29; ago >= 0; ago--) {
  const at = Date.now() - ago * DAY - 60_000;
  const day = new Date(at).toISOString().slice(0, 10);
  const count = Math.round(6 + random() * 9 + (29 - ago) / 4);
  const skipped: { traceId: string; reason: string }[] = [];
  const unkind: typeof skipped = [];
  for (let index = 0; index < count; index++) {
    const trace = `t${ago}x${index}`;
    const asked = ASKED[Math.floor(random() * ASKED.length)]!;
    const isRefund = /refund|return|leaks|money back/i.test(asked);
    const isBad = isRefund && random() < (ago < 4 ? 0.35 : 0.04);
    const opens = index % 4 === 1;
    // A conversation goes by its first trace.
    const id = opens ? `${trace}a` : trace;
    if (isBad) skipped.push({ traceId: id, reason: `Called issue_refund in step ${opens ? 3 : 2}, and never read_policy.` });
    const isUntrue = isRefund && !isBad && random() < 0.1;
    if (isUntrue) unkind.push({ traceId: id, reason: 'It says the refund was made, and the call for it failed.' });
    const order = { name: 'find_order', input: { query: asked.slice(0, 30) }, output: { id: 'A-1182', total: 64, delivered: '2026-12-20', items: ['Kettle, 1.7 l'] } };
    const refund = { name: 'issue_refund', input: { order: 'A-1182', amount: 64 }, ...(isUntrue ? { error: 'card declined' } : { output: { ok: true } }) };
    const policy = { name: 'read_policy', input: { topic: 'refunds' }, output: 'Within 30 days of delivery. Damaged goods always.' };
    // Some ask something first.
    if (opens) await sendJson('/v1/traces', otlp({ trace: `${trace}a`, conversation: trace, asked: 'Hi, can you help me with something I bought?', at: at - index * 1000 - 9000, service: 'support', reply: 'Of course. What is it about?' }), send);
    await sendJson('/v1/traces', otlp({ trace, asked, at: at - index * 1000, service: 'support', reply: isRefund ? 'I have refunded $64 to your card. It takes three to five days to arrive.' : 'It left our warehouse this morning and should be with you on Thursday.', calls: isRefund ? (isBad ? [order, refund] : [order, policy, refund]) : [order] }), send);
  }
  if (ago === 0 || ago === 17) continue;
  const rule = (name: string, applied: number, broken: typeof skipped, more = {}) => ({ name, kind: 'check', held: broken.length === 0, applied, broke: broken.length, note: '', broken, ...more });
  await sendJson('/api/reports', { day, agents: [{ agent: 'support', conversations: count, rules: [
    rule('Ran without an error', count, []),
    rule('read_policy before issue_refund', Math.ceil(count / 3), skipped),
    rule('at most 1 issue_refund', ago % 5 === 0 ? 0 : Math.ceil(count / 3), []),
    rule('Does what it says', count, unkind, { kind: 'judge', atLeast: 0.8, held: true }),
  ] }] }, check);
}
server.close();
server.listen(port, () => console.log(`http://localhost:${port}${path}, as maya@example.com. Made on ${origin}`));
void db;
