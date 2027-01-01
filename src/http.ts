/** Asks a service for JSON, and waits when it is busy. */
import { messageOf } from './message-of.js';
import { UsageError } from './usage-error.js';

const TIMEOUT_MS = 60_000;
const TRIES = 5;
const LONGEST_WAIT_S = 60;

export interface Answer {
  status: number;
  /** Undefined when it is not JSON. */
  body: any;
  /** The start of it, for a message. */
  said: string;
  headers: Headers;
}

/** With `send`, it posts that. */
export async function getJson(url: string, headers: Record<string, string>, send?: unknown): Promise<Answer> {
  for (let tried = 1; ; tried++) {
    let response: Response;
    let text: string;
    try {
      // A redirect could take the key to another host.
      response = await fetch(url, {
        ...(send === undefined ? {} : { method: 'POST', body: JSON.stringify(send) }),
        headers: { ...headers, ...(send === undefined ? {} : { 'content-type': 'application/json' }) },
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await response.text();
    } catch (error) {
      // `fetch failed` alone says nothing. The cause does: ECONNREFUSED, a certificate, a name.
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
      throw new UsageError(`${new URL(url).origin} did not answer: ${(cause as { code?: string }).code ?? messageOf(cause)}`);
    }
    if (response.status === 429 && tried < TRIES) {
      const asked = Number(response.headers.get('retry-after'));
      await new Promise((resolve) => setTimeout(resolve, 1000 * Math.min(asked > 0 ? asked : 2 ** tried, LONGEST_WAIT_S)));
      continue;
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      // Said by its status.
    }
    return { status: response.status, body, said: text.slice(0, 200), headers: response.headers };
  }
}
