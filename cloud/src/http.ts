/** Reading requests. */
import type { IncomingMessage } from 'node:http';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

import { hasTooManyParts } from './unpack.js';

const MAX_UNPACKED_BYTES = 50_000_000;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Seconds after which it is worth trying again. */
    readonly retryAfter?: number
  ) {
    super(message);
  }
}

/** With `seconds`, someone who sends it more slowly than that is not waited for. */
export async function readBody(request: IncomingMessage, limit: number, seconds?: number): Promise<Buffer> {
  if (seconds === undefined) return readAll(request, limit);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new HttpError(408, `Nothing complete arrived within ${seconds} seconds`)), seconds * 1000);
  });
  return Promise.race([readAll(request, limit), late]).finally(() => clearTimeout(timer));
}

async function readAll(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, `Larger than the ${limit / 1_000_000} MB this server takes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** What was sent, without its compression. With `isJson`, not when it would take far more memory than it has bytes. */
export async function unpack(sent: Buffer, encoding: string | undefined, isJson: boolean): Promise<Buffer> {
  let body = sent;
  if (encoding === 'gzip') {
    body = await promisify(gunzip)(sent, { maxOutputLength: MAX_UNPACKED_BYTES }).catch(() => {
      throw new HttpError(400, `Could not unpack it, or it is larger than ${MAX_UNPACKED_BYTES / 1_000_000} MB`);
    });
  }
  if (isJson && hasTooManyParts(body)) throw new HttpError(413, 'It has more items than this server takes');
  return body;
}

/**
 * Who is asking, as far as the network says. Each proxy adds the address it was
 * called from at the end, so only as many as there are proxies can be believed.
 */
export function addressOf(request: IncomingMessage, proxies: number): string {
  const forwarded = String(request.headers['x-forwarded-for'] ?? '').split(',').map((part) => part.trim()).filter(Boolean);
  return (proxies > 0 && forwarded.at(-proxies)) || (request.socket.remoteAddress ?? 'unknown');
}

export function cookie(request: IncomingMessage, name: string): string | undefined {
  const pairs = (request.headers.cookie ?? '').split(';').map((pair) => pair.trim().split('='));
  return pairs.find(([key]) => key === name)?.[1];
}

/** Whether a form was sent from this server's own pages, and not from another site in the same browser. */
export function fromHere(request: IncomingMessage): boolean {
  const site = request.headers['sec-fetch-site'];
  if (site !== undefined) return site === 'same-origin';
  const { origin, host } = request.headers;
  return origin !== undefined && URL.canParse(origin) && new URL(origin).host === host;
}

