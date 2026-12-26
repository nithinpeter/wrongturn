/** The whole server over an in-process Postgres, with runs sent by the CLI's own code. */
import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { SavedRun } from 'wrongturn/viewer';

import { fetchBaseline, sendRun } from '../../core/src/send.js';
import { type AppOptions, createApp } from '../src/app.js';
import { type Database, migrate, MIGRATION_HASHES, Store } from '../src/db.js';

const PASSWORD = 'correct horse battery';
let server: Server;
let db: Database;
let origin: string;

async function start(password: string | undefined = PASSWORD, options: Partial<AppOptions> = {}): Promise<[Server, string]> {
  const started = await createApp({ db, password, ...options });
  await new Promise<void>((resolve) => started.listen(0, '127.0.0.1', resolve));
  return [started, `http://127.0.0.1:${(started.address() as AddressInfo).port}`];
}

beforeAll(async () => {
  const lite = new PGlite();
  db = {
    query: (text, values) => lite.query(text, values),
    transaction: (work) => lite.transaction((tx) => work({ query: (text, values) => tx.query(text, values) })) as never,
  };
  [server, origin] = await start();
});
afterAll(() => server.close());

const post = (path: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
  fetch(origin + path, {
    method: 'POST',
    body: new URLSearchParams(form),
    headers: { origin, ...headers },
    redirect: 'manual',
  });

async function signIn(): Promise<{ cookie: string }> {
  const response = await post('/login', { password: PASSWORD });
  expect(response.status).toBe(303);
  return { cookie: response.headers.get('set-cookie')!.split(';')[0]! };
}

async function projectWithKey(name: string): Promise<{ key: string; session: { cookie: string } }> {
  const session = await signIn();
  await post('/projects', { name }, session);
  const page = await (await post(`/p/${name}/keys`, { name: 'CI' }, session)).text();
  return { key: page.match(/WRONGTURN_API_KEY=(\S+?)</)![1]!, session };
}

const runNamed = (id: string, score: number, text = 'hello'): SavedRun =>
  ({
    version: 1,
    id,
    startedAt: `2026-01-0${id.at(-1)}T00:00:00.000Z`,
    args: [],
    results: [
      {
        name: 'shop',
        startedAt: '',
        model: 'production',
        cases: [
          {
            id: 'refund',
            input: text,
            expected: null,
            runs: [{ run: 0, durationMs: 1, output: text, scores: [{ name: 'Holds', kind: 'check', score, reason: 'why' }] }],
          },
        ],
        skippedJudges: [],
        warnings: [],
        reporterErrors: [],
      },
    ],
  }) as SavedRun;

it('takes runs from the CLI and shows them to someone signed in', async () => {
  const { key, session } = await projectWithKey('support');
  // jsonb would refuse the first character.
  const odd = '\u0000 </script> ünï';
  expect(await sendRun({ url: origin, key }, JSON.stringify(runNamed('run-1', 1, odd)))).toBe(`${origin}/p/support/run/run-1`);
  const shared = await fetch(`${origin}/p/support/run/run-1`, { headers: session, redirect: 'manual' });
  expect(shared.headers.get('location')).toBe('/p/support/#/run/run-1');
  await sendRun({ url: origin, key }, JSON.stringify(runNamed('run-2', 0)));

  const get = async (path: string) => (await fetch(`${origin}/p/support/api/${path}`, { headers: session })).json();
  const { runs, more } = (await get('runs')) as { runs: { id: string }[]; more: boolean };
  expect(runs.map(({ id }) => id)).toEqual(['run-2', 'run-1']);
  expect(more).toBe(false);
  expect(await get('run?id=run-1')).toMatchObject({ results: [{ cases: [{ input: odd }] }], evals: [{ failedCases: 0 }] });
  expect(await get('compare?before=run-1&after=run-2')).toMatchObject({ evals: [{ changes: [{ before: 1, after: 0 }] }] });

  const page = await fetch(`${origin}/p/support/`, { headers: session });
  expect(await page.text()).toContain('data-project="support"');
});

it('keeps projects apart, and a revoked key out', async () => {
  const one = await projectWithKey('one');
  const two = await projectWithKey('two');
  await sendRun({ url: origin, key: one.key }, JSON.stringify(runNamed('run-1', 1)));
  const elsewhere = await fetch(`${origin}/p/two/api/run?id=run-1`, { headers: two.session });
  expect(elsewhere.status).toBe(404);

  const settings = await (await fetch(`${origin}/p/one/settings`, { headers: one.session })).text();
  expect(settings).not.toContain(one.key);
  await post(settings.match(/action="(\/p\/one\/keys\/\d+\/delete)"/)![1]!, {}, one.session);
  await expect(sendRun({ url: origin, key: one.key }, '{}')).rejects.toThrow('API key is not valid');
});

it('shows nothing to anyone who has not signed in', async () => {
  await projectWithKey('private');
  for (const path of ['/', '/p/private/', '/p/private/settings']) {
    const response = await fetch(origin + path, { redirect: 'manual' });
    const login = path === '/' ? '/login' : `/login?next=${encodeURIComponent(path)}`;
    expect([response.status, response.headers.get('location')]).toEqual([303, login]);
  }
  expect((await fetch(`${origin}/p/private/api/runs`)).status).toBe(401);
  expect((await fetch(`${origin}/p/private/api/runs`, { headers: { cookie: 'wrongturn_session=9999999999999.x' } })).status).toBe(401);
  expect((await post('/projects', { name: 'mine' })).headers.get('location')).toBe('/login');
  expect((await post('/login', { password: 'wrong' })).status).toBe(401);
});

it('leads on to the page that was asked for, and nowhere else', async () => {
  const after = async (next: string) =>
    (await post(`/login?next=${encodeURIComponent(next)}`, { password: PASSWORD })).headers.get('location');
  expect(await after('/p/support/')).toBe('/p/support/');
  expect(await after('//evil.example/p/x/')).toBe('/');
  expect(await after('/p/x/../../logout')).toBe('/');
});

it('refuses a form sent from another site', async () => {
  const session = await signIn();
  expect((await post('/projects', { name: 'forged' }, { ...session, origin: 'https://evil.example' })).status).toBe(403);
  expect((await post('/projects', { name: 'forged' }, { ...session, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
});

it('signs everyone out when the password changes', async () => {
  const session = await signIn();
  const [other, url] = await start('another long password');
  expect((await fetch(url, { headers: session, redirect: 'manual' })).status).toBe(303);
  expect((await fetch(origin, { headers: session, redirect: 'manual' })).status).toBe(200);
  other.close();
});

it('refuses what is not a run, and says why', async () => {
  const { key } = await projectWithKey('strict');
  const send = (run: unknown) => sendRun({ url: origin, key }, JSON.stringify(run));
  await expect(send({ version: 99, results: [] })).rejects.toThrow('format this server reads');
  await expect(send({ ...runNamed('run-1', 1), id: '../x' })).rejects.toThrow('shape: id');
  await expect(send({ ...runNamed('run-1', 1), results: [{}] })).rejects.toThrow('results.0.name');
});

it('deletes a project only when its name is typed', async () => {
  const { session } = await projectWithKey('doomed');
  expect((await post('/p/doomed/delete', { confirm: 'nope' }, session)).status).toBe(400);
  expect((await fetch(`${origin}/p/doomed/`, { headers: session })).status).toBe(200);
  await post('/p/doomed/delete', { confirm: 'doomed' }, session);
  expect((await fetch(`${origin}/p/doomed/`, { headers: session })).status).toBe(404);
});

it('escapes names, and can migrate a database that is up to date', async () => {
  const { session } = await projectWithKey('names');
  const page = await (await post('/p/names/keys', { name: '<img src=x>' }, session)).text();
  expect(page).not.toContain('<img');
  await migrate(db);
  expect(await (await fetch(`${origin}/healthz`)).json()).toEqual({ ok: true });
});

it('hands a baseline to a key that may read, and only the newest that covers the evals', async () => {
  const { key, session } = await projectWithKey('baseline');
  const readable = (await (await post('/p/baseline/keys', { name: 'CI', read: 'on' }, session)).text()).match(/WRONGTURN_API_KEY=(\S+?)</)![1]!;
  const on = (branch: string, run: SavedRun): SavedRun => ({ ...run, git: { branch, commit: 'abc', dirty: false } });
  for (const run of [
    on('main', runNamed('run-1', 1)),
    on('main', { ...runNamed('run-2', 1), args: ['--case', 'refund'] }),
    { ...runNamed('run-4', 0), git: { branch: 'main', commit: 'abc', dirty: true } },
    on('feature', runNamed('run-3', 1)),
  ]) {
    await sendRun({ url: origin, key }, JSON.stringify(run));
  }
  // The newest on main, from the minute the provider was down.
  const down = on('main', runNamed('run-5', 1));
  for (const one of down.results[0]!.cases) for (const run of one.runs) Object.assign(run, { error: 'overloaded', scores: [] });
  await sendRun({ url: origin, key }, JSON.stringify(down));
  const want = { branch: 'main', evals: ['shop'], model: 'production' };
  expect(await fetchBaseline({ url: origin, key: readable }, want)).toMatchObject({ id: 'run-1' });
  await expect(fetchBaseline({ url: origin, key }, want)).rejects.toThrow('can only send');
  await expect(fetchBaseline({ url: origin, key: readable }, { ...want, model: 'other' })).rejects.toThrow('no run of shop on branch main');

  // One run by its id, whatever its branch, and only of this project.
  expect(await fetchBaseline({ url: origin, key: readable }, { run: 'run-3' })).toMatchObject({ id: 'run-3' });
  await expect(fetchBaseline({ url: origin, key }, { run: 'run-3' })).rejects.toThrow('can only send');
  const other = await projectWithKey('baseline-other');
  await sendRun({ url: origin, key: other.key }, JSON.stringify(runNamed('run-9', 1)));
  await expect(fetchBaseline({ url: origin, key: readable }, { run: 'run-9' })).rejects.toThrow('has no run run-9');
});

it('deletes one run, and runs that are too old', async () => {
  const { key, session } = await projectWithKey('tidy');
  for (const id of ['run-1', 'run-2']) await sendRun({ url: origin, key }, JSON.stringify(runNamed(id, 1)));
  await sendRun({ url: origin, key }, JSON.stringify({ ...runNamed('run-3', 1), startedAt: new Date().toISOString() }));
  await post('/p/tidy/runs/delete', { id: 'run-1' }, session);
  const ids = async () => {
    const body = await (await fetch(`${origin}/p/tidy/api/runs`, { headers: session })).json();
    return (body as { runs: { id: string }[] }).runs.map(({ id }) => id);
  };
  expect(await ids()).toEqual(['run-3', 'run-2']);
  // By when they arrived, whatever a run says of itself.
  await db.query(`UPDATE runs SET received_at = now() - interval '31 days' WHERE id = 'run-2'`);
  await post('/p/tidy/runs/keep', { id: 'run-2' }, session);
  expect(await (await fetch(`${origin}/p/tidy/settings`, { headers: session })).text()).toContain('Stop keeping run-2');
  await new Store(db).deleteOlderThan(30);
  expect(await ids()).toEqual(['run-3', 'run-2']);
  await post('/p/tidy/runs/release', { id: 'run-2' }, session);
  await new Store(db).deleteOlderThan(30);
  expect(await ids()).toEqual(['run-3']);
  expect((await post('/p/tidy/runs/keep', { id: 'gone' }, session)).status).toBe(400);
});

/** A provider that signs in whoever `email` says, as a real one would after its own login page. */
async function provider() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const state = { groups: [] as string[], email: '', verified: true, nonce: '', wrongNonce: false };
  const idp = createServer((request, response) => {
    const issuer = `http://${request.headers.host}`;
    const json = (body: unknown) => response.setHeader('content-type', 'application/json').end(JSON.stringify(body));
    if (request.url!.startsWith('/.well-known')) {
      return json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, response_types_supported: ['code'], id_token_signing_alg_values_supported: ['RS256'], subject_types_supported: ['public'] });
    }
    if (request.url === '/jwks') return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }] });
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: issuer, aud: 'client', sub: 'x', iat: now, exp: now + 60, nonce: state.wrongNonce ? 'other' : state.nonce, groups: state.groups, email: state.email, email_verified: state.verified };
    const body = [{ alg: 'RS256', kid: 'k' }, claims].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.');
    json({ access_token: 'a', token_type: 'bearer', id_token: `${body}.${sign('sha256', Buffer.from(body), privateKey).toString('base64url')}` });
  });
  await new Promise<void>((resolve) => idp.listen(0, '127.0.0.1', resolve));
  return { idp, state, issuer: `http://127.0.0.1:${(idp.address() as AddressInfo).port}` };
}

