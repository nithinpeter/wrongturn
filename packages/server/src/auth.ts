/** One password for people, and API keys for sending runs. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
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

export class Sessions {
  readonly #password: string;
  readonly #key: Buffer;
  #failures: number[] = [];

  /** `secret` is random and kept in the database. The password is mixed in, so changing it signs everyone out. */
  constructor(password: string, secret: string) {
    this.#password = password;
    this.#key = createHmac('sha256', secret).update(password).digest();
  }

  /** Too many wrong passwords lately, from anyone: behind a proxy, addresses cannot be trusted. */
  blocked(now = Date.now()): boolean {
    this.#failures = this.#failures.filter((at) => now - at < FAILURE_WINDOW_MS);
    return this.#failures.length >= MAX_FAILURES;
  }

  accepts(password: string): boolean {
    const right = same(password, this.#password);
    if (!right) this.#failures.push(Date.now());
    return right;
  }

  #sign(expires: string): string {
    return createHmac('sha256', this.#key).update(expires).digest('base64url');
  }

  create(now = Date.now()): { token: string; maxAge: number } {
    const expires = String(now + SESSION_MS);
    return { token: `${expires}.${this.#sign(expires)}`, maxAge: SESSION_MS / 1000 };
  }

  valid(token: string | undefined, now = Date.now()): boolean {
    const [expires, signature] = token?.split('.') ?? [];
    return !!expires && !!signature && same(signature, this.#sign(expires)) && Number(expires) > now;
  }
}
