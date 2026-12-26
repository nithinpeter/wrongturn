/** The password, who is signed in, and API keys. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const MAX_FAILURES = 20;
const FAILURE_WINDOW_MS = 60_000;
/** Addresses remembered at once, so that a flood of them does not fill the memory. */
const MAX_ADDRESSES = 10_000;

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Hashed first, so that neither the time nor the length gives anything away. */
function same(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
}

export function newApiKey(): string {
  return `wt_${randomBytes(32).toString('base64url')}`;
}

/** Who is signed in. */
export interface Person {
  /** An address, or `admin password`. For the activity. */
  who: string;
  /** What a member entry may call them: `maya@acme.com`, `@acme.com`, `group:evals`. None with the password. */
  names: string[];
  /** Signed in with the password, which makes an admin. */
  byPassword: boolean;
}

export const BY_PASSWORD: Person = { who: 'admin password', names: [], byPassword: true };

export function personOf(email: string, groups: string[]): Person {
  const domain = email.slice(email.lastIndexOf('@'));
  return { who: email, names: [email, domain, ...groups.map((group) => `group:${group.toLowerCase()}`)], byPassword: false };
}

export class Password {
  readonly #password: string | undefined;
  readonly #failures = new Map<string, number[]>();

  constructor(password: string | undefined) {
    this.#password = password;
  }

  /** Counted per address, so that nobody can lock out the others by guessing. */
  try(password: string, address: string, now = Date.now()): 'right' | 'wrong' | 'too many' {
    const recent = (this.#failures.get(address) ?? []).filter((at) => now - at < FAILURE_WINDOW_MS);
    if (recent.length >= MAX_FAILURES) return 'too many';
    if (this.#password !== undefined && same(password, this.#password)) return 'right';

    this.#failures.delete(address);
    this.#failures.set(address, [...recent, now]);
    // The one that failed longest ago comes first.
    if (this.#failures.size > MAX_ADDRESSES) this.#failures.delete(this.#failures.keys().next().value!);
    return 'wrong';
  }
}

/** Keeps a value in the browser so that it cannot be changed there. */
export class Seal {
  readonly #secret: string;

  constructor(secret: string) {
    this.#secret = secret;
  }

  #sign(text: string): string {
    return createHmac('sha256', this.#secret).update(text).digest('base64url');
  }

  close(value: unknown, forMs: number, now = Date.now()): string {
    const text = Buffer.from(JSON.stringify({ value, expires: now + forMs })).toString('base64url');
    return `${text}.${this.#sign(text)}`;
  }

  open<T>(sealed: string | undefined, now = Date.now()): T | undefined {
    const [text, signature] = sealed?.split('.') ?? [];
    if (!text || !signature || !same(signature, this.#sign(text))) return undefined;
    const { value, expires } = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as { value: T; expires: number };
    return expires > now ? value : undefined;
  }
}
