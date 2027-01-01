/** What people type, and where signing in may lead. */

/** Someone's words, on one line. */
export function oneLine(text: string | null | undefined, longest: number): string {
  // By whole characters: half of one is not something Postgres can keep.
  return [...(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim().toWellFormed()].slice(0, longest).join('').trim();
}

const AFTER_SIGN_IN = [
  '/',
  '/(?:new|account)',
  '/invite/[\\w-]{1,100}',
  '/p/[a-z0-9]{10}(?:/(?:connect|settings|day/[\\d-]{10}(?:\\?(?:agent|rule|all)=[\\w%=&.+*-]{1,1000})?|c/[\\w-]{1,100}(?:\\?(?:agent|rule)=[\\w%=&.+*-]{1,1000})?))?',
];
const NEXT = new RegExp(`^(?:${AFTER_SIGN_IN.join('|')})$`);

/** `next` when it is a page of this server, or ''. It lists what is allowed, so `//evil`, `/\evil` and the like are not. */
export function safeNext(next: unknown): string {
  return typeof next === 'string' && NEXT.test(next) ? next : '';
}
