/** Takes the OpenTelemetry traces of commands that we start, so that nothing has to be written to a file. Only this machine can reach it. */
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';

import { type AgentSpan, readProtobuf, spansOf } from './spans.js';

export interface Receiver {
  /** The environment for a command whose traces are kept under `name`. */
  envFor(name: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  /** What came so far, once. */
  take(name: string): AgentSpan[];
  close(): void;
}

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks);
  return request.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body;
}

export async function startReceiver(): Promise<Receiver> {
  const received = new Map<string, AgentSpan[]>();
  const server = createServer(async (request, response) => {
    const isJson = request.headers['content-type']?.startsWith('application/json') ?? false;
    try {
      const body = await bodyOf(request);
      // Logs and metrics come here too, and are nothing to us.
      const name = /^\/([^/]+)\/v1\/traces$/.exec(request.url ?? '')?.[1];
      if (name !== undefined) received.set(name, [...(received.get(name) ?? []), ...spansOf(isJson ? JSON.parse(body.toString('utf8')) : readProtobuf(body))]);
      response.writeHead(200, { 'content-type': isJson ? 'application/json' : 'application/x-protobuf' }).end(isJson ? '{}' : undefined);
    } catch {
      response.writeHead(400).end();
    }
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    envFor(name, env) {
      const {
        OTEL_EXPORTER_OTLP_HEADERS: _headers,
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: _endpoint,
        OTEL_EXPORTER_OTLP_TRACES_HEADERS: _tracesHeaders,
        OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: _protocol,
        ...rest
      } = env;
      // Not where production sends: a test must not end up there, and a key must not come here.
      return { ...rest, OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}/${name}`, OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf', OTEL_BSP_SCHEDULE_DELAY: '200' };
    },
    take(name) {
      const spans = received.get(name) ?? [];
      received.delete(name);
      return spans;
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
