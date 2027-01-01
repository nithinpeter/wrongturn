import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { beforeAll, expect, it, vi } from 'vitest';

import { type Address, addressesIn, firebase, type Verify } from '../src/auth.js';
import { network, RateLimit } from '../src/limits.js';
import { oneLine, safeNext } from '../src/names.js';
import { start } from './helpers.js';

const PROJECT = 'wrongturn-test';
const now = () => Math.floor(Date.now() / 1000);
let verify: Verify;
let keys: Awaited<ReturnType<typeof generateKeyPair>>;
let others: Awaited<ReturnType<typeof generateKeyPair>>;

const known = async () => createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'one', alg: 'RS256', use: 'sig' }] });

beforeAll(async () => {
  keys = await generateKeyPair('RS256');
  others = await generateKeyPair('RS256');
  verify = firebase(PROJECT, { keys: await known() });
});

const token = (claims: Record<string, unknown> = {}, { alg = 'RS256', kid = 'one', key = keys.privateKey as Parameters<SignJWT['sign']>[0] } = {}) =>
  new SignJWT({
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT,
    sub: 'uid-1',
    iat: now(),
    exp: now() + 3600,
    auth_time: now(),
    email: 'Maya@Acme.com',
    email_verified: true,
    name: 'Maya',
    picture: 'https://example.com/maya.png',
    firebase: { sign_in_provider: 'google.com', identities: { 'google.com': ['111'], email: ['maya@acme.com'] } },
    ...claims,
  })
    .setProtectedHeader({ alg, kid })
    .sign(key);

it('takes a token from Firebase', async () => {
  expect(await verify(await token())).toEqual({ uid: 'google.com:111', firebaseUid: 'uid-1', email: 'maya@acme.com', emailVerified: true, name: 'Maya', picture: 'https://example.com/maya.png' });
  // GitHub may keep the address, and Firebase does not trust it for one.
  const github = { firebase: { sign_in_provider: 'github.com', identities: { 'google.com': ['111'], 'github.com': ['999'] } }, email_verified: false, name: undefined };
  expect(await verify(await token(github))).toMatchObject({ uid: 'github.com:999', emailVerified: false, name: 'maya' });
  expect(await verify(await token({ ...github, email: undefined, picture: 'javascript:alert(1)' }))).toMatchObject({ email: '', name: 'Someone', picture: null });
});

const GITHUB = { firebase: { sign_in_provider: 'github.com', identities: { 'github.com': ['999'] } }, email: undefined, email_verified: false, name: 'Maya G' };

it('asks Google and GitHub for the address that Firebase leaves out', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const google = vi.fn(async (): Promise<Address> => ({ email: 'Maya@Acme.com', isVerified: true }));
  const github = vi.fn(async (): Promise<Address> => ({ email: 'maya@hub.test', isVerified: true }));
  const asking = firebase(PROJECT, { keys: await known(), addresses: { google, github } });

  expect(await asking(await token({ email: undefined, email_verified: false }))).toMatchObject({ uid: 'google.com:111', email: 'maya@acme.com', emailVerified: true });
  expect(await asking(await token(GITHUB), 'gho_1')).toMatchObject({ uid: 'github.com:999', email: 'maya@hub.test', emailVerified: true });
  expect(github).toHaveBeenCalledExactlyOnceWith('gho_1', '999');
  // What Firebase says of an address at GitHub does not count.
  expect(await asking(await token({ ...GITHUB, email: 'boss@acme.com', email_verified: true }))).toMatchObject({ email: 'boss@acme.com', emailVerified: false });
  github.mockResolvedValueOnce({ isVerified: false });
  expect(await asking(await token({ ...GITHUB, email: 'boss@acme.com', email_verified: true }), 'gho_1')).toMatchObject({ email: 'boss@acme.com', emailVerified: false });
  // Not asked when Firebase says it.
  await asking(await token());
  expect(google).toHaveBeenCalledOnce();
  // Nobody gets a second account because one of them is down.
  google.mockRejectedValueOnce(new Error('down'));
  github.mockRejectedValueOnce(new Error('down'));
  await expect(asking(await token({ email: undefined }))).rejects.toMatchObject({ status: 503 });
  await expect(asking(await token(GITHUB), 'gho_1')).rejects.toMatchObject({ status: 503 });
  log.mockRestore();
});

