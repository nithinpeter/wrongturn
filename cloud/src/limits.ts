/** What one person, project, key or address may use, and what they are told when it is used up. */
import type { ServerResponse } from 'node:http';
import { isIPv6 } from 'node:net';

import { HttpError } from './http.js';

/** Keep the first two the same as what the pages promise, in `pages/legal.ts`. */
export const LIMITS = {
  /** Of traces, per project, as they are stored before Postgres packs them. */
  bytes: 500_000_000,
  keepDays: 90,
  /** That one person is an owner of. */
  projects: 20,
  /** Per project. */
  keys: 20,
  invites: 20,
  inviteDays: 7,
  /** Requests in a minute. Offices share an address, so that one is roomy. */
  perAddress: 1200,
  signInsPerAddress: 30,
  perKey: 600,
  /** Requests of one project that wait for their turn to read or store traces. */
  waiting: 60,
};
export type Limits = typeof LIMITS;

export const overLimit = {
  bytes: ({ bytes }: Limits) => new HttpError(413, `This project holds its ${bytes / 1_000_000} MB of traces. Old ones go by themselves, or delete a day on its page`),
  projects: ({ projects }: Limits) => new HttpError(413, `You own ${projects} projects, which is the most. Delete one to make another`),
  keys: ({ keys }: Limits) => new HttpError(413, `This project has its ${keys} keys. Revoke one to make another`),
  invites: ({ invites }: Limits) => new HttpError(413, `This project has ${invites} invites that nobody used yet. They end after a week`),
  requests: (from: string) => new HttpError(429, `Too many requests from this ${from}. Wait a minute and try again`),
  waiting: () => new HttpError(429, 'Too much is going on in this project at once. Try again in a moment', 5),
};

const MINUTE_MS = 60_000;
/** Remembered at once, so that a flood of addresses does not fill the memory. */
const MAX_REMEMBERED = 10_000;

/** Counts requests in this copy of the server only. Several copies let through as many times more. */
export class RateLimit {
  readonly #most: number;
  readonly #counts = new Map<string, { count: number; until: number }>();

  constructor(most: number) {
    this.#most = most;
  }

  /** Counts one more, and says whether it is still allowed. */
  allows(who: string, now = Date.now()): boolean {
    const current = this.#counts.get(who);
    if (current && current.until > now) return ++current.count <= this.#most;
    this.#counts.delete(who);
    this.#counts.set(who, { count: 1, until: now + MINUTE_MS });
    // The one whose minute began first comes first.
    if (this.#counts.size > MAX_REMEMBERED) this.#counts.delete(this.#counts.keys().next().value!);
    return true;
  }

  get remembered(): number {
    return this.#counts.size;
  }
}

/** One customer line has 2^64 addresses of IPv6, so those count as one. */
export function network(address: string): string {
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, '');
  if (!isIPv6(plain)) return plain.slice(0, 100);
  const [before = '', after] = plain.toLowerCase().split('%')[0]!.split('::');
  const [head, tail] = [before, after ?? ''].map((part) => (part === '' ? [] : part.split(':')));
  const zeros = after === undefined ? 0 : 8 - head!.length - tail!.length;
  const groups = [...head!, ...Array<string>(Math.max(0, zeros)).fill('0'), ...tail!];
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':');
}

/**
 * Runs one piece of work after another, because each may need several hundred
 * MB for a moment. Projects take turns, so that one with much to do keeps
 * another waiting for one piece and not for all. Who hung up is passed over.
 */
export function turns(limits: Limits) {
  const queues = new Map<string, (() => Promise<void>)[]>();
  let isBusy = false;

  async function work(): Promise<void> {
    if (isBusy) return;
    isBusy = true;
    for (let first = queues.entries().next(); !first.done; first = queues.entries().next()) {
      const [project, waiting] = first.value;
      const next = waiting.shift()!;
      // To the end of the line, if there is more.
      queues.delete(project);
      if (waiting.length > 0) queues.set(project, waiting);
      await next();
    }
    isBusy = false;
  }

  return <T>(project: string, response: ServerResponse, job: () => Promise<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      const waiting = queues.get(project) ?? [];
      if (waiting.length >= limits.waiting) return reject(overLimit.waiting());
      waiting.push(async () => {
        if (response.destroyed) return reject(new HttpError(499, 'They hung up'));
        await job().then(resolve, reject);
      });
      queues.set(project, waiting);
      void work();
    });
}
