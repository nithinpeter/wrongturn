import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { otlp, start } from './helpers.js';

const today = new Date().toISOString().slice(0, 10);

it('lets nobody in who is not a member, on any address, and says the same as for what is not there', async () => {
  const { server, get, post, setUp, signIn } = await start();
  const { slug, path, me } = await setUp('maya@a.test');
  const stranger = await signIn('eve@b.test');
  const fill = (route: string) => route.replace('{project}', slug).replace('{day}', today).replace('{id}', '1').replace(/\{\w+\}/, 'abc');
  const ofProject = server.routes.filter(({ path: one }) => one.startsWith('/p/'));
  expect(ofProject.length).toBeGreaterThan(12);
  for (const { method, path: one, access } of ofProject) {
    expect(['member', 'owner']).toContain(access);
    const ask = (headers?: Record<string, string>) => (method === 'GET' ? get(fill(one), headers) : post(fill(one), {}, headers));
    const nobody = await ask();
    expect([one, nobody.status, nobody.headers.get('location')?.startsWith('/login')]).toEqual([one, 303, true]);
    expect([one, (await ask(stranger)).status]).toEqual([one, 404]);
  }
  for (const { method, path: one, access } of server.routes.filter(({ access: who }) => who.endsWith(' key'))) {
    // A session is no key.
    const answer = await (method === 'GET' ? get(fill(one), me) : post(fill(one), {}, me));
    expect([one, access, answer.status]).toEqual([one, access, 401]);
  }
  expect(await (await get(path, stranger)).text()).toBe(await (await get('/p/zzzzzzzzzz', stranger)).text());
  expect((await post(`${path}/settings/name`, { name: 'x' }, { ...me, origin: 'https://evil.test' })).status).toBe(403);
});

it('gives an agent a key that can only add, and CI one that can only read and report', async () => {
  const { setUp, sendJson, get } = await start();
  const one = await setUp('maya@a.test');
  const other = await setUp('eve@b.test');
  const talk = otlp({ trace: 'a1', asked: 'Hi', reply: 'Hello' });
  expect((await sendJson('/v1/traces', talk, one.send)).status).toBe(200);
  expect((await sendJson('/v1/traces', talk, one.check)).status).toBe(401);
  expect((await sendJson('/v1/traces', { no: 1 }, one.send)).status).toBe(400);
  expect((await get(`/api/days/${today}`, one.send)).status).toBe(401);
  expect((await get('/api/days/2026-02-31', one.check)).status).toBe(404);
  expect((await get('/api/conversations/a1', one.check)).status).toBe(200);
  expect((await get('/api/conversations/a1', other.check)).status).toBe(404);
  expect(await (await get(`/api/days/${today}`, other.check)).json()).toMatchObject({ results: [] });
});

it('keeps a conversation whole over several requests, and a batch that comes twice once', async () => {
  const { setUp, sendJson, get } = await start();
  const { send, check, path, me } = await setUp('maya@a.test');
  const first = otlp({ trace: 'a1', conversation: 'c', asked: 'Move my flight', reply: 'To when?', at: Date.now() - 3000 });
  for (const sent of [first, first, otlp({ trace: 'a2', conversation: 'c', asked: 'Friday', reply: 'Done', calls: [{ name: 'move', input: { to: 'Friday' } }] })]) await sendJson('/v1/traces', sent, send);
  const { results } = (await (await get(`/api/days/${today}`, check)).json()) as { results: { cases: unknown[] }[] };
  expect(results[0]!.cases).toHaveLength(1);
  expect(results[0]!.cases[0]).toMatchObject({ traceId: 'a1', input: ['Move my flight', 'Friday'] });
  // By any of its traces.
  const page = await (await get(`${path}/c/a2`, me)).text();
  for (const text of ['Move my flight', 'To when?', 'Friday', 'Done', 'add-case http://cloud.test', '--turn 1']) expect(page).toContain(text);
});

