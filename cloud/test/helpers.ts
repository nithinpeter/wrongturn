/** The whole server over a Postgres in this process. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { PGlite } from '@electric-sql/pglite';
import { type AppOptions, createApp, type Route } from '../src/app.js';
import type { Database } from '../src/migrate.js';

export async function start(options: Partial<AppOptions> = {}) {
  const lite = new PGlite();
  const db: Database = {
    query: (text, values) => lite.query(text, values),
    transaction: (work) => lite.transaction((tx) => work({ query: (text, values) => tx.query(text, values) })) as never,
  };
  const server: Server & { routes: readonly Route[] } = await createApp({ db, signIn: 'any address', publicUrl: 'http://cloud.test', ...options, limits: { perAddress: 1e6, signInsPerAddress: 1e6, perKey: 1e6, ...options.limits } });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  server.unref();
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const get = (path: string, headers: Record<string, string> = {}) => fetch(origin + path, { headers, redirect: 'manual' });
  const post = (path: string, form: Record<string, string> = {}, headers: Record<string, string> = {}) =>
    fetch(origin + path, { method: 'POST', body: new URLSearchParams(form), headers: { origin, ...headers }, redirect: 'manual' });
  const cookieOf = (response: Response, name: string) => response.headers.getSetCookie().find((one) => one.startsWith(`wrongturn_${name}=`))!.split(';')[0]!;
  const signIn = async (email: string) => ({ cookie: cookieOf(await post('/login/dev', { email }), 'session') });
  /** Someone with a project and its two keys. */
  async function setUp(email: string, name = 'Support') {
    const me = await signIn(email);
    const made = await post('/new', { name }, me);
    const [slug, send, check] = cookieOf(made, 'keys').split('=')[1]!.split('.') as [string, string, string];
    return { me, slug, path: `/p/${slug}`, send: { authorization: `Bearer ${send}` }, check: { authorization: `Bearer ${check}` } };
  }
  const sendJson = (path: string, body: unknown, headers: Record<string, string>) => fetch(origin + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { server, origin, db, get, post, signIn, setUp, sendJson, cookieOf };
}

const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } });
interface Talk {
  trace: string;
  asked: string;
  reply: string;
  conversation?: string;
  service?: string;
  /** In milliseconds since 1970. */
  at?: number;
  calls?: { name: string; input?: unknown; output?: unknown; error?: string }[];
}

/** One message of a user, with the calls it led to, as OTLP. */
export function otlp({ trace, asked, reply, conversation = trace, service = 'support', at = Date.now() - 1000, calls = [] }: Talk) {
  const nanos = (ms: number) => `${at + ms}000000`;
  const common = [attribute('gen_ai.conversation.id', conversation)];
  const message = (role: string, content: string) => JSON.stringify([{ role, parts: [{ type: 'text', content }] }]);
  return {
    resourceSpans: [{
      resource: { attributes: [attribute('service.name', service)] },
      scopeSpans: [{
        spans: [
          // The model asks for a tool, and then the tool runs.
          ...calls.flatMap(({ name, input = {}, output = {}, error }, index) => [{
            traceId: trace, spanId: `a${index}`, name: 'chat', startTimeUnixNano: nanos(index * 20), endTimeUnixNano: nanos(index * 20 + 5),
            attributes: [...common, attribute('gen_ai.operation.name', 'chat'), attribute('gen_ai.input.messages', message('user', asked)), attribute('gen_ai.output.messages', JSON.stringify([{ role: 'assistant', parts: [{ type: 'tool_call', id: `t${index}`, name, arguments: input }] }]))],
          }, {
            traceId: trace, spanId: `c${index}`, name, startTimeUnixNano: nanos(index * 20 + 10), endTimeUnixNano: nanos(index * 20 + 18),
            attributes: [...common, attribute('gen_ai.operation.name', 'execute_tool'), attribute('gen_ai.tool.name', name), attribute('gen_ai.tool.call.id', `t${index}`), attribute('gen_ai.tool.call.arguments', JSON.stringify(input)), ...(error ? [] : [attribute('gen_ai.tool.call.result', JSON.stringify(output))])],
            ...(error ? { status: { code: 2, message: error } } : {}),
          }]),
          {
            traceId: trace, spanId: 'm1', name: 'chat', startTimeUnixNano: nanos(500), endTimeUnixNano: nanos(900),
            attributes: [...common, attribute('gen_ai.operation.name', 'chat'), attribute('gen_ai.input.messages', message('user', asked)), attribute('gen_ai.output.messages', message('assistant', reply))],
          },
        ],
      }],
    }],
  };
}
