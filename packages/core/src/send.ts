/** Sends a run to a self-hosted server. */
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

import { messageOf } from './message-of.js';
import { originalFetch } from './originals.js';
import { UsageError } from './usage-error.js';

const TIMEOUT_MS = 60_000;

export interface Destination {
  url: string;
  key: string;
}

/** From WRONGTURN_URL and WRONGTURN_API_KEY. Undefined when neither is set. */
export function destination(env: NodeJS.ProcessEnv = process.env): Destination | undefined {
  const { WRONGTURN_URL: url, WRONGTURN_API_KEY: key } = env;
  if (!url && !key) return undefined;
  if (!url || !key) throw new UsageError('Set both WRONGTURN_URL and WRONGTURN_API_KEY, or neither');
  if (!/^https?:\/\//.test(url)) throw new UsageError(`WRONGTURN_URL needs https:// or http://, got "${url}"`);
  return { url: url.replace(/\/+$/, ''), key };
}

async function reach(url: string, path: string, request: RequestInit): Promise<Response> {
  try {
    // Following a redirect would turn a POST into a GET, or take the run to another host.
    return await originalFetch(url + path, { ...request, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    // `fetch failed` alone says nothing. The cause does: ECONNREFUSED, a certificate, a name.
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const { code } = cause as { code?: string };
    throw new UsageError(`${url} did not answer: ${code ?? messageOf(cause)}`);
  }
}

/** The newest run of a branch, for `--compare server:main`, or one run by its id. */
export async function fetchBaseline(
  { url, key }: Destination,
  wanted: { branch: string; evals: readonly string[]; model: string } | { run: string }
): Promise<unknown> {
  const query = new URLSearchParams('run' in wanted ? wanted : { branch: wanted.branch, model: wanted.model });
  if ('evals' in wanted) for (const name of wanted.evals) query.append('eval', name);
  const response = await reach(url, `/api/baseline?${query}`, { headers: { authorization: `Bearer ${key}` } });
  const body = await response.json().catch(() => undefined);
  if (response.ok) return body;
  throw new UsageError((body as { error?: string } | undefined)?.error ?? `${url} answered ${response.status}`);
}

/** Takes a run as JSON and returns the address to see it at. */
export async function sendRun({ url, key }: Destination, run: string): Promise<string> {
  const response = await reach(url, '/api/runs', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      'content-encoding': 'gzip',
    },
    body: new Uint8Array(await promisify(gzip)(run)),
  });

  if (response.status >= 300 && response.status < 400) {
    throw new Error(`${url} redirects to ${response.headers.get('location')}. Use that address in WRONGTURN_URL`);
  }
  const body = (await response.json().catch(() => ({}))) as { path?: string; error?: string };
  if (!response.ok || !body.path) throw new Error(body.error ?? `${url} answered ${response.status}`);
  return url + body.path;
}