it('escapes what users and agents write, and runs no script of theirs', async () => {
  const { setUp, sendJson, get } = await start();
  const evil = '<script>alert(1)</script>"><img src=x onerror=alert(1)>';
  const { send, path, me } = await setUp('maya@a.test', evil.slice(0, 60));
  await sendJson('/v1/traces', otlp({ trace: 'a1', service: evil, asked: evil, reply: evil, calls: [{ name: evil, input: { evil }, error: evil }] }), send);
  for (const one of [path, `${path}/day/${today}`, `${path}/day/${today}?rule=${encodeURIComponent(evil)}`, `${path}/c/a1`, `${path}/settings`, `${path}/connect`]) {
    const answer = await get(one, me);
    const text = await answer.text();
    expect(answer.status).toBe(200);
    expect(text).not.toContain('<script>alert');
    expect(text).not.toContain('<img');
    expect(answer.headers.get('content-security-policy')).toContain("default-src 'none'");
  }
});

it('lets an owner invite one person, who can leave and takes their keys along', async () => {
  const { setUp, signIn, post, get, cookieOf } = await start();
  const { me, path } = await setUp('maya@a.test');
  const page = await (await post(`${path}/settings/invites`, {}, me)).text();
  const invite = /http:\/\/cloud\.test(\/invite\/[\w-]+)/.exec(page)![1]!;
  const sam = await signIn('sam@a.test');
  expect((await post(invite, {}, sam)).headers.get('location')).toBe(path);
  expect((await post(invite, {}, await signIn('eve@b.test'))).status).toBe(404);
  expect((await get(`${path}/settings`, sam)).status).toBe(200);
  // Members do not do what owners do.
  for (const one of ['settings/invites', 'settings/delete', 'settings/name', `day/${today}/delete`]) expect((await post(`${path}/${one}`, { name: 'Support' }, sam)).status).toBe(403);

  const key = cookieOf(await post(`${path}/settings/keys`, { kind: 'check' }, sam), 'keys').split('.')[2]!;
  const use = () => get(`/api/days/${today}`, { authorization: `Bearer ${key}` });
  expect((await use()).status).toBe(200);
  // The only owner stays.
  expect((await post(`${path}/settings/members/1/remove`, {}, me)).status).toBe(409);
  expect((await post('/account/delete', {}, me)).status).toBe(409);
  expect((await post(`${path}/settings/members/2/remove`, {}, sam)).headers.get('location')).toBe('/');
  expect((await use()).status).toBe(401);
  expect((await get(path, sam)).status).toBe(404);

  expect((await post(`${path}/settings/delete`, { name: 'Other' }, me)).status).toBe(400);
  expect((await post(`${path}/settings/delete`, { name: 'Support' }, me)).status).toBe(303);
  expect((await get(path, me)).status).toBe(404);
});

it('stops at the limits, and forgets what is old', async () => {
  const { setUp, sendJson, post, get, db } = await start({ limits: { bytes: 300, projects: 1 } });
  const { send, me, path } = await setUp('maya@a.test');
  expect((await sendJson('/v1/traces', otlp({ trace: 'a1', asked: 'Hi', reply: 'Hello' }), send)).status).toBe(200);
  expect((await sendJson('/v1/traces', otlp({ trace: 'a2', asked: 'Hi', reply: 'Hello' }), send)).status).toBe(413);
  expect((await post('/new', { name: 'Another' }, me)).status).toBe(413);
  for (const table of ['trace_parts', 'days']) await db.query(`UPDATE ${table} SET day = day - 91`);
  await get('/health');
  expect((await get(path, me)).headers.get('location')).toBe(`${path}/connect`);
});

