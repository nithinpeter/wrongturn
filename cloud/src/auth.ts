/** Checks who signs in. After that the server's own session counts, and Firebase is not asked again. */
import { createRemoteJWKSet, errors, type JWTVerifyGetKey, jwtVerify } from 'jose';
import { HttpError } from './http.js';

import { oneLine } from './names.js';

const GOOGLE_KEYS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
/** A token that was taken from somewhere is of no use for long. */
const MAX_SIGN_IN_AGE_S = 5 * 60;
const CLOCK_SKEW_S = 10;
/** The Firebase key is public, so anyone can call every way of signing in that is switched on by accident. */
const PROVIDERS = ['google.com', 'github.com'];

export interface Profile {
  /**
   * Google's or GitHub's own id for the account. Not Firebase's: it can move one of
   * its accounts from GitHub to Google when both have the same address, and
   * whoever had it before would keep their way in.
   */
  uid: string;
  /** Only to delete the account there. */
  firebaseUid: string | null;
  /** Empty when GitHub keeps it private. */
  email: string;
  /** Google or GitHub checked it. Only then may it lead to an account that is here already. */
  emailVerified: boolean;
  name: string;
  picture: string | null;
}

/** `githubToken` is what GitHub gave the browser. Only GitHub can say whether it checked an address. */
export type Verify = (idToken: string, githubToken?: string) => Promise<Profile>;

export interface Address {
  email?: string;
  isVerified: boolean;
}
export interface Addresses {
  /** At Google, of whoever this token of Firebase is for. */
  google(idToken: string): Promise<Address>;
  /** At GitHub, when the token belongs to the account with this id. */
  github(token: string, id: string): Promise<Address>;
}

const refused = () => new HttpError(401, 'That sign-in could not be checked, or took too long. Sign in again');

/**
 * As in https://firebase.google.com/docs/auth/admin/verify-id-tokens, plus a
 * sign-in that just happened.
 *
 * An address that is not verified is let in, as an account of its own: anyone
 * can type any address into GitHub. Members see that it was not checked.
 */
export function firebase(projectId: string, { keys = createRemoteJWKSet(new URL(GOOGLE_KEYS)), addresses }: { keys?: JWTVerifyGetKey; addresses?: Addresses } = {}): Verify {
  return async (idToken, githubToken) => {
    const { payload } = await jwtVerify(idToken, keys, {
      algorithms: ['RS256'],
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      requiredClaims: ['sub', 'exp', 'iat', 'auth_time'],
      clockTolerance: CLOCK_SKEW_S,
    }).catch((error: unknown) => {
      if (error instanceof errors.JOSEError && error.code !== 'ERR_JWKS_TIMEOUT' && error.code !== 'ERR_JOSE_GENERIC') throw refused();
      console.error('Could not get the keys that sign-ins are checked with:', error instanceof Error ? error.message : error);
      throw new HttpError(503, 'Signing in does not work at the moment. Try again in a minute');
    });

    const now = Date.now() / 1000;
    const { sub, iat, auth_time: signedInAt, email, email_verified: verified, name, picture } = payload;
    const { sign_in_provider: provider, identities, tenant } = (payload.firebase ?? {}) as { sign_in_provider?: unknown; identities?: Record<string, unknown>; tenant?: unknown };
    const ids = typeof provider === 'string' && PROVIDERS.includes(provider) ? identities?.[provider] : undefined;
    const id: unknown = Array.isArray(ids) && ids.length === 1 ? ids[0] : undefined;
    if (
      typeof sub !== 'string' || sub === '' || sub.length > 128 || oneLine(sub, 128) !== sub ||
      typeof iat !== 'number' || iat > now + CLOCK_SKEW_S ||
      typeof signedInAt !== 'number' || signedInAt > now + CLOCK_SKEW_S || signedInAt < now - MAX_SIGN_IN_AGE_S ||
      typeof id !== 'string' || !/^[\w.-]{1,128}$/.test(id) || tenant !== undefined
    ) {
      throw refused();
    }
    const known = { uid: `${provider as string}:${id}`, firebaseUid: sub, name, picture };
    let address: Address = { email: typeof email === 'string' ? email : undefined, isVerified: provider === 'google.com' && verified === true };
    try {
      if (provider === 'google.com' && address.email === undefined && addresses) address = await addresses.google(idToken);
      if (provider === 'github.com' && githubToken !== undefined && addresses) {
        const checked = await addresses.github(githubToken, id);
        if (checked.email !== undefined) address = checked;
      }
    } catch (error) {
      // Going on without would make a second account for someone who has one.
      console.error('Could not look up an address:', error instanceof Error ? error.message : error);
      throw new HttpError(503, 'Signing in does not work at the moment. Try again in a minute');
    }
    return profile({ ...known, email: address.email, emailVerified: address.isVerified });
  };
}