it('believes GitHub only about the account that signs in', async () => {
  const main = { email: 'maya@acme.com', primary: true, verified: true };
  const other = { email: 'boss@acme.com', primary: false, verified: true };
  const ask = (user: unknown, emails: unknown, status = 200) =>
    addressesIn('k', (async (url: string) => new Response(JSON.stringify(String(url).endsWith('/user') ? user : emails), { status })) as typeof fetch).github('gho_1', '999');
  expect(await ask({ id: 999 }, [other, main])).toEqual({ email: 'maya@acme.com', isVerified: true });
  expect(await ask({ id: 999 }, [{ ...main, verified: false }, other])).toEqual({ email: 'maya@acme.com', isVerified: false });
  expect(await ask({ id: 5 }, [main])).toEqual({ isVerified: false });
  expect(await ask({}, [main])).toEqual({ isVerified: false });
  expect(await ask({ id: 999 }, { message: 'no' })).toEqual({ isVerified: false });
  expect(await ask({ id: 999 }, [main], 401)).toEqual({ isVerified: false });
  await expect(ask({ id: 999 }, [main], 500)).rejects.toThrow('GitHub answered 500');
  const never = vi.fn();
  expect(await addressesIn('k', never as unknown as typeof fetch).github('a\r\nb: c', '999')).toEqual({ isVerified: false });
  expect(never).not.toHaveBeenCalled();
});

it('gives one account to someone who comes with Google and with GitHub, and nobody who only claims the address', async () => {
  let address: Address = { email: 'maya@acme.com', isVerified: true };
  const forget = vi.fn(async (_uid: string) => {});
  const check = firebase(PROJECT, { keys: await known(), addresses: { google: async () => address, github: async () => address } });
  const running = await start({ signIn: { verify: check, apiKey: 'k', authDomain: 'a.test', forget } });
  const { get, post, cookieOf } = running;
  const enter = async (claims: Record<string, unknown>) => {
    const answer = await fetch(`${running.origin}/login/firebase`, { method: 'POST', body: JSON.stringify({ idToken: await token(claims), githubToken: 'gho_1' }), headers: { origin: running.origin } });
    expect(answer.status).toBe(200);
    return { cookie: cookieOf(answer, 'session') };
  };
  const hub = (id: string, sub: string) => ({ ...GITHUB, sub, firebase: { sign_in_provider: 'github.com', identities: { 'github.com': [id] } } });

  // Someone who typed her address into GitHub was here first. She does not get theirs, nor they hers.
  address = { email: 'maya@acme.com', isVerified: false };
  const thief = await enter(hub('666', 'thief'));
  const made = async (who: Record<string, string>) => (await post('/new', { name: 'x' }, who)).headers.get('location')!.replace('/connect', '/settings');
  const trap = await made(thief);
  const google = await enter({});
  const hers = await made(google);
  expect((await get(trap, google)).status).toBe(404);
  expect((await get(hers, await enter(hub('666', 'thief')))).status).toBe(404);

  // Two at once, the first time.
  address = { email: 'maya@acme.com', isVerified: true };
  for (const session of await Promise.all([enter(hub('999', 'uid-2')), enter(hub('999', 'uid-2'))])) expect((await get(hers, session)).status).toBe(200);
  // It stays hers when the address there changes, and one that was not checked replaces none that was.
  address = { email: 'new@hub.test', isVerified: false };
  const later = await enter(hub('999', 'uid-2'));
  expect((await get(hers, later)).status).toBe(200);
  expect(await (await get('/account', later)).text()).toContain('maya@acme.com');

  await post('/account/delete', {}, later);
  expect(forget.mock.calls.flat().sort()).toEqual(['uid-1', 'uid-2']);
  expect((await get('/account', google)).status).toBe(303);
  running.server.close();
});

it.each<[string, Record<string, unknown>]>([
  ['another issuer', { iss: 'https://securetoken.google.com/other' }],
  ['another audience', { aud: 'other' }],
  ['no person', { sub: '' }],
  ['a person that is not text', { sub: 5 }],
  ['a very long person', { sub: 'x'.repeat(129) }],
  ['expired', { exp: now() - 60 }],
  ['no expiry', { exp: undefined }],
  ['issued in the future', { iat: now() + 600 }],
  ['no time of issue', { iat: undefined }],
  ['signed in six minutes ago', { auth_time: now() - 360 }],
  ['signed in in the future', { auth_time: now() + 600 }],
  ['no time of sign-in', { auth_time: undefined }],
  ['a time of sign-in that is text', { auth_time: String(now()) }],
  ['a way to sign in that we do not offer', { firebase: { sign_in_provider: 'anonymous' } }],
  ['no way to sign in', { firebase: undefined }],
  ['a way to sign in without an id there', { firebase: { sign_in_provider: 'google.com', identities: { 'github.com': ['1'] } } }],
  ['an id that is not one', { firebase: { sign_in_provider: 'google.com', identities: { 'google.com': ['1:2'] } } }],
  ['another tenant', { firebase: { sign_in_provider: 'google.com', identities: { 'google.com': ['111'] }, tenant: 'other' } }],
])('refuses a token with %s', async (_, claims) => {
  await expect(verify(await token(claims))).rejects.toMatchObject({ status: 401 });
});