it('signs people in with a company account, and shows each only their projects', async () => {
  const { idp, state, issuer } = await provider();
  const sso = { issuer, clientId: 'client', clientSecret: 'secret', publicUrl: 'http://evals.test', groupsClaim: 'groups', insecure: true };
  const [app, url] = await start(undefined, { sso, admins: ['boss@acme.com'], domains: ['acme.com'], password: undefined });

  async function comeBack(email: string, next = ''): Promise<Response> {
    state.email = email;
    const begun = await fetch(`${url}/login/sso?next=${encodeURIComponent(next)}`, { redirect: 'manual' });
    const asked = new URL(begun.headers.get('location')!);
    expect(asked.searchParams.get('redirect_uri')).toBe('http://evals.test/login/callback');
    state.nonce = asked.searchParams.get('nonce')!;
    return fetch(`${url}/login/callback?code=c&state=${asked.searchParams.get('state')}`, {
      redirect: 'manual',
      headers: { cookie: begun.headers.get('set-cookie')!.split(';')[0]! },
    });
  }
  const sessionOf = async (email: string) => {
    const cookies = (await comeBack(email)).headers.getSetCookie();
    return { cookie: cookies.find((one) => one.startsWith('wrongturn_session='))!.split(';')[0]! };
  };
  const send = (path: string, form: Record<string, string>, headers: Record<string, string>) =>
    fetch(url + path, { method: 'POST', body: new URLSearchParams(form), headers: { origin: url, ...headers }, redirect: 'manual' });
  const statusOf = async (path: string, headers: Record<string, string>) => (await fetch(url + path, { headers, redirect: 'manual' })).status;

  const maya = await sessionOf('Maya@acme.com');
  expect((await send('/projects', { name: 'mayas' }, maya)).status).toBe(303);
  const theo = await sessionOf('theo@acme.com');
  expect(await statusOf('/p/mayas/', theo)).toBe(404);
  expect(await statusOf('/p/mayas/api/runs', theo)).toBe(404);
  expect(await statusOf('/activity', theo)).toBe(404);

  await send('/p/mayas/members', { name: 'theo@acme.com' }, maya);
  expect(await statusOf('/p/mayas/', theo)).toBe(200);
  expect(await statusOf('/p/mayas/settings', theo)).toBe(403);
  expect((await send('/p/mayas/keys', { name: 'x' }, theo)).status).toBe(403);
  await send('/p/mayas/members/remove', { name: 'theo@acme.com' }, maya);
  expect(await statusOf('/p/mayas/', theo)).toBe(404);

  const boss = await sessionOf('boss@acme.com');
  expect(await statusOf('/p/mayas/settings', boss)).toBe(200);
  const activity = await (await fetch(`${url}/activity`, { headers: boss })).text();
  expect(activity).toContain('let theo@acme.com view');

  expect((await comeBack('eve@evil.example')).status).toBe(403);
  await send('/p/mayas/members', { name: '@partner.example' }, maya);
  expect((await comeBack('ana@partner.example', '/p/mayas/run/run-1')).headers.get('location')).toBe('/p/mayas/run/run-1');
  expect((await send('/projects', { name: 'anas' }, await sessionOf('ana@partner.example'))).status).toBe(403);

  await send('/p/mayas/members', { name: 'group:Evals Team' }, maya);
  state.groups = ['evals team'];
  expect(await statusOf('/p/mayas/', await sessionOf('ola@outside.example'))).toBe(200);
  state.groups = [];
  expect((await comeBack('ola@outside.example')).status).toBe(403);

  state.verified = false;
  expect((await comeBack('boss@acme.com')).status).toBe(401);
  state.verified = true;
  state.wrongNonce = true;
  expect((await comeBack('boss@acme.com')).status).toBe(401);
  expect(await statusOf('/login/callback?code=c&state=s', {})).toBe(400);
  expect((await send('/login', { password: '' }, {})).status).toBe(401);
  app.close();
  idp.close();
});