function profile({ uid, firebaseUid, email, emailVerified, name, picture }: Record<'email' | 'name' | 'picture', unknown> & { uid: string; firebaseUid: string | null; emailVerified: boolean }): Profile {
  const text = (value: unknown, longest: number) => (typeof value === 'string' ? oneLine(value, longest) : '');
  const address = text(email, 200).toLowerCase();
  const image = text(picture, 1000);
  return {
    uid,
    firebaseUid,
    email: address,
    emailVerified: emailVerified && address !== '',
    name: text(name, 100) || address.split('@')[0] || 'Someone',
    picture: URL.canParse(image) && new URL(image).protocol === 'https:' ? image : null,
  };
}

/** For local work: whoever is typed is signed in. Marked, so that it can never be a Firebase account. */
export function devProfile(typed: string): Profile | undefined {
  const email = oneLine(typed, 200).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) return undefined;
  return profile({ uid: `dev:${email}`, firebaseUid: null, email, emailVerified: true, name: '', picture: '' });
}

/**
 * Firebase is set to keep a Google and a GitHub account with one address apart, and
 * `Store.signIn` brings them together. Firebase then leaves the address out of its token.
 */
export function addressesIn(apiKey: string, ask: typeof fetch = fetch): Addresses {
  async function github(path: string, token: string): Promise<unknown> {
    const answer = await ask(`https://api.github.com${path}`, {
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': 'wrongturn' },
      signal: AbortSignal.timeout(5_000),
    });
    // The token is not good, or may not read this.
    if (answer.status === 401 || answer.status === 404) return undefined;
    if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`);
    return answer.json();
  }
  return {
    async google(idToken) {
      const answer = await ask(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(5_000),
      });
      if (!answer.ok) throw new Error(`Firebase answered ${answer.status}`);
      const { users } = (await answer.json()) as { users?: { providerUserInfo?: { providerId?: string; email?: string }[] }[] };
      const email = users?.[0]?.providerUserInfo?.find(({ providerId }) => providerId === 'google.com')?.email;
      // Nobody has a Google account with an address that Google did not check.
      return { email, isVerified: email !== undefined };
    },
    async github(token, id) {
      // It goes into a header.
      if (!/^\w{1,255}$/.test(token)) return { isVerified: false };
      const [account, emails] = await Promise.all([github('/user', token), github('/user/emails', token)]);
      if (String((account as { id?: unknown } | undefined)?.id) !== id || !Array.isArray(emails)) return { isVerified: false };
      const main = (emails as { email?: string; primary?: boolean; verified?: boolean }[]).find(({ primary }) => primary === true);
      return { email: main?.email, isVerified: main?.verified === true };
    },
  };
}

/** Deletes accounts in Firebase, as the account that Cloud Run runs this server as. */
export function forgetIn(projectId: string): (firebaseUid: string) => Promise<void> {
  async function ask(url: string, init: RequestInit): Promise<unknown> {
    const answer = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
    if (!answer.ok) throw new Error(`${new URL(url).host} answered ${answer.status}`);
    return answer.json();
  }
  return async (firebaseUid) => {
    const token = (await ask('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
      headers: { 'metadata-flavor': 'Google' },
    })) as { access_token: string };
    await ask(`https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:delete`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ localId: firebaseUid }),
    });
  };
}
