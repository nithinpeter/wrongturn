/** `wrongturn view`: the saved runs as a page, served to this machine only. */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';

import { compareResults } from './compare.js';
import { messageOf } from './message-of.js';
import { readSaved, type RunInfo, type SavedRun, STORE } from './saved-run.js';
import { summarise, type Summary } from './summary.js';

const PAGE = new URL('../view/index.html', import.meta.url);
const LOCAL_NAMES = ['localhost', '127.0.0.1'];

interface ListedRun extends RunInfo {
  evals: { name: string; model: string; cases: number; runs: number; failedCases: number; summary: Summary }[];
}

/** Judges do not count: their scores move between runs of unchanged code. */
function failedCases({ cases }: SavedRun['results'][number]): number {
  return cases.filter(({ runs }) =>
    runs.some((run) => run.error !== undefined || run.scores.some(({ kind, score }) => kind === 'check' && score < 1))
  ).length;
}

function listed({ results, ...info }: SavedRun): ListedRun {
  return {
    ...info,
    evals: results.map((result) => ({
      name: result.name,
      model: result.model,
      cases: result.cases.length,
      runs: result.cases.reduce((sum, { runs }) => sum + runs.length, 0),
      failedCases: failedCases(result),
      summary: summarise(result.cases),
    })),
  };
}

/** The saved runs of one project. Reads the directory each time, so a new run shows without a restart. */
class History {
  readonly #directory: string;
  readonly #cache = new Map<string, { changedAt: number; run: ListedRun }>();

  constructor(directory: string) {
    this.#directory = directory;
  }

  #ids(): string[] {
    if (!existsSync(this.#directory)) return [];
    return readdirSync(this.#directory)
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length))
      .sort()
      .reverse();
  }

  list(): { runs: ListedRun[]; unreadable: string[] } {
    const runs: ListedRun[] = [];
    const unreadable: string[] = [];

    for (const id of this.#ids()) {
      const file = join(this.#directory, `${id}.json`);
      try {
        const changedAt = statSync(file).mtimeMs;
        const cached = this.#cache.get(id);
        const run = cached?.changedAt === changedAt ? cached.run : { ...listed(readSaved(file)), id };
        this.#cache.set(id, { changedAt, run });
        runs.push(run);
      } catch {
        // One bad file, perhaps still being written, must not hide the others.
        unreadable.push(`${id}.json`);
      }
    }
    return { runs, unreadable };
  }

  /** Only ids that are in the directory, so that a request cannot name another file. */
  get(id: string | null): SavedRun | undefined {
    if (id === null || !this.#ids().includes(id)) return undefined;
    return readSaved(join(this.#directory, `${id}.json`));
  }
}

function send(response: ServerResponse, status: number, type: string, body: string): void {
  response.writeHead(status, {
    'content-type': `${type}; charset=utf-8`,
    'cache-control': 'no-store',
    // The page shows text from customers and models. It may run its own script and talk to this server.
    'content-security-policy':
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  response.end(body);
}

export function viewServer(directory = join(STORE, 'runs')): Server {
  const history = new History(directory);

  function answer(url: URL): unknown {
    const run = (name: string) => history.get(url.searchParams.get(name));

    if (url.pathname === '/api/runs') return history.list();
    if (url.pathname === '/api/run') return run('id');
    if (url.pathname === '/api/compare') {
      const [before, after] = [run('before'), run('after')];
      if (!before || !after) return undefined;
      return after.results.flatMap((result) => {
        const earlier = before.results.find(({ name }) => name === result.name);
        return earlier ? [{ name: result.name, ...compareResults(earlier, result) }] : [];
      });
    }
    return undefined;
  }

  return createServer((request, response) => {
    // Another site can point its own name at this address. The name it asked for gives it away.
    const host = request.headers.host?.replace(/:\d+$/, '') ?? '';
    if (!LOCAL_NAMES.includes(host)) return send(response, 403, 'text/plain', 'Only from this machine');

    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname === '/') return send(response, 200, 'text/html', readFileSync(PAGE, 'utf8'));

      const found = answer(url);
      if (found === undefined) return send(response, 404, 'application/json', '{"error":"Not found"}');
      send(response, 200, 'application/json', JSON.stringify(found));
    } catch (error) {
      send(response, 500, 'application/json', JSON.stringify({ error: messageOf(error) }));
    }
  });
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : port);
    });
  });
}

/** Starts the server and returns its address. Without a `port`, any free one will do when the usual is taken. */
export async function startView(port?: number): Promise<string> {
  const server = viewServer();
  const taken = (error: NodeJS.ErrnoException) => {
    if (port !== undefined || error.code !== 'EADDRINUSE') throw error;
    return listen(server, 0);
  };
  return `http://localhost:${await listen(server, port ?? 4747).catch(taken)}`;
}

export function openBrowser(url: string): void {
  const [command, ...args] =
    process.platform === 'darwin'
      ? ['open', url]
      : process.platform === 'win32'
        ? ['cmd', '/c', 'start', '', url]
        : ['xdg-open', url];
  // The address is printed too, so a machine without a browser loses nothing.
  spawn(command!, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}
