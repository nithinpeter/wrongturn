import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

import { compareView, isSavedRun, PAGE_HEADERS, runView, type SavedRun, viewerPage } from 'wrongturn/viewer';

import { newApiKey, Sessions, sha256 } from './auth.js';
import { type Database, migrate, Store } from './db.js';
import { loginPage, messagePage, projectsPage, settingsPage } from './pages.js';

const MAX_FORM_BYTES = 10_000;
/** As sent, and unpacked. A run of 33 cases is about 0.3 MB. */
const MAX_RUN_BYTES = 20_000_000;
const MAX_UNPACKED_BYTES = 80_000_000;
const LISTED_RUNS = 200;
const PROJECT_NAME = /^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$/;
/** Where signing in may lead: this server's own pages. */
const NEXT = /^\/p\/[a-z0-9-]+\/(settings)?$/;
const RUN_ID = /^[\w.-]{1,100}$/;

/** Like the viewer's, for pages that have forms and no script. */
const FORM_HEADERS = {
  ...PAGE_HEADERS,
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  // With none at all, a form would not say where it was sent from.
  'referrer-policy': 'same-origin',
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, `Larger than the ${limit / 1_000_000} MB this server takes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readRun(request: IncomingMessage): Promise<SavedRun> {
  let body = await readBody(request, MAX_RUN_BYTES);
  if (request.headers['content-encoding'] === 'gzip') {
    body = await promisify(gunzip)(body, { maxOutputLength: MAX_UNPACKED_BYTES }).catch(() => {
      throw new HttpError(400, 'Could not unpack the run, or it is too large');
    });
  }

  let run: unknown;
  try {
    run = JSON.parse(body.toString('utf8'));
  } catch {
    throw new HttpError(400, 'Not JSON');
  }
  if (!isSavedRun(run)) throw new HttpError(400, 'Not a run in a format this server reads. Is the server up to date?');
  if (!RUN_ID.test(run.id ?? '') || Number.isNaN(Date.parse(run.startedAt))) {
    throw new HttpError(400, 'The run has no valid id or start time');
  }
  try {
    runView(run);
  } catch {
    throw new HttpError(400, 'The results of the run are incomplete');
  }
  return run;
}

function cookie(request: IncomingMessage, name: string): string | undefined {
  const pairs = (request.headers.cookie ?? '').split(';').map((pair) => pair.trim().split('='));
  return pairs.find(([key]) => key === name)?.[1];
}

/** Behind a proxy, the address the browser used is in the forwarded headers. */
function originOf(request: IncomingMessage): string {
  const forwarded = String(request.headers['x-forwarded-proto'] ?? '').split(',')[0]!.trim();
  return `${forwarded === 'https' ? 'https' : 'http'}://${request.headers.host}`;
}

/** Whether a form was sent from this server's own pages, and not from another site in the same browser. */
function fromHere(request: IncomingMessage): boolean {
  const site = request.headers['sec-fetch-site'];
  if (site !== undefined) return site === 'same-origin';
  const { origin, host } = request.headers;
  return origin !== undefined && URL.canParse(origin) && new URL(origin).host === host;
}

const SESSION = 'wrongturn_session';

