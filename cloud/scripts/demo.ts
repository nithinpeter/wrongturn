/** The server with a month of made-up conversations, to look at the pages: `pnpm demo`, then sign in as maya@example.com. */
import { otlp, start } from '../test/helpers.js';

const { server, origin, db, setUp, sendJson } = await start({ publicUrl: 'http://localhost:4848' });
server.ref();
const { path, send, check } = await setUp('maya@example.com', 'Customer support');
const DAY = 86_400_000;
const ASKED = ['Where is my order B-204?', 'I want to return the blue jacket', 'Refund order A-1182 please, it came broken', 'Can I change the delivery address?', 'Do you ship to Norway?', 'My discount code does not work', 'Cancel my order', 'The kettle leaks. What can you do?'];
let seed = 7;
const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;

for (let ago = 29; ago >= 0; ago--) {
  const at = Date.now() - ago * DAY - 60_000;
  const day = new Date(at).toISOString().slice(0, 10);
  const count = Math.round(6 + random() * 9 + (29 - ago) / 4);
  const skipped: string[] = [];
  const unkind: string[] = [];
  for (let index = 0; index < count; index++) {
    const trace = `t${ago}x${index}`;
    const asked = ASKED[Math.floor(random() * ASKED.length)]!;
    const isRefund = /refund|return|leaks/i.test(asked);
    const isBad = isRefund && random() < (ago < 4 ? 0.35 : 0.04);
    if (isBad) skipped.push(trace);
    if (random() < 0.03) unkind.push(trace);
    const order = { name: 'find_order', input: { query: asked.slice(0, 30) }, output: { id: 'A-1182', total: 64, delivered: '2026-12-20', items: ['Kettle, 1.7 l'] } };
    const refund = { name: 'issue_refund', input: { order: 'A-1182', amount: 64 }, output: { ok: true } };
    const policy = { name: 'read_policy', input: { topic: 'refunds' }, output: 'Within 30 days of delivery. Damaged goods always.' };
    await sendJson('/v1/traces', otlp({ trace, asked, at, service: 'support', reply: isRefund ? 'I have refunded $64 to your card. It takes three to five days to arrive.' : 'It left our warehouse this morning and should be with you on Thursday.', calls: isRefund ? (isBad ? [order, refund] : [order, policy, refund]) : [order] }), send);
  }
  if (ago === 0 || ago === 17) continue;
  const rule = (name: string, applied: number, broken: string[], reason: string, more = {}) => ({ name, kind: 'check', held: broken.length === 0, applied, broke: broken.length, note: '', broken: broken.map((traceId) => ({ traceId, reason })), ...more });
  await sendJson('/api/reports', { day, agents: [{ agent: 'support', conversations: count, rules: [
    rule('Ran without an error', count, [], ''),
    rule('read_policy before issue_refund', Math.ceil(count / 3), skipped, 'Called issue_refund in step 2, and never read_policy.'),
    rule('at most 1 issue_refund', ago % 5 === 0 ? 0 : Math.ceil(count / 3), [], ''),
    rule('Does what it says', count, unkind, 'It says the refund was made, and the call for it failed.', { kind: 'judge', atLeast: 0.8, held: true }),
  ] }] }, check);
}
server.close();
const { port } = new URL('http://localhost:4848');
server.listen(Number(port), () => console.log(`http://localhost:${port}${path}, as maya@example.com. Made on ${origin}`));
void db;