it('never changes a run that is there, and says so', async () => {
  const { key } = await projectWithKey('fixed');
  const to = { url: origin, key };
  await sendRun(to, JSON.stringify(runNamed('run-1', 1)));
  await sendRun(to, JSON.stringify(runNamed('run-1', 1)));
  await expect(sendRun(to, JSON.stringify(runNamed('run-1', 0)))).rejects.toThrow('cannot be changed');
});

it('compares only with runs of a key that makes baselines, once there is one', async () => {
  const { key, session } = await projectWithKey('guarded');
  const on = (id: string): string => JSON.stringify({ ...runNamed(id, 1), git: { branch: 'main', commit: 'abc', dirty: false } });
  const make = async (form: Record<string, string>) =>
    (await (await post('/p/guarded/keys', { name: 'k', ...form }, session)).text()).match(/WRONGTURN_API_KEY=(\S+?)</)![1]!;
  const reader = { url: origin, key: await make({ read: 'on' }) };
  const want = { branch: 'main', evals: ['shop'], model: 'production' };

  await sendRun({ url: origin, key }, on('run-1'));
  expect(await fetchBaseline(reader, want)).toMatchObject({ id: 'run-1' });
  const maker = await make({ baselines: 'on' });
  await expect(fetchBaseline(reader, want)).rejects.toThrow('no run of shop');
  await sendRun({ url: origin, key: maker }, on('run-2'));
  await sendRun({ url: origin, key }, on('run-3'));
  expect(await fetchBaseline(reader, want)).toMatchObject({ id: 'run-2' });
});