it('refuses a token that Google did not sign', async () => {
  await expect(verify(await token({}, { key: others.privateKey }))).rejects.toMatchObject({ status: 401 });
  await expect(verify(await token({}, { kid: 'two' }))).rejects.toMatchObject({ status: 401 });
  await expect(verify(await token({}, { alg: 'HS256', key: new TextEncoder().encode('x'.repeat(40)) }))).rejects.toMatchObject({ status: 401 });
  const [, body] = (await token()).split('.');
  const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${body}.`;
  await expect(verify(none)).rejects.toMatchObject({ status: 401 });
  await expect(verify('nonsense')).rejects.toMatchObject({ status: 401 });
});

it('says so when Google cannot be reached, and does not blame the person', async () => {
  const down = firebase(PROJECT, {
    keys: async () => {
      throw new TypeError('fetch failed');
    },
  });
  await expect(down(await token())).rejects.toMatchObject({ status: 503 });
});

it('starts a session with a token, over HTTPS in a cookie only this host can set', async () => {
  const running = await start({ signIn: { verify: (idToken) => verify(idToken), apiKey: 'k', authDomain: 'a.test' }, publicUrl: 'https://cloud.test' });
  const { get } = running;
  const sessionOf = (response: Response) => ({ cookie: response.headers.getSetCookie()[0]!.split(';')[0]! });
  const send = (body: unknown, headers = {}) =>
    fetch(`${running.origin}/login/firebase`, { method: 'POST', body: JSON.stringify(body), headers: { origin: running.origin, ...headers } });

  const good = await send({ idToken: await token(), next: '/invite/abc' });
  expect(await good.json()).toEqual({ next: '/invite/abc' });
  expect(good.headers.getSetCookie()[0]).toMatch(/^__Host-wrongturn_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
  const session = sessionOf(good);
  expect(await (await get('/account', session)).text()).toContain('maya@acme.com');

  // The old session ends, and its cookie is worth nothing.
  const again = await send({ idToken: await token({ email: 'maya@new.test', name: 'Maya M' }), next: '//evil.test' }, session);
  expect(await again.json()).toEqual({ next: '/' });
  expect((await get('/account', session)).status).toBe(303);
  expect(await (await get('/account', sessionOf(again))).text()).toContain('maya@new.test');

  expect((await send({ idToken: 'x' })).status).toBe(401);
  expect((await send(null)).status).toBe(400);
  expect((await send({ idToken: await token() }, { origin: 'https://evil.test' })).status).toBe(403);
  // Local sign-in is not there at all.
  expect((await fetch(`${running.origin}/login/dev`, { method: 'POST', body: 'email=a@b.c', headers: { origin: running.origin } })).status).toBe(404);
  running.server.close();
});

it('deletes the account at Firebase too, and says so in the log when it cannot', async () => {
  const forget = vi.fn(async (_uid: string) => {});
  const running = await start({ signIn: { verify: (idToken) => verify(idToken), apiKey: 'k', authDomain: 'a.test', forget } });
  const { post, get, cookieOf } = running;
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const works of [true, false]) {
    if (!works) forget.mockRejectedValueOnce(new Error('no'));
    const signedIn = await fetch(`${running.origin}/login/firebase`, { method: 'POST', body: JSON.stringify({ idToken: await token() }), headers: { origin: running.origin } });
    const session = { cookie: cookieOf(signedIn, 'session') };
    expect((await post('/account/delete', {}, session)).headers.get('location')).toBe('/');
    expect((await get('/account', session)).status).toBe(303);
    expect(log).toHaveBeenCalledTimes(works ? 0 : 1);
  }
  expect(forget.mock.calls).toEqual([['uid-1'], ['uid-1']]);
  log.mockRestore();
  running.server.close();
});

it('leads only to pages of this server', () => {
  for (const good of ['/', '/p/abcdefgh23', '/p/abcdefgh23/settings', '/p/abcdefgh23/day/2027-01-01', '/p/abcdefgh23/c/5b8efff798038103', '/invite/a_b-C', '/account', '/new']) {
    expect(safeNext(good)).toBe(good);
  }
  for (const bad of ['//evil.test', '/\\evil.test', '\\\\evil.test', 'https://evil.test', 'javascript:alert(1)', '/\t/evil.test', '/\n/evil.test', '/new\n', '/new\r\nset-cookie: a=b', '/p//evil', '/..//evil.test', '/p/abcdefgh23/c/a?b=c', '/%2f/evil.test', ' /new', '', null, 5]) {
    expect(safeNext(bad)).toBe('');
  }
});

it('keeps words on one line', () => {
  expect(oneLine('  a\u0000\nb\ud800 ', 10)).toBe('a b\ufffd');
});

it('counts requests by minute, and forgets', () => {
  const limit = new RateLimit(2);
  expect([limit.allows('a', 0), limit.allows('a', 1), limit.allows('a', 2), limit.allows('b', 2), limit.allows('a', 60_000)]).toEqual([true, true, false, true, true]);
  for (let index = 0; index < 20_000; index++) limit.allows(`x${index}`, 60_000);
  expect(limit.remembered).toBe(10_000);
  expect(network('2001:db8:0:1:aaaa::1')).toBe(network('2001:0db8:0000:0001:ffff:0:0:2'));
  expect(network('2001:db8::1')).toBe('2001:db8:0:0');
  expect(network('::ffff:1.2.3.4')).toBe('1.2.3.4');
});