export async function createApp({ db, password }: { db: Database; password: string }): Promise<Server> {
  await migrate(db);
  const store = new Store(db);
  const sessions = new Sessions(password, await store.setting('session_secret', randomBytes(32).toString('hex')));

  function sendJson(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { ...PAGE_HEADERS, 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
  }
  function sendPage(response: ServerResponse, status: number, body: string, headers: object = FORM_HEADERS): void {
    response.writeHead(status, { ...headers, 'content-type': 'text/html; charset=utf-8' });
    response.end(body);
  }
  function redirect(response: ServerResponse, location: string): void {
    response.writeHead(303, { location, 'cache-control': 'no-store' });
    response.end();
  }
  function setSession(request: IncomingMessage, response: ServerResponse, token: string, maxAge: number): void {
    const secure = originOf(request).startsWith('https:') ? '; Secure' : '';
    response.setHeader('set-cookie', `${SESSION}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
  }

  async function receiveRun(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const key = request.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
    const project = key && (await store.projectOfKey(sha256(key)));
    if (!project) throw new HttpError(401, 'The API key is not valid. It may have been revoked');

    const run = await readRun(request);
    await store.saveRun(project.id, run);
    sendJson(response, 201, { path: `/p/${project.name}/#/run/${encodeURIComponent(run.id)}` });
  }

  async function signIn(request: IncomingMessage, response: ServerResponse, next: string): Promise<void> {
    if (sessions.blocked()) {
      return sendPage(response, 429, loginPage('Too many wrong passwords. Wait a minute and try again.'));
    }
    const form = new URLSearchParams((await readBody(request, MAX_FORM_BYTES)).toString('utf8'));
    if (!sessions.accepts(form.get('password') ?? '')) {
      return sendPage(response, 401, loginPage('That password is not right.'));
    }
    const { token, maxAge } = sessions.create();
    setSession(request, response, token, maxAge);
    // The browser adds what was after the `#`.
    redirect(response, NEXT.test(next) ? next : '/');
  }

  /** What the viewer's page asks for. */
  async function viewerApi(project: number, what: string, query: URLSearchParams): Promise<unknown> {
    const run = (name: string) => store.run(project, query.get(name) ?? '');
    if (what === 'runs') return { ...(await store.runs(project, LISTED_RUNS)), unreadable: [] };
    if (what === 'run') {
      const found = await run('id');
      return found && runView(found);
    }
    if (what === 'compare') {
      const [before, after] = await Promise.all([run('before'), run('after')]);
      return before && after && compareView(before, after);
    }
    return undefined;
  }

  async function inProject(
    request: IncomingMessage,
    response: ServerResponse,
    name: string,
    path: string,
    query: URLSearchParams
  ): Promise<void> {
    const project = await store.projectId(name);
    if (project === undefined) throw new HttpError(404, 'There is no such project');

    if (request.method === 'GET') {
      if (path === '') return sendPage(response, 200, viewerPage(name), PAGE_HEADERS);
      if (path === 'settings') return sendPage(response, 200, settingsPage(name, await store.keys(project)));
      const found = path.startsWith('api/') ? await viewerApi(project, path.slice('api/'.length), query) : undefined;
      if (found !== undefined) return sendJson(response, 200, found);
      throw new HttpError(404, 'There is nothing here');
    }

    const form = new URLSearchParams((await readBody(request, MAX_FORM_BYTES)).toString('utf8'));
    if (path === 'keys') {
      const key = newApiKey();
      const label = (form.get('name') ?? '').trim().slice(0, 60) || 'Unnamed';
      await store.addKey(project, label, sha256(key), key.slice(0, 8));
      const created = { key, origin: originOf(request) };
      return sendPage(response, 201, settingsPage(name, await store.keys(project), { created }));
    }
    const revoked = path.match(/^keys\/(\d{1,9})\/delete$/)?.[1];
    if (revoked) {
      await store.deleteKey(project, Number(revoked));
      return redirect(response, `/p/${name}/settings`);
    }
    if (path === 'delete') {
      if (form.get('confirm') !== name) {
        const error = 'That is not the name of this project, so nothing was deleted.';
        return sendPage(response, 400, settingsPage(name, await store.keys(project), { error }));
      }
      await store.deleteProject(project);
      return redirect(response, '/');
    }
    throw new HttpError(404, 'There is nothing here');
  }

  async function createProject(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const form = new URLSearchParams((await readBody(request, MAX_FORM_BYTES)).toString('utf8'));
    const name = (form.get('name') ?? '').trim();
    const error = !PROJECT_NAME.test(name)
      ? 'Use up to 60 lowercase letters, numbers and dashes, such as support-agent.'
      : (await store.createProject(name))
        ? undefined
        : `There is already a project called ${name}.`;
    if (error) return sendPage(response, 400, projectsPage(await store.projects(), error));
    // A key is what it needs next.
    redirect(response, `/p/${name}/settings`);
  }

  async function handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const { pathname } = url;
    const route = `${request.method} ${pathname}`;

    if (route === 'GET /healthz') {
      await db.query('SELECT 1');
      return sendJson(response, 200, { ok: true });
    }
    if (route === 'POST /api/runs') return receiveRun(request, response);

    if (request.method !== 'GET' && request.method !== 'POST') throw new HttpError(405, 'That cannot be done here');
    if (request.method === 'POST' && !fromHere(request)) throw new HttpError(403, 'That form came from another site');
    if (route === 'GET /login') return sendPage(response, 200, loginPage());
    if (route === 'POST /login') return signIn(request, response, url.searchParams.get('next') ?? '');

    if (!sessions.valid(cookie(request, SESSION))) {
      if (pathname.includes('/api/')) throw new HttpError(401, 'Sign in first');
      return redirect(response, NEXT.test(pathname) ? `/login?next=${encodeURIComponent(pathname)}` : '/login');
    }

    if (route === 'POST /logout') {
      setSession(request, response, '', 0);
      return redirect(response, '/login');
    }
    if (route === 'GET /') return sendPage(response, 200, projectsPage(await store.projects()));
    if (route === 'POST /projects') return createProject(request, response);

    const [, name, path] = pathname.match(/^\/p\/([a-z0-9-]+)\/(.*)$/) ?? [];
    if (name === undefined || path === undefined) throw new HttpError(404, 'There is nothing here');
    return inProject(request, response, name, path, url.searchParams);
  }

  return createServer(async (request, response) => {
    const url = URL.parse(request.url ?? '/', 'http://localhost') ?? new URL('http://localhost/');
    try {
      await handle(request, response, url);
    } catch (error) {
      const known = error instanceof HttpError;
      // The path only: a query or a body may hold what customers wrote.
      if (!known) console.error(`${request.method} ${url.pathname}:`, error);
      const status = known ? error.status : 500;
      const message = known ? error.message : 'Something went wrong on the server. Its log says what.';
      if (response.headersSent) return void response.destroy();
      // What is left of a body that was refused is not read.
      if (!request.complete) response.setHeader('connection', 'close');
      if (url.pathname.includes('/api/') || url.pathname === '/healthz') return sendJson(response, status, { error: message });
      sendPage(response, status, messagePage(status === 404 ? 'Not found' : 'That did not work', `${message}.`.replace(/\.\.$/, '.')));
    }
  });
}
