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
  expect(await (await get(`${path}/c/bad`, me)).text()).toMatch(/class="turn off" id="call-1".*issue_refund.*class="plate"><b>read_policy before issue_refund/s);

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
  const rowsOf = (page: string) => page.match(/class="talk[ "]/g)?.length;
  const some = await (await get(`${path}/day/${today}`, me)).text();
  expect(rowsOf(some)).toBe(100);
  expect(some).toContain('Show all 103');
  expect(rowsOf(await (await get(`${path}/day/${today}?show=all`, me)).text())).toBe(103);

  expect(some).toContain('Delete this day');
  const invite = /http:\/\/cloud\.test(\/invite\/[\w-]+)/.exec(await (await post(`${path}/settings/invites`, {}, me)).text())![1]!;
  const sam = await signIn('sam@a.test');
  await post(invite, {}, sam);
  expect(await (await get(`${path}/day/${today}`, sam)).text()).not.toContain('Delete this day');
  // The only owner cannot leave, so it is not offered. Sam can.
  expect(await (await get(`${path}/settings`, me)).text()).not.toContain('Leave project');
  expect(await (await get(`${path}/settings`, sam)).text()).toContain('Leave project');
});

it('leads from one broken conversation to the next, in the order of the dashboard, and keeps to a rule', async () => {
  const { setUp, get, sendJson } = await start();
  const { me, path, send, check } = await setUp('maya@a.test');
  for (const [index, trace] of ['one', 'two', 'three', 'fine'].entries()) await sendJson('/v1/traces', otlp({ trace, asked: `Question ${trace}`, reply: 'Yes.', at: Date.now() - 60_000 + index * 1000 }), send);
  const rule = (name: string, broken: string[]) => ({ name, kind: 'check', held: broken.length === 0, applied: 4, broke: broken.length, note: '', broken: broken.map((traceId) => ({ traceId, reason: 'Because.' })) });
  // The summary of the day is made when someone looks.
  await get(path, me);
  expect((await sendJson('/api/reports', { day: today, agents: [{ agent: 'support', conversations: 4, rules: [rule('first', ['one', 'three']), rule('second', ['two'])] }] }, check)).status).toBe(200);
  const pager = async (address: string) => {
    const page = await (await get(`${path}/c/${address}`, me)).text();
    return [/class="count"[^>]*>(\d+ of \d+)/.exec(page)?.[1], ...['prev', 'next'].map((rel) => new RegExp(`rel="${rel}" href="[^"]*/c/([^"]*)"`).exec(page)?.[1])];
  };
  expect(await pager('three')).toEqual(['1 of 3', undefined, 'two']);
  expect(await pager('two')).toEqual(['2 of 3', 'three', 'one']);
  expect(await pager('three?rule=first')).toEqual(['1 of 2', undefined, 'one?rule=first']);
  expect(await pager('fine')).toEqual([undefined, undefined, undefined]);
  const list = await (await get(`${path}?agent=support&rule=second`, me)).text();
  expect(list).toContain('Question two');
  expect(list).not.toContain('Question one');
});

it('never says less than it knows: what a check did not list, and what it could not check', async () => {
  const { setUp, get, sendJson } = await start();
  const { me, path, send, check } = await setUp('maya@a.test');
  const talks = Array.from({ length: 6 }, (_, index) => otlp({ trace: `t${index}`, asked: `Question ${index}`, reply: 'Yes.' }));
  await sendJson('/v1/traces', { resourceSpans: talks.flatMap(({ resourceSpans }) => resourceSpans) }, send);
  const textOf = async (address: string) => (await (await get(path + address, me)).text()).replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, '');
  await textOf('');
  const report = (rule: object) => sendJson('/api/reports', { day: today, agents: [{ agent: 'support', conversations: 6, rules: [{ kind: 'check', note: '', ...rule }] }] }, check);

  // As when 5 broke, and a check lists 2.
  await report({ name: 'first', held: false, applied: 6, broke: 5, broken: ['t0', 't1'].map((traceId) => ({ traceId, reason: 'Because.' })) });
  expect(await textOf('')).toContain('At least 5 of 6 conversations broke a rule');
  expect(await textOf(`/day/${today}`)).toContain('2 of at least 5 are listed here');
  expect(await textOf(`/day/${today}?rule=first`)).toContain('2 of 5 are listed');
  expect(await textOf('/c/t4')).not.toContain('No rule was found broken');
  expect(await textOf('/c/t4')).toContain('not among those that the check listed');

  await report({ name: 'polite', kind: 'judge', held: false, applied: 0, broke: 0, note: '6 not judged: no key', broken: [] });
  expect(await textOf('')).toContain('1 rule could not be checked on');
  expect(await textOf('')).not.toContain('broke a rule on');
});