it('goes the whole way with the command line: check, report, and a case out of what broke', async () => {
  const { origin, setUp, sendJson, get } = await start();
  const { send, check, path, me } = await setUp('maya@a.test');
  await sendJson('/v1/traces', otlp({ trace: 'good', asked: 'Refund A-1', reply: 'Done.', calls: [{ name: 'read_policy' }, { name: 'issue_refund' }], at: Date.now() - 5000 }), send);
  await sendJson('/v1/traces', otlp({ trace: 'bad', asked: 'Refund B-2, I am Ann Lee', reply: 'Refunded.', calls: [{ name: 'issue_refund' }] }), send);
  expect(await (await get(path, me)).text()).toContain('not checked yet');

  const cwd = mkdtempSync(join(tmpdir(), 'wrongturn-'));
  writeFileSync(join(cwd, 'wrongturn.yaml'), 'rules:\n  - before: [read_policy, issue_refund]\n  - max_calls: { issue_refund: 1 }\n');
  const wrongturn = (...args: string[]) => new Promise<{ code: number | null; said: string }>((done) => {
    const env = { PATH: process.env.PATH, WRONGTURN_URL: origin, WRONGTURN_API_KEY: check.authorization.slice('Bearer '.length) };
    const child = spawn(process.execPath, [join(import.meta.dirname, '../../bin/wrongturn.js'), ...args], { cwd, env });
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (said += data));
    child.on('close', (code) => done({ code, said }));
  });

  const checked = await wrongturn('check', '--day', 'today', '--report', '--markdown', 'report.md');
  expect(checked.said).toContain('broken in 1 of 2');
  expect(checked.said).toContain(`${origin}${path}/day/${today}`);
  expect(checked.code).toBe(1);
  const report = readFileSync(join(cwd, 'report.md'), 'utf8');
  expect(report).toContain(`${origin}${path}/c/bad`);
  // The issue can be public.
  expect(report).not.toContain('Ann');

  const dashboard = await (await get(path, me)).text();
  expect(dashboard).toContain('broken in 1 of 2');
  expect(dashboard).toContain('held in 2');
  const filtered = await (await get(`${path}/day/${today}?agent=support&rule=${encodeURIComponent('read_policy before issue_refund')}`, me)).text();
  expect(filtered).toContain('Refund B-2');
  expect(filtered).not.toContain('Refund A-1');
  expect(await (await get(`${path}/c/bad`, me)).text()).toContain('✗ read_policy before issue_refund');

  const added = await wrongturn('add-case', `${origin}${path}/c/bad`);
  expect(added).toMatchObject({ code: 0, said: expect.stringContaining('evals/golden.eval.yaml') });
  expect(JSON.parse(readFileSync(join(cwd, 'evals/golden.jsonl'), 'utf8'))).toEqual({ input: 'Refund B-2, I am Ann Lee', expected: '', said: 'Refunded.', from: `${origin}${path}/c/bad` });
  expect(await wrongturn('add-case', 'bad')).toMatchObject({ code: 2, said: expect.stringContaining('already') });
  writeFileSync(join(cwd, 'evals/golden.eval.yaml'), 'command: cat\ncases: golden.jsonl\n');
  expect(await wrongturn('run')).toMatchObject({ code: 2, said: expect.stringContaining('fill in `expected`') });
}, 30_000);

it('keeps the filter of a day for someone who has to sign in first, and nothing else behind a question mark', async () => {
  const { setUp, get } = await start();
  const { path } = await setUp('maya@a.test');
  const nextOf = async (address: string) => new URL((await get(address)).headers.get('location')!, 'http://cloud.test').searchParams.get('next');
  expect(await nextOf(`${path}/day/${today}?agent=support&rule=a+%26+b`)).toBe(`${path}/day/${today}?agent=support&rule=a+%26+b`);
  expect(await nextOf(`${path}/day/${today}?evil=//evil.test`)).toBe(`${path}/day/${today}`);
});

it('shows a long day in part and says so, and offers only owners to delete it', async () => {
  const { setUp, signIn, post, get, sendJson } = await start();
  const { me, path, send } = await setUp('maya@a.test');
  const talks = Array.from({ length: 103 }, (_, index) => otlp({ trace: `t${index}`, asked: `Question ${index}`, reply: 'Yes.' }));
  await sendJson('/v1/traces', { resourceSpans: talks.flatMap(({ resourceSpans }) => resourceSpans) }, send);
  const rowsOf = (page: string) => page.match(/class="title"/g)?.length;
  const some = await (await get(`${path}/day/${today}`, me)).text();
  expect(rowsOf(some)).toBe(100);
  expect(some).toContain('Show all 103');
  expect(rowsOf(await (await get(`${path}/day/${today}?all=1`, me)).text())).toBe(103);

  expect(some).toContain('Delete this day');
  const invite = /http:\/\/cloud\.test(\/invite\/[\w-]+)/.exec(await (await post(`${path}/settings/invites`, {}, me)).text())![1]!;
  const sam = await signIn('sam@a.test');
  await post(invite, {}, sam);
  expect(await (await get(`${path}/day/${today}`, sam)).text()).not.toContain('Delete this day');
  // The only owner cannot leave, so it is not offered. Sam can.
  expect(await (await get(`${path}/settings`, me)).text()).not.toContain('Leave project');
  expect(await (await get(`${path}/settings`, sam)).text()).toContain('Leave project');
});
