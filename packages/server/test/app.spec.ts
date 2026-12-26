/** The whole server over an in-process Postgres, with runs sent by the CLI's own code. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { SavedRun } from 'wrongturn/viewer';

import { sendRun } from '../../core/src/send.js';
import { createApp } from '../src/app.js';
import { type Database, migrate } from '../src/db.js';

const PASSWORD = 'correct horse battery';
let server: Server;
let db: Database;
let origin: string;

async function start(password = PASSWORD): Promise<[Server, string]> {
  const started = await createApp({ db, password });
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
  expect(await sendRun({ url: origin, key }, JSON.stringify(runNamed('run-1', 1, odd)))).toBe(`${origin}/p/support/#/run/run-1`);
  await sendRun({ url: origin, key }, JSON.stringify(runNamed('run-2', 1)));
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
  await expect(send({ ...runNamed('run-1', 1), id: '../x' })).rejects.toThrow('no valid id');
  await expect(send({ ...runNamed('run-1', 1), results: [{}] })).rejects.toThrow('incomplete');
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
