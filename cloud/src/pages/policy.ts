import { createHash } from 'node:crypto';

import { STYLE } from './files.js';
import { FIREBASE_FILES, MORPH, NEXT, type PageName, SCRIPTS } from './scripts.js';

const hashOf = (script: string) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`;

const STYLE_HASH = hashOf(STYLE);

/** What signing in talks to: Firebase's files, the frame on its own domain that hears from the popup, and its two services. */
function firebaseSources(authDomain: string | undefined) {
  if (authDomain !== undefined && !/^[a-z0-9.-]+(:\d+)?$/i.test(authDomain)) throw new Error(`Not a domain: ${authDomain}`);
  return {
    // `api.js` is the loader for that frame, and gets the rest from the same place.
    script: [...Object.keys(FIREBASE_FILES), 'https://apis.google.com'],
    connect: ['https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com'],
    frame: [authDomain ? `https://${authDomain}` : 'https://*.firebaseapp.com'],
  };
}

/** The headers of a page. It may run its own script and nothing else. Pass the `authDomain` for the sign-in page. */
export function headersFor(page: PageName, authDomain?: string): Record<string, string> {
  const signIn = page === 'signIn';
  const firebase = signIn ? firebaseSources(authDomain) : { script: [], connect: [], frame: [] };
  const scripts = [hashOf(MORPH), ...SCRIPTS[page].map(({ text }) => hashOf(text)), ...(page === 'talk' ? [hashOf(NEXT)] : []), ...firebase.script];
  const policy = [
    "default-src 'none'",
    scripts.length > 0 && `script-src ${scripts.join(' ')}`,
    (signIn || page === 'connect') && `connect-src ${["'self'", ...firebase.connect].join(' ')}`,
    firebase.frame.length > 0 && `frame-src ${firebase.frame.join(' ')}`,
    `style-src ${STYLE_HASH}`,
    // The heights of the bars.
    "style-src-attr 'unsafe-inline'",
    "font-src 'self'",
    'img-src data:',
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  return {
    'cache-control': 'no-store',
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': policy.filter(Boolean).join('; '),
    'x-content-type-options': 'nosniff',
    // With none at all, a form would not say where it was sent from. Firebase wants to know the site its key is used on.
    'referrer-policy': signIn ? 'strict-origin-when-cross-origin' : 'same-origin',
    // The popup answers through its opener.
    ...(signIn && { 'cross-origin-opener-policy': 'same-origin-allow-popups' }),
  };
}
