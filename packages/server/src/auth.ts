/** Sessions and the shared password for people, and API keys for sending and reading runs. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const DAY_MS = 24 * 60 * 60 * 1000;
/** With the password. Changing it ends them all. */
const PASSWORD_SESSION_MS = 30 * DAY_MS;
/** With a company account. Short, so that someone who leaves the company is out within the day. */
const SSO_SESSION_MS = DAY_MS / 2;
const MAX_FAILURES = 20;
const FAILURE_WINDOW_MS = 60_000;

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

/** Who is signed in. The password makes an admin without a name. */
export interface Person {
  email?: string;
}

export class Sessions {
  readonly #password: string | undefined;
  readonly #key: Buffer;
  #failures: number[] = [];

  /** `secret` is random and kept in the database. The password is mixed in, so changing it signs everyone out. */
  constructor(password: string | undefined, secret: string) {
    this.#password = password;
    this.#key = createHmac('sha256', secret).update(password ?? '').digest();
  }

  /** Too many wrong passwords lately, from anyone: behind a proxy, addresses cannot be trusted. */
  blocked(now = Date.now()): boolean {
    this.#failures = this.#failures.filter((at) => now - at < FAILURE_WINDOW_MS);
    return this.#failures.length >= MAX_FAILURES;
  }

  accepts(password: string): boolean {
    const right = this.#password !== undefined && same(password, this.#password);
    if (!right) this.#failures.push(Date.now());
    return right;
  }

  #sign(text: string): string {
    return createHmac('sha256', this.#key).update(text).digest('base64url');
  }

  /** `value` in a form that a browser can keep and cannot change. `purpose` keeps one kind from passing as another. */
  seal(purpose: string, value: unknown, forMs: number, now = Date.now()): string {
    const text = Buffer.from(JSON.stringify({ value, expires: now + forMs })).toString('base64url');
    return `${text}.${this.#sign(`${purpose}.${text}`)}`;
  }

  open<T>(purpose: string, sealed: string | undefined, now = Date.now()): T | undefined {
    const [text, signature] = sealed?.split('.') ?? [];
    if (!text || !signature || !same(signature, this.#sign(`${purpose}.${text}`))) return undefined;
    const { value, expires } = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as { value: T; expires: number };
    return expires > now ? value : undefined;
  }

  create(person: Person): { token: string; maxAge: number } {
    const lasts = person.email ? SSO_SESSION_MS : PASSWORD_SESSION_MS;
    return { token: this.seal('session', person, lasts), maxAge: lasts / 1000 };
  }

  person(token: string | undefined): Person | undefined {
    return this.open<Person>('session', token);
  }
}