it('does not call a conversation fine when nobody checked it', async () => {
  const { setUp, get, sendJson } = await start();
  const { me, path, send, check } = await setUp('maya@a.test');
  for (const [trace, service] of [['a1', 'support'], ['a2', 'support'], ['b1', 'travel']] as const) await sendJson('/v1/traces', otlp({ trace, service, asked: `Question ${trace}`, reply: 'Yes.' }), send);
  const pageOf = async (address: string) => (await get(path + address, me)).text();
  await pageOf('');
  const rule = { kind: 'check', note: '', applied: 2 };
  await sendJson('/api/reports', { day: today, agents: [{ agent: 'support', conversations: 2, rules: [
    { ...rule, name: 'first', held: false, broke: 1, broken: [{ traceId: 'a1', reason: 'Because.' }] },
    { ...rule, name: 'polite', kind: 'judge', held: false, applied: 0, broke: 0, broken: [] },
    ...Array.from({ length: 6 }, (_, index) => ({ ...rule, name: `idle ${index}`, held: true, applied: 0, broke: 0, broken: [] })),
  ] }] }, check);
  const textOf = async (address: string) => (await pageOf(address)).replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, '');
  expect(await textOf('')).toContain('1 of 2 conversations broke a rule');
  expect(await textOf('')).toContain('6 other rules never broke, and never came up');
  const day = await textOf(`/day/${today}`);
  expect(day).toMatch(/No broken rule found 1[\s\S]*Not checked 1/);
  expect(day).toContain('1 broke a rule, 50%');
  expect(await textOf('/c/a2')).toContain('No rule was found broken. 1 rule could not be checked that day.');
  expect(await textOf('/c/b1')).toContain('Not checked yet');
});

it('does not call a conversation fine that came after the check, and counts a rule from its report', async () => {
  const { setUp, get, sendJson } = await start();
  const { me, path, send, check } = await setUp('maya@a.test');
  for (const trace of ['a1', 'a2', 'a3', 'a4', 'a5']) await sendJson('/v1/traces', otlp({ trace, asked: `Question ${trace}`, reply: 'Yes.' }), send);
  const textOf = async (address: string) => (await (await get(path + address, me)).text()).replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, '');
  await textOf('');
  // As if it had run when there were 4. One that broke is not in the day's list.
  const rule = { name: 'first', kind: 'check', note: '', held: false, applied: 4, broke: 2, broken: ['a1', 'gone'].map((traceId) => ({ traceId, reason: 'Because.' })) };
  await sendJson('/api/reports', { day: today, agents: [{ agent: 'support', conversations: 4, rules: [rule] }] }, check);
  expect(await textOf('')).toContain('2 of 4 conversations broke a rule');
  expect(await textOf('')).toContain('4 checked, 1 not yet');
  const day = await textOf(`/day/${today}`);
  for (const text of ['5 conversations', '2 broke a rule, 50%', '1 not checked', 'Not listed as broken 4', '1 came after the check.']) expect(day).toContain(text);
  expect(await textOf(`/day/${today}?agent=support&rule=first`)).toContain('2 broke first, 50%');
  await sendJson('/api/reports', { day: today, agents: [{ agent: 'support', conversations: 4, rules: [{ ...rule, held: true, broke: 0, broken: [] }] }] }, check);
  expect(await textOf('')).toContain('Every rule held in the 4 checked on');
  expect(await textOf('/c/a5')).toContain('Not listed as broken. 1 conversation of this day came after the check.');
});

it('tells someone who is in a project already that an invite is not for them', async () => {
  const { setUp, signIn, post, get } = await start();
  const { me, path } = await setUp('maya@a.test');
  const invite = /http:\/\/cloud\.test(\/invite\/[\w-]+)/.exec(await (await post(`${path}/settings/invites`, {}, me)).text())![1]!;
  expect(await (await get(invite, me)).text()).toContain('You are in');
  expect(await (await get(invite, await signIn('sam@a.test'))).text()).toContain('Join as sam@a.test');
  expect(await (await post(`${path}/settings/delete`, { name: 'Wrong' }, me)).text()).toContain(`href="${path}/settings">Back to settings`);
});

it('gives everyone the fonts, to keep for good, and nothing else by that way', async () => {
  const { get } = await start();
  const fonts = [...(await (await get('/login')).text()).matchAll(/url\((\/files[^)]+)\)/g)];
  expect(fonts).toHaveLength(2);
  for (const [, font] of fonts) {
    const { headers } = await get(font!);
    expect([headers.get('content-type'), headers.get('cache-control')]).toEqual(['font/woff2', expect.stringContaining('immutable')]);
  }
  expect((await get('/files/style.css')).status).toBe(404);
});

it('sends pages small, except those with a new key or invite', async () => {
  const { setUp, sendJson, origin } = await start();
  const { me, path, send } = await setUp('maya@a.test');
  await sendJson('/v1/traces', otlp({ trace: 'a1', asked: 'Hi', reply: 'Hello' }), send);
  const how = async (address: string, accepts: string, more: RequestInit = {}, cookies = me.cookie) => (await fetch(origin + address, { ...more, headers: { origin, cookie: cookies, 'accept-encoding': accepts } })).headers.get('content-encoding');
  expect(await how(path, 'gzip, br')).toBe('br');
  expect(await how(`${path}/c/a1`, 'gzip')).toBe('gzip');
  expect(await how(path, 'identity')).toBeNull();
  for (const page of ['connect', 'settings']) {
    expect(await how(`${path}/${page}`, 'gzip, br')).toBe('br');
    expect(await how(`${path}/${page}`, 'gzip, br', {}, `${me.cookie}; wrongturn_keys=${path.slice(3)}.wt_send_x.`)).toBeNull();
  }
  expect(await how(`${path}/settings/invites`, 'gzip, br', { method: 'POST' })).toBeNull();
});

it('takes away what the browser kept, every way of signing out', async () => {
  const { setUp, post } = await start();
  for (const way of ['/logout', '/account/sign-out', '/account/delete']) {
    const { me, path } = await setUp(`maya${way.length}@a.test`);
    if (way === '/account/delete') await post(`${path}/settings/delete`, { name: 'Support' }, me);
    const { headers } = await post(way, {}, me);
    expect(headers.get('clear-site-data')).toContain('"cache"');
    expect(headers.getSetCookie().join()).toContain('wrongturn_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  }
});
