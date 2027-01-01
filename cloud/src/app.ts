/** The server: which address does what, and who may. Every route says who when it is listed, so none can forget to ask. */
import { randomBytes } from 'node:crypto';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { devProfile, type Profile, type Verify } from './auth.js';
import { addressOf, cookie, fromHere, HttpError, readBody } from './http.js';
import { type Limits, LIMITS, network, overLimit, RateLimit, turns } from './limits.js';
import type { Database } from './migrate.js';
import { oneLine, safeNext } from './names.js';
import { conversationPage } from './pages/conversation.js';
import { connectPage, type NewKeys } from './pages/connect.js';
import { brokenOf, dashboardPage, dayPage, type Filter, lateIn } from './pages/dashboard.js';
import { FILES } from './pages/files.js';
import type { Place } from './pages/html.js';
import { privacyPage, termsPage } from './pages/legal.js';
import { accountPage, invitePage, messagePage, newProjectPage, settingsPage } from './pages/people.js';
import { headersFor } from './pages/policy.js';
import type { PageName } from './pages/scripts.js';
import { signInPage } from './pages/sign-in.js';
import { type KeyKind, migrate, type Person, type Project, type Role, sha256, Store } from './store.js';
import { bringsJson, Traces, unpackReports, unpackSpans } from './traces.js';

const MAX_TRACE_BYTES = 10_000_000;
const MAX_REPORT_BYTES = 5_000_000;
const MAX_FORM_BYTES = 20_000;
const FORM_SECONDS = 10;
const BODY_SECONDS = 30;
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const KEY_SECONDS = 5 * 60;
/** On the dashboard. */
const DAYS_SHOWN = 30;
const DAY_MS = 86_400_000;

/** With Firebase, or for local work with any address. Never both. */
export type SignIn =
  | { verify: Verify; apiKey: string; authDomain: string; /** Deletes someone's account in Firebase, by its id there. */ forget?: (firebaseUid: string) => Promise<void> }
  | 'any address';

/** One line for the log. It says who by a number and not by an address, because the log outlives an account. */
export interface AuditEvent {
  who: string;
  project: string | null;
  what: string;
  address: string;
}

export interface AppOptions {
  db: Database;
  signIn: SignIn;
  /** Where people reach this server, without a slash at the end. */
  publicUrl: string;
  limits?: Partial<Limits>;
  /** How many proxies stand in front. Default 0. */
  proxies?: number;
  /** Gets every sign-in and change, never what a trace or a form says. */
  audit?: (event: AuditEvent) => void;
}

type Access = 'anyone' | 'signed in' | 'member' | 'owner' | 'send key' | 'check key';

interface Call {
  request: IncomingMessage;
  response: ServerResponse;
  query: URLSearchParams;
  /** The parts in braces of the route's path. */
  params: Record<string, string>;
  address: string;
  person: Person | undefined;
  /** What a form sent. Empty for everything else. */
  form: URLSearchParams;
}
type PersonCall = Call & { person: Person };
type ProjectCall = Call & { project: Project; traces: Traces };
type MemberCall = PersonCall & ProjectCall & { role: Role };

export interface Route {
  method: 'GET' | 'POST';
  path: string;
  access: Access;
  pattern: RegExp;
  run: (call: Call) => Promise<void>;
}

const PARTS: Record<string, string> = { project: '[a-z0-9]{10}', day: '\\d{4}-\\d\\d-\\d\\d', id: '\\d{1,9}', name: '[a-z0-9-]{1,40}\\.[a-z0-9]{1,5}' };
const patternOf = (path: string) => new RegExp(`^${path.replace(/\{(\w+)\}/g, (_, name: string) => `(?<${name}>${PARTS[name] ?? '[\\w-]{1,100}'})`)}$`);

/** The same for what is not there and for what is someone else's, so that nobody learns which projects there are. */
const notFound = () => new HttpError(404, 'There is no such page, or you do not have access to it');
/** Turned into a way to sign in. */
const signInFirst = () => new HttpError(401, 'Sign in first');
const sentence = (text: string) => (/[.?!]$/.test(text) ? text : `${text}.`);
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