it('refuses a run the page could not show, or from the future', async () => {
  const { key } = await projectWithKey('strict');
  const good = runNamed('run-1', 1);
  const bad: [object, string][] = [
    [{ args: 5 }, 'args'],
    [{ git: { branch: 'main', dirty: false } }, 'git.commit'],
    [{ git: { branch: 'a\u0000b', commit: 'abc', dirty: false } }, 'git.branch'],
    [{ startedAt: '2099-01-01T00:00:00.000Z' }, 'clock'],
    [{ startedAt: '+275760-01-01T00:00:00.000Z' }, 'startedAt'],
    [{ results: [{ ...good.results[0], cases: [{ id: 'a', runs: [{ scores: 'x' }] }] }] }, 'results.0.cases.0'],
    [{ results: [good.results[0], good.results[0]] }, 'same name'],
    [{ results: Array.from({ length: 200 }, (_, index) => ({ ...good.results[0], name: `${index}`.padStart(200, 'x'), model: 'm'.repeat(200) })) }, 'too many'],
  ];
  for (const [change, says] of bad) {
    await expect(sendRun({ url: origin, key }, JSON.stringify({ ...good, ...change }))).rejects.toThrow(says);
  }
  await sendRun({ url: origin, key }, JSON.stringify(good));
});

it('ends a session at sign-out, for one person everywhere, and when the password changes', async () => {
  const [mine, other] = [await signIn(), await signIn()];
  const status = async (headers: Record<string, string>, at = origin) => (await fetch(`${at}/`, { headers, redirect: 'manual' })).status;
  await post('/logout', {}, mine);
  expect([await status(mine), await status(other)]).toEqual([303, 200]);

  const [changed, url] = await start('another password');
  expect(await status(other, url)).toBe(303);
  changed.close();

  const page = await (await fetch(`${origin}/activity`, { headers: other })).text();
  await post(page.match(/\/sessions\/\d+\/end/)![0], {}, other);
  expect(await status(other)).toBe(303);
});

