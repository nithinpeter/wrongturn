import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

import { compareView, isSavedRun, PAGE_HEADERS, runView, type SavedRun, viewerPage } from 'wrongturn/viewer';

import { newApiKey, type Person, Sessions, sha256 } from './auth.js';
import { type Access, type Database, migrate, Store } from './db.js';
import { activityPage, loginPage, messagePage, type NewKey, projectsPage, settingsPage } from './pages.js';
import { type Attempt, Sso, type SsoSettings } from './sso.js';

const MAX_FORM_BYTES = 10_000;
/** As sent, and unpacked. A run of 33 cases is about 0.3 MB. */
const MAX_RUN_BYTES = 20_000_000;
const MAX_UNPACKED_BYTES = 80_000_000;
const LISTED_RUNS = 500;
const LISTED_ACTIVITY = 500;
const SSO_ATTEMPT_MS = 10 * 60 * 1000;
const PROJECT_NAME = /^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$/;
/** Where signing in may lead: this server's own pages. */
const NEXT = /^\/p\/[a-z0-9-]+\/(settings|run\/[\w.-]{1,100})?$/;
const RUN_ID = /^[\w.-]{1,100}$/;
const MEMBER = /^[^@\s]*@[^@\s]+$/;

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
const ATTEMPT = 'wrongturn_attempt';

export interface AppOptions {
  db: Database;
  /** Lets in an admin. Needed unless there is `sso`. */
  password?: string;
  sso?: SsoSettings;
  /** Addresses that see and manage every project. */
  admins?: string[];
  /** Companies whose people may sign in and make projects, such as `acme.com`. Members may always sign in. */
  domains?: string[];
}