export async function createApp(options: AppOptions): Promise<Server & { routes: readonly Route[] }> {
  const { db, signIn, publicUrl, proxies = 0, audit = () => {} } = options;
  await migrate(db);
  const limits: Limits = { ...LIMITS, ...options.limits };
  const store = new Store(db, limits);
  const inTurn = turns(limits);
  const [requests, signIns, perKey] = [new RateLimit(limits.perAddress), new RateLimit(limits.signInsPerAddress), new RateLimit(limits.perKey)];
  const secure = publicUrl.startsWith('https:');
  const routes: Route[] = [];

  // A browser takes a cookie with this prefix only from this very host, over HTTPS.
  const cookieName = (name: 'session' | 'keys') => `${secure ? '__Host-' : ''}wrongturn_${name}`;
  const setCookie = (response: ServerResponse, name: 'session' | 'keys', value: string, seconds: number) =>
    void response.appendHeader('set-cookie', `${cookieName(name)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? '; Secure' : ''}`);
  /** Also takes away pages that the browser kept or made ready, or Back would still show them. */
  const signOut = (response: ServerResponse): void => {
    setCookie(response, 'session', '', 0);
    setCookie(response, 'keys', '', 0);
    response.setHeader('clear-site-data', '"cache", "prefetchCache", "prerenderCache"');
  };
  const note = ({ person, address }: Call, project: Project | null, what: string, who = person ? `person ${person.id}` : 'someone') =>
    audit({ who, project: project?.slug ?? null, what, address });

  function sendPage({ request, response }: Pick<Call, 'request' | 'response'>, body: string, kind: PageName = 'plain', status = 200): void {
    // What is left of a body that was refused is not read.
    if (!request.complete) response.setHeader('connection', 'close');
    const headers = headersFor(kind, signIn === 'any address' ? undefined : signIn.authDomain);
    const accepts = String(request.headers['accept-encoding'] ?? '');
    const how = /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : undefined;
    // How small a page gets tells something about what is in it, so those with a new key or invite stay as they are.
    const hasSecret = (kind === 'connect' || kind === 'copy') && (request.method === 'POST' || cookie(request, cookieName('keys')) !== undefined);
    if (!how || hasSecret) return void response.writeHead(status, headers).end(body);
    const done = (error: Error | null, small: Buffer) => void response.writeHead(status, { ...headers, vary: 'accept-encoding', ...(!error && { 'content-encoding': how }) }).end(error ? body : small);
    if (how === 'br') brotliCompress(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }, done);
    else gzip(body, done);
  }
  function sendJson(response: ServerResponse, body: unknown, status = 200): void {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(body));
  }
  const redirect = (response: ServerResponse, location: string) => void response.writeHead(303, { location, 'cache-control': 'no-store' }).end();
  const placeOf = async (person: Person, project?: Project): Promise<Place> => ({ person, project, projects: await store.projects(person) });

  const add = (method: Route['method'], path: string, access: Access, run: Route['run']) => void routes.push({ method, path, access, pattern: patternOf(path), run });
  const anyone = (method: Route['method'], path: string, run: Route['run']) => add(method, path, 'anyone', run);
  const signedIn = (method: Route['method'], path: string, run: (call: PersonCall) => Promise<void>) =>
    add(method, path, 'signed in', async (call) => {
      if (!call.person) throw signInFirst();
      await run({ ...call, person: call.person });
    });
  const inProject = (needs: Role, method: Route['method'], path: string, run: (call: MemberCall) => Promise<void>) =>
    add(method, `/p/{project}${path}`, needs, async (call) => {
      const { person } = call;
      if (!person) throw signInFirst();
      const project = await store.project(person, call.params.project!);
      if (!project) throw notFound();
      if (needs === 'owner' && project.role !== 'owner') throw new HttpError(403, 'Only owners of this project can do that');
      await run({ ...call, person, project, role: project.role, traces: new Traces(db, project.id, limits) });
    });
  const withKey = (kind: KeyKind, method: Route['method'], path: string, run: (call: ProjectCall) => Promise<void>) =>
    add(method, path, `${kind} key`, async (call) => {
      const key = /^Bearer (\S{1,200})$/i.exec(call.request.headers.authorization ?? '')?.[1];
      if (key && !perKey.allows(sha256(key))) throw overLimit.requests('key');
      const project = key && (await store.projectOfKey(key, kind));
      if (!project) {
        const isOther = key?.startsWith(kind === 'send' ? 'wt_check_' : 'wt_send_');
        throw new HttpError(401, isOther ? `That key is for ${kind === 'send' ? 'checks' : 'sending traces'}. This needs the other one, from the settings of your project` : 'That key is not one of ours, or it was revoked');
      }
      await run({ ...call, project, traces: new Traces(db, project.id, limits) });
    });

  // Not /healthz, which Google's front end keeps for itself. A scheduler asks, so that old traces also go while nobody visits.
  anyone('GET', '/health', async ({ response }) => {
    await store.clean().catch((error: unknown) => console.error('Could not delete what is old:', error instanceof Error ? error.message : error));
    sendJson(response, { ok: true });
  });

  // The name says what is in it, so nobody has to ask for it twice.
  anyone('GET', '/files/{name}', async ({ params, response }) => {
    const file = FILES.get(`/files/${params.name}`);
    if (!file) throw notFound();
    response.writeHead(200, { 'content-type': file.type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' }).end(file.body);
  });

  // ---- What agents and CI use

  withKey('send', 'POST', '/v1/traces', async ({ request, response, project, traces }) => {
    const isJson = bringsJson(request);
    const sent = await readBody(request, MAX_TRACE_BYTES, BODY_SECONDS);
    await inTurn(project.slug, response, async () => traces.add(await unpackSpans(sent, request.headers['content-encoding'], isJson)));
    // Says that all of it was taken. In protobuf that is an empty message.
    response.writeHead(200, { 'content-type': isJson ? 'application/json' : 'application/x-protobuf' }).end(isJson ? '{}' : undefined);
  });
  withKey('check', 'GET', '/api/days/{day}', async ({ params, response, project, traces }) => {
    await inTurn(project.slug, response, async () => sendJson(response, { project: `/p/${project.slug}`, results: await traces.results(realDay(params.day!)) }));
  });
  withKey('check', 'GET', '/api/conversations/{trace}', async ({ params, response, project, traces }) => {
    const found = await inTurn(project.slug, response, () => traces.conversation(params.trace!));
    if (!found) throw new HttpError(404, 'There is no such conversation in the project of this key');
    sendJson(response, { project: `/p/${project.slug}`, agent: found.agent, conversation: found.one });
  });
  withKey('check', 'POST', '/api/reports', async ({ request, response, project, traces }) => {
    await traces.report(await unpackReports(await readBody(request, MAX_REPORT_BYTES, BODY_SECONDS)));
    sendJson(response, { project: `/p/${project.slug}` });
  });

  // ---- Coming in

  anyone('GET', '/', async (call) => {
    if (!call.person) return redirect(call.response, '/login');
    const [first] = await store.projects(call.person);
    redirect(call.response, first ? `/p/${first.slug}` : '/new');
  });
  anyone('GET', '/terms', async (call) => sendPage(call, termsPage()));
  anyone('GET', '/privacy', async (call) => sendPage(call, privacyPage()));
  anyone('GET', '/login', async (call) => {
    const next = safeNext(call.query.get('next'));
    if (call.person) return redirect(call.response, next || '/');
    sendPage(call, signInPage({ next, firebase: signIn === 'any address' ? null : signIn }), 'signIn');
  });

  /** Always a new session, so that nobody can plant one here beforehand. */
  async function startSession(call: Call, profile: Profile): Promise<void> {
    const before = cookie(call.request, cookieName('session'));
    if (before) await store.endSession(sha256(before));
    const token = randomBytes(32).toString('base64url');
    const id = await store.signIn(profile, sha256(token));
    setCookie(call.response, 'session', token, SESSION_SECONDS);
    note(call, null, 'signed in', `person ${id}`);
  }
  const countSignIn = ({ address }: Call) => {
    if (!signIns.allows(network(address))) throw overLimit.requests('address');
  };
  anyone('POST', '/login/firebase', async (call) => {
    if (signIn === 'any address') throw notFound();
    countSignIn(call);
    let sent: { idToken?: unknown; githubToken?: unknown; next?: unknown } | null;
    try {
      sent = JSON.parse((await readBody(call.request, MAX_FORM_BYTES, FORM_SECONDS)).toString('utf8'));
    } catch (error) {
      throw error instanceof HttpError ? error : new HttpError(400, 'Not JSON');
    }
    if (typeof sent?.idToken !== 'string') throw new HttpError(400, 'There is no idToken');
    await startSession(call, await signIn.verify(sent.idToken, typeof sent.githubToken === 'string' ? sent.githubToken : undefined));
    sendJson(call.response, { next: safeNext(sent.next) || '/' });
  });
  anyone('POST', '/login/dev', async (call) => {
    if (signIn !== 'any address') throw notFound();
    countSignIn(call);
    const form = new URLSearchParams((await readBody(call.request, MAX_FORM_BYTES, FORM_SECONDS)).toString('utf8'));
    const profile = devProfile(form.get('email') ?? '');
    if (!profile) throw new HttpError(400, 'That is not an email address');
    await startSession(call, profile);
    redirect(call.response, safeNext(form.get('next')) || '/');
  });
  anyone('POST', '/logout', async (call) => {
    const token = cookie(call.request, cookieName('session'));
    if (token) await store.endSession(sha256(token));
    signOut(call.response);
    redirect(call.response, '/');
  });

  signedIn('GET', '/account', async (call) => sendPage(call, accountPage(await placeOf(call.person))));
  signedIn('POST', '/account/sign-out', async (call) => {
    await store.endSessions(call.person);
    signOut(call.response);
    redirect(call.response, '/');
  });
  signedIn('POST', '/account/delete', async (call) => {
    await store.deleteAccount(call.person);
    note(call, null, 'deleted their account');
    if (signIn !== 'any address' && signIn.forget) {
      for (const uid of call.person.firebaseUids) await signIn.forget(uid).catch((error: unknown) => console.error('Could not delete an account in Firebase:', error instanceof Error ? error.message : error));
    }
    signOut(call.response);
    redirect(call.response, '/');
  });

  // ---- Projects

  /** New keys go to the next page in a cookie, because an address ends up in logs and a form that is sent again makes more. */
  const showKeys = (response: ServerResponse, slug: string, keys: NewKeys) => setCookie(response, 'keys', `${slug}.${keys.send ?? ''}.${keys.check ?? ''}`, KEY_SECONDS);
  function newKeys(request: IncomingMessage, slug: string): NewKeys {
    const [of, send, check] = (cookie(request, cookieName('keys')) ?? '').split('.');
    return of === slug ? { ...(send ? { send } : {}), ...(check ? { check } : {}) } : {};
  }
  function nameIn(form: URLSearchParams): string {
    const name = oneLine(form.get('name'), 60);
    if (name === '') throw new HttpError(400, 'Give the project a name');
    return name;
  }

  signedIn('GET', '/new', async (call) => sendPage(call, newProjectPage(await placeOf(call.person))));
  signedIn('POST', '/new', async (call) => {
    const { slug, keys } = await store.createProject(call.person, nameIn(call.form));
    note(call, { id: 0, slug, name: '' }, 'made the project');
    showKeys(call.response, slug, keys);
    redirect(call.response, `/p/${slug}/connect`);
  });

  const filterIn = (query: URLSearchParams): Filter => ({ agent: query.get('agent') ?? undefined, rule: query.get('rule') ?? undefined });
  inProject('member', 'GET', '', async (call) => {
    const { person, project, traces, response } = call;
    if (await traces.isEmpty()) return redirect(response, `/p/${project.slug}/connect`);
    const today = Date.now();
    const days = await inTurn(project.slug, response, () => traces.days(isoDay(today - (DAYS_SHOWN - 1) * DAY_MS), isoDay(today)));
    const all = Array.from({ length: DAYS_SHOWN }, (_, index) => isoDay(today - (DAYS_SHOWN - 1 - index) * DAY_MS));
    sendPage(call, dashboardPage(await placeOf(person, project), project, all, days, { ...filterIn(call.query), show: call.query.get('show') ?? undefined }), 'board');
  });
  inProject('member', 'GET', '/connect', async (call) => {
    const { person, project, traces, request } = call;
    sendPage(call, connectPage(await placeOf(person, project), project, { publicUrl, keys: newKeys(request, project.slug), isEmpty: await traces.isEmpty(), isChecked: await traces.isChecked() }), 'connect');
  });
  inProject('member', 'GET', '/day/{day}', async (call) => {
    const { person, project, role, traces, params, query, response } = call;
    const day = realDay(params.day!);
    const [found] = await inTurn(project.slug, response, () => traces.days(day, day));
    sendPage(call, dayPage(await placeOf(person, project), project, found ?? { day, lines: [], warnings: [], reports: [] }, await traces.near(day), { ...filterIn(query), show: query.get('show') ?? undefined }, role === 'owner'));
  });
  inProject('owner', 'POST', '/day/{day}/delete', async (call) => {
    await call.traces.deleteDay(realDay(call.params.day!));
    note(call, call.project, `deleted ${call.params.day}`);
    redirect(call.response, `/p/${call.project.slug}`);
  });
  inProject('member', 'GET', '/c/{trace}', async (call) => {
    const { person, project, traces, params, query, response } = call;
    const found = await inTurn(project.slug, response, () => traces.conversation(params.trace!));
    if (!found) throw notFound();
    const [day] = await inTurn(project.slug, response, () => traces.days(found.day, found.day));
    // What the dashboard lists, in its order. A day that waits to be put together is not waited for.
    const today = Date.now();
    const filter = filterIn(query);
    const broken = brokenOf(await traces.days(isoDay(today - (DAYS_SHOWN - 1) * DAY_MS), isoDay(today), true), filter);
    const at = broken.findIndex(({ traceId }) => traceId === found.one.traceId);
    const walk = at >= 0 ? { filter, at: at + 1, of: broken.length, before: broken[at - 1]?.traceId, after: broken[at + 1]?.traceId } : undefined;
    sendPage(call, conversationPage(await placeOf(person, project), project, { ...found, reports: day?.reports ?? [], late: day ? lateIn(day, found.agent) : 0, link: `${publicUrl}/p/${project.slug}/c/${found.one.traceId}`, walk }), 'talk');
  });

  inProject('member', 'GET', '/settings', async (call) => sendPage(call, await settings(call), 'copy'));
  const settings = async ({ person, project, role, traces, request }: MemberCall, invite?: string) =>
    settingsPage(await placeOf(person, project), project, { person, role, limits, invite, keys: await store.keys(project), newKeys: newKeys(request, project.slug), members: await store.members(project), bytes: await traces.bytes() });
  inProject('member', 'POST', '/settings/keys', async (call) => {
    const kind = call.form.get('kind');
    if (kind !== 'send' && kind !== 'check') throw new HttpError(400, 'A key is for sending traces or for checks');
    showKeys(call.response, call.project.slug, { [kind]: await store.addKey(call.person, call.project, kind) });
    note(call, call.project, `made a ${kind} key`);
    redirect(call.response, `/p/${call.project.slug}/settings`);
  });
  inProject('member', 'POST', '/settings/keys/{id}/revoke', async (call) => {
    await store.revokeKey(call.project, Number(call.params.id));
    note(call, call.project, `revoked key ${call.params.id}`);
    redirect(call.response, `/p/${call.project.slug}/settings`);
  });
  inProject('owner', 'POST', '/settings/invites', async (call) => {
    const token = await store.invite(call.person, call.project);
    note(call, call.project, 'made an invite');
    sendPage(call, await settings(call, `${publicUrl}/invite/${token}`), 'copy');
  });
  inProject('member', 'POST', '/settings/members/{id}/remove', async (call) => {
    const id = Number(call.params.id);
    await store.removeMember(call.person, call.project, id);
    note(call, call.project, `removed person ${id}`);
    redirect(call.response, id === call.person.id ? '/' : `/p/${call.project.slug}/settings`);
  });
  inProject('owner', 'POST', '/settings/members/{id}/owner', async (call) => {
    await store.makeOwner(call.person, call.project, Number(call.params.id));
    note(call, call.project, `made person ${call.params.id} an owner`);
    redirect(call.response, `/p/${call.project.slug}/settings`);
  });
  inProject('owner', 'POST', '/settings/name', async (call) => {
    await store.rename(call.person, call.project, nameIn(call.form));
    redirect(call.response, `/p/${call.project.slug}/settings`);
  });
  inProject('owner', 'POST', '/settings/delete', async (call) => {
    if (oneLine(call.form.get('name'), 60) !== call.project.name) throw new HttpError(400, 'That is not the name of the project, so nothing was deleted');
    await store.deleteProject(call.person, call.project);
    note(call, call.project, 'deleted the project');
    redirect(call.response, '/');
  });

  anyone('GET', '/invite/{token}', async (call) => {
    const project = await store.invitedTo(call.params.token!);
    if (!project) throw new HttpError(404, 'This invite was used, or it is older than a week. Ask for another');
    const isMember = call.person !== undefined && (await store.project(call.person, project.slug)) !== undefined;
    sendPage(call, invitePage(call.person ? await placeOf(call.person) : {}, project, call.params.token!, isMember));
  });
  signedIn('POST', '/invite/{token}', async (call) => {
    const project = await store.acceptInvite(call.person, call.params.token!);
    if (!project) throw new HttpError(404, 'This invite was used, or it is older than a week. Ask for another');
    note(call, project, 'joined');
    redirect(call.response, `/p/${project.slug}`);
  });

  async function handle(request: IncomingMessage, response: ServerResponse, url: URL, matching: Route[], route: Route | undefined): Promise<void> {
    const address = addressOf(request, proxies);
    if (!requests.allows(network(address))) throw overLimit.requests('address');
    if (!route) throw matching.length > 0 ? new HttpError(405, 'That cannot be done here') : notFound();
    const isKeyed = route.access.endsWith(' key');
    // A key is not something a browser adds by itself, so those need no such check.
    if (route.method === 'POST' && !isKeyed && !fromHere(request)) throw new HttpError(403, 'That form came from another site');

    const token = isKeyed ? undefined : cookie(request, cookieName('session'));
    const who = async () => (token ? store.person(sha256(token)) : undefined);
    // One that anyone can send is read by its handler, after it counted who sent it.
    const hasForm = route.method === 'POST' && !isKeyed && route.access !== 'anyone';
    // Nobody who is not signed in gets to keep us waiting for the rest of one.
    if (hasForm && !(await who())) throw signInFirst();
    const form = new URLSearchParams(hasForm ? (await readBody(request, MAX_FORM_BYTES, FORM_SECONDS)).toString('utf8') : '');
    // Asked after it arrived: a form can take its time, and they can lose their place meanwhile.
    await route.run({ request, response, query: url.searchParams, params: { ...url.pathname.match(route.pattern)!.groups }, address, person: await who(), form });
  }

  const server = createServer(async (request, response) => {
    const url = URL.parse(request.url ?? '/', 'http://localhost') ?? new URL('http://localhost/');
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    const matching = routes.filter(({ pattern }) => pattern.test(url.pathname));
    const route = matching.find((one) => one.method === method);
    if (secure) response.setHeader('strict-transport-security', 'max-age=31536000');
    try {
      await handle(request, response, url, matching, route);
    } catch (error) {
      const known = error instanceof HttpError;
      // The route and not the address, which can hold an invite. And not the
      // error's details: with those, Postgres quotes the row it refused.
      if (!known) console.error(`${request.method} ${route?.path ?? 'unknown'}:`, error instanceof Error ? error.stack : error);
      const status = known ? error.status : 500;
      const message = known ? error.message : 'Something went wrong on our side. Try again in a moment';
      if (response.headersSent) return void response.destroy();
      if (!request.complete) response.setHeader('connection', 'close');
      const wait = known ? (error.retryAfter ?? (status === 429 ? 60 : undefined)) : undefined;
      if (wait !== undefined) response.setHeader('retry-after', String(wait));
      if (/^\/(?:api|v1)\/|^\/login\/firebase$/.test(url.pathname)) return sendJson(response, { error: message }, status);
      if (status === 401) {
        const next = route?.method === 'GET' ? safeNext(url.pathname + url.search) || safeNext(url.pathname) : '';
        return redirect(response, next ? `/login?next=${encodeURIComponent(next)}` : '/login');
      }
      // Who is signed in keeps their header. When the database is what failed, nobody is.
      const token = status < 500 ? cookie(request, cookieName('session')) : undefined;
      const person = token ? await store.person(sha256(token)).catch(() => undefined) : undefined;
      const place = person ? await placeOf(person).catch(() => ({})) : {};
      sendPage({ request, response }, messagePage(place, status === 404 ? 'Not found' : 'That did not work', sentence(message), person && method === 'POST' ? /^\/p\/[\w-]+\/settings(?=\/)/.exec(url.pathname)?.[0] : undefined), 'plain', status);
    }
  });
  return Object.assign(server, { routes: routes as readonly Route[] });
}

/** Postgres would throw at the 31st of February. */
function realDay(day: string): string {
  const time = Date.parse(day);
  if (Number.isNaN(time) || isoDay(time) !== day) throw new HttpError(404, 'There is no such day');
  return day;
}