it('limits wrong passwords per address, also when they come at once', async () => {
  const events: string[] = [];
  const [guarded, url] = await start(PASSWORD, { proxies: 1, audit: ({ what, address }) => events.push(`${address} ${what}`) });
  const guess = (password: string, from: string) =>
    fetch(`${url}/login`, { method: 'POST', body: new URLSearchParams({ password }), headers: { origin: url, 'x-forwarded-for': `6.6.6.6, ${from}` }, redirect: 'manual' });
  const answers = (await Promise.all(Array.from({ length: 60 }, () => guess('wrong', '1.1.1.1')))).map(({ status }) => status);
  expect(answers.filter((status) => status === 401)).toHaveLength(20);
  expect((await guess(PASSWORD, '1.1.1.1')).status).toBe(429);
  expect((await guess(PASSWORD, '2.2.2.2')).status).toBe(303);
  expect(events).toContain('2.2.2.2 signed in');
  guarded.close();
});

it('starts only on tables it knows', async () => {
  // A released migration never changes: add another at the end, and its hash here.
  expect(MIGRATION_HASHES).toEqual([
    'b1be641b4cf58201071d2f5be0b889d7864d4fe6b0f6c05a6382a564a881ac9e',
    '07616168b1b90f6acb3eedc62d374076a498905352da591ae89ce5245593ef05',
  ]);
  const lite = new PGlite();
  const own: Database = {
    query: (text, values) => lite.query(text, values),
    transaction: (work) => lite.transaction((tx) => work({ query: (text, values) => tx.query(text, values) })) as never,
  };
  await migrate(own);
  await migrate(own);
  await own.query(`UPDATE migrations SET hash = NULL WHERE version = 1`);
  await expect(migrate(own)).rejects.toThrow('never released');
  await own.query(`UPDATE migrations SET hash = $1 WHERE version = 1`, [MIGRATION_HASHES[0]]);
  await own.query('INSERT INTO migrations VALUES (99)');
  await expect(migrate(own)).rejects.toThrow('newer version');
});