export async function createApp({ db, password, sso: ssoSettings, admins = [], domains = [] }: AppOptions): Promise<Server> {
  await migrate(db);
  const store = new Store(db);
  const sso = ssoSettings && new Sso(ssoSettings);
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
  function setCookie(request: IncomingMessage, response: ServerResponse, name: string, value: string, maxAge: number): void {
    const secure = addressOf(request).startsWith('https:') ? '; Secure' : '';
    response.appendHeader('set-cookie', `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
  }
  function startSession(request: IncomingMessage, response: ServerResponse, person: Person): void {
    const { token, maxAge } = sessions.create(person);
    setCookie(request, response, SESSION, token, maxAge);
  }
  const addressOf = (request: IncomingMessage) => ssoSettings?.publicUrl ?? originOf(request);
  /** The password makes an admin. */
  const isAdmin = ({ email }: Person) => email === undefined || admins.includes(email);
  const nameOf = ({ email }: Person) => email ?? 'admin password';
  const login = (next: string, error?: string) =>
    loginPage({ error, password: password !== undefined, sso: sso && `/login/sso?next=${encodeURIComponent(next)}` });

  function mayMakeProjects({ email }: Person): boolean {
    return email === undefined || admins.includes(email) || domains.includes(email.slice(email.lastIndexOf('@') + 1));
  }

  async function projectOfKey(request: IncomingMessage) {
    const key = request.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
    const project = key && (await store.projectOfKey(sha256(key)));
    if (!project) throw new HttpError(401, 'The API key is not valid. It may have been revoked');
    return project;
  }

  /** The run that a pull request is compared with. */
  async function sendBaseline(request: IncomingMessage, response: ServerResponse, query: URLSearchParams): Promise<void> {
    const project = await projectOfKey(request);
    if (!project.canRead) {
      throw new HttpError(403, `This key can only send runs. Make one that can also read them in the settings of ${project.name}`);
    }
    const [branch, model, evals] = [query.get('branch') ?? '', query.get('model') ?? 'production', query.getAll('eval')];
    const run = await store.baseline(project.id, branch, evals, model);
    if (!run) {
      throw new HttpError(404, `${project.name} has no run of ${evals.join(', ')} on branch ${branch} with model ${model}. Run the evals there first`);
    }
    sendJson(response, 200, run);
  }

  async function receiveRun(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const project = await projectOfKey(request);

    const run = await readRun(request);
    await store.saveRun(project.id, run);
    sendJson(response, 201, { path: `/p/${project.name}/run/${run.id}` });
  }

  async function signIn(request: IncomingMessage, response: ServerResponse, next: string): Promise<void> {
    if (sessions.blocked()) {
      return sendPage(response, 429, login(next, 'Too many wrong passwords. Wait a minute and try again.'));
    }
    const form = new URLSearchParams((await readBody(request, MAX_FORM_BYTES)).toString('utf8'));
    if (!sessions.accepts(form.get('password') ?? '')) {
      return sendPage(response, 401, login(next, 'That password is not right.'));
    }
    startSession(request, response, {});
    await store.note(nameOf({}), null, 'signed in');
    // The browser adds what was after the `#`.
    redirect(response, next || '/');
  }

  async function beginSso(request: IncomingMessage, response: ServerResponse, next: string): Promise<void> {
    if (!sso) throw new HttpError(404, 'There is nothing here');
    const { url, attempt } = await sso.begin(next);
    setCookie(request, response, ATTEMPT, sessions.seal('attempt', attempt, SSO_ATTEMPT_MS), SSO_ATTEMPT_MS / 1000);
    redirect(response, url);
  }

  async function finishSso(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const attempt = sessions.open<Attempt>('attempt', cookie(request, ATTEMPT));
    if (!sso || !attempt) return sendPage(response, 400, login('', 'That took too long. Try again.'));
    setCookie(request, response, ATTEMPT, '', 0);

    let email: string;
    try {
      email = await sso.finish(url.search, attempt);
    } catch (error) {
      console.error('Company sign-in failed:', error instanceof Error ? error.message : error);
      return sendPage(response, 401, login(attempt.next, 'Your company account could not be checked. The log of the server says why.'));
    }
    if (!mayMakeProjects({ email }) && !(await store.isMember(email))) {
      await store.note(email, null, 'was refused: not a member of any project');
      return sendPage(response, 403, login('', `${email} has no access here. Ask a manager of the project to add you.`));
    }
    startSession(request, response, { email });
    await store.note(email, null, 'signed in');
    redirect(response, attempt.next || '/');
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
    person: Person,
    { name, path, query }: { name: string; path: string; query: URLSearchParams }
  ): Promise<void> {
    const project = await store.projectId(name);
    const access: Access | undefined =
      project === undefined ? undefined : isAdmin(person) ? 'manage' : await store.access(project, person.email!);
    // The same answer for both, so that nobody learns the names of others' projects.
    if (project === undefined || !access) throw new HttpError(404, 'There is no such project, or you are not a member of it');

    const note = (what: string) => store.note(nameOf(person), name, what);
    const settings = async (extra: { created?: NewKey; error?: string } = {}) =>
      settingsPage(name, {
        keys: await store.keys(project),
        members: await store.members(project),
        sso: sso !== undefined,
        ...extra,
      });
    const forManagers = () => {
      if (access !== 'manage') throw new HttpError(403, 'Only managers of this project can do that');
    };

    if (request.method === 'GET') {
      if (path === '') return sendPage(response, 200, viewerPage(name), PAGE_HEADERS);
      if (path === 'settings') {
        forManagers();
        return sendPage(response, 200, await settings());
      }
      // The address that is shared. It survives a company's sign-in page, which drops what is after a `#`.
      if (path.startsWith('run/')) return redirect(response, `/p/${name}/#/run/${encodeURIComponent(path.slice('run/'.length))}`);
      const found = path.startsWith('api/') ? await viewerApi(project, path.slice('api/'.length), query) : undefined;
      if (found !== undefined) return sendJson(response, 200, found);
      throw new HttpError(404, 'There is nothing here');
    }

    forManagers();
    const form = new URLSearchParams((await readBody(request, MAX_FORM_BYTES)).toString('utf8'));
    const done = () => redirect(response, `/p/${name}/settings`);

    if (path === 'keys') {
      const key = newApiKey();
      const label = (form.get('name') ?? '').trim().slice(0, 60) || 'Unnamed';
      const canRead = form.has('read');
      await store.addKey(project, { name: label, hash: sha256(key), prefix: key.slice(0, 8), canRead });
      await note(`made the API key ${label}${canRead ? ', which can read runs' : ''}`);
      return sendPage(response, 201, await settings({ created: { key, origin: addressOf(request) } }));
    }
    const revoked = path.match(/^keys\/(\d{1,9})\/delete$/)?.[1];
    if (revoked) {
      const key = (await store.keys(project)).find(({ id }) => id === Number(revoked));
      if (key) {
        await store.deleteKey(project, key.id);
        await note(`revoked the API key ${key.name}`);
      }
      return done();
    }
    if (path === 'members' || path === 'members/remove') {
      const email = (form.get('email') ?? '').trim().toLowerCase();
      if (!MEMBER.test(email) || email.length > 200) {
        return sendPage(response, 400, await settings({ error: 'Use an email address, or @company.com for everyone there.' }));
      }
      if (path === 'members/remove') {
        await store.removeMember(project, email);
        await note(`removed ${email}`);
      } else {
        await store.setMember(project, email, form.has('manages'));
        await note(`let ${email} ${form.has('manages') ? 'manage' : 'view'}`);
      }
      return done();
    }
    if (path === 'runs/delete') {
      const id = (form.get('id') ?? '').trim();
      if (!(await store.deleteRun(project, id))) {
        return sendPage(response, 400, await settings({ error: 'There is no run with that id, so nothing was deleted.' }));
      }
      await note(`deleted the run ${id}`);
      return done();
    }
    if (path === 'delete') {
      if (form.get('confirm') !== name) {
        const error = 'That is not the name of this project, so nothing was deleted.';
        return sendPage(response, 400, await settings({ error }));
      }
      await store.deleteProject(project);
      await note('deleted the project');
      return redirect(response, '/');
    }
    throw new HttpError(404, 'There is nothing here');
  }

  async function projectsFor(person: Person, error?: string): Promise<string> {
    const admin = isAdmin(person);
    return projectsPage(await store.projects(admin ? undefined : person.email), { error, admin });
  }

  async function createProject(request: IncomingMessage, response: ServerResponse, person: Person): Promise<void> {
    if (!mayMakeProjects(person)) throw new HttpError(403, 'Ask an admin to make projects');
    const form = new URLSearchParams((await readBody(request, MAX_FORM_BYTES)).toString('utf8'));
    const name = (form.get('name') ?? '').trim();
    const error = !PROJECT_NAME.test(name)
      ? 'Use up to 60 lowercase letters, numbers and dashes, such as support-agent.'
      : (await store.createProject(name))
        ? undefined
        : `There is already a project called ${name}.`;
    if (error) return sendPage(response, 400, await projectsFor(person, error));

    await store.note(nameOf(person), name, 'made the project');
    if (person.email) await store.setMember((await store.projectId(name))!, person.email, true);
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
    if (route === 'GET /api/baseline') return sendBaseline(request, response, url.searchParams);

    if (request.method !== 'GET' && request.method !== 'POST') throw new HttpError(405, 'That cannot be done here');
    if (request.method === 'POST' && !fromHere(request)) throw new HttpError(403, 'That form came from another site');
    const wanted = url.searchParams.get('next') ?? '';
    const next = NEXT.test(wanted) ? wanted : '';
    if (route === 'GET /login') return sendPage(response, 200, login(next));
    if (route === 'POST /login') return signIn(request, response, next);
    if (route === 'GET /login/sso') return beginSso(request, response, next);
    if (route === 'GET /login/callback') return finishSso(request, response, url);

    const person = sessions.person(cookie(request, SESSION));
    if (!person) {
      if (pathname.includes('/api/')) throw new HttpError(401, 'Sign in first');
      return redirect(response, NEXT.test(pathname) ? `/login?next=${encodeURIComponent(pathname)}` : '/login');
    }

    if (route === 'POST /logout') {
      setCookie(request, response, SESSION, '', 0);
      return redirect(response, '/login');
    }
    if (route === 'GET /') return sendPage(response, 200, await projectsFor(person));
    if (route === 'POST /projects') return createProject(request, response, person);
    if (route === 'GET /activity' && isAdmin(person)) return sendPage(response, 200, activityPage(await store.activity(LISTED_ACTIVITY)));

    const [, name, path] = pathname.match(/^\/p\/([a-z0-9-]+)\/(.*)$/) ?? [];
    if (name === undefined || path === undefined) throw new HttpError(404, 'There is nothing here');
    return inProject(request, response, person, { name, path, query: url.searchParams });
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