it('upgrades the tables of 0.4.0 and 0.5.0 with what is in them', async () => {
  const lite = new PGlite();
  const old: Database = {
    query: (text, values) => lite.query(text, values),
    transaction: (work) => lite.transaction((tx) => work({ query: (text, values) => tx.query(text, values) })) as never,
  };
  await migrate(old, 1);
  await old.query(`INSERT INTO projects (name) VALUES ('shop')`);
  const run = JSON.stringify(runNamed('run-1', 1));
  await old.query(`INSERT INTO runs (project_id, id, started_at, dirty, summary, data) VALUES (1, 'run-1', now(), false, '{}', $1)`, [run]);
  await old.query(`INSERT INTO api_keys (project_id, name, hash, prefix) VALUES (1, 'CI', 'abc', 'wt_')`);

  await migrate(old);
  const store = new Store(old);
  expect(await store.run(1, 'run-1')).toEqual(JSON.parse(run));
  expect(await store.projectOfKey('abc')).toMatchObject({ name: 'shop' });
  expect(await store.keepRun(1, 'run-1', true)).toBe(true);
});

it('refuses a small upload that would take all the memory, and logs who was refused', async () => {
  const events: string[] = [];
  const [guarded, url] = await start(PASSWORD, { audit: ({ who, what }) => events.push(`${who} ${what}`) });
  const { key } = await projectWithKey('bomb');
  const filler = `${'[],'.repeat(5_000_000)}[]`;
  const run = JSON.stringify({ ...runNamed('run-1', 1), filler: 0 }).replace('"filler":0', `"filler":[${filler}]`);
  await expect(sendRun({ url, key }, run)).rejects.toThrow('more items');
  // Fewer than that, and each one wrong: an error for every item would take more memory than the items.
  const zeros = JSON.stringify(runNamed('run-1', 1)).replace(/"scores":\[[^\]]*\]/, `"scores":[${'0,'.repeat(1_500_000)}0]`);
  await expect(sendRun({ url, key }, zeros)).rejects.toThrow('has 1500001 items, and 1000 is the most');
  expect(events).toContain('key CI was refused a run: answered 400');
  // The same characters as text are nobody's problem.
  await sendRun({ url, key }, JSON.stringify(runNamed('run-1', 1, '[],"'.repeat(2_000_000))));

  await expect(sendRun({ url, key: 'wt_nope' }, '{}')).rejects.toThrow('not valid');
  for (let time = 0; time < 3; time++) await expect(sendRun({ url, key }, JSON.stringify(runNamed('run-1', 0)))).rejects.toThrow('cannot be changed');
  expect(events).toContain('someone was refused: the API key is not valid');
  const page = await (await fetch(`${origin}/activity`, { headers: await signIn() })).text();
  expect(page.match(/tried to change a run<\/td>/g)!.length).toBeLessThanOrEqual(2);
  guarded.close();
});
