/** The pages' scripts. The policy of a page allows its own by their content. */

interface Script {
  type?: 'module' | 'importmap';
  text: string;
}

const COPY = `
for (const button of document.querySelectorAll('[data-copy]')) {
  const label = button.getAttribute('aria-label');
  button.addEventListener('click', async () => {
    const text = button.previousElementSibling;
    try {
      await navigator.clipboard.writeText(text.textContent);
      button.textContent = 'Copied';
    } catch {
      getSelection().selectAllChildren(text);
      button.textContent = 'Selected';
    }
    button.setAttribute('aria-label', button.textContent);
    setTimeout(() => { button.textContent = 'Copy'; button.setAttribute('aria-label', label); }, 2000);
  });
}
`;

/** A second press on a button does not send its form again. */
const ONCE = `
let sent = new WeakSet();
addEventListener('submit', (event) => {
  if (sent.has(event.target)) return event.preventDefault();
  sent.add(event.target);
  setTimeout(() => { event.submitter.disabled = true; });
});
addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  sent = new WeakSet();
  for (const button of document.querySelectorAll('form button')) button.disabled = false;
});
`;

/** Pinned, and checked by content where the browser can: this code sees who signs in. */
const FIREBASE = 'https://www.gstatic.com/firebasejs/13.5.1';
export const FIREBASE_FILES = {
  [`${FIREBASE}/firebase-app.js`]: 'sha384-MfjlSCRB5DyFkO5wROQ+8uZeqep+JTPVb5hYKXHxzkdia7TJzfPCdV9sxoTY6TFP',
  [`${FIREBASE}/firebase-auth.js`]: 'sha384-bJqloEhIHdrx23IaJGxKfpNfnyNCD3rVVoknu//x4yktkvTIiIJwjm6mRCTU5rNj',
};

const SIGN_IN = `
const box = document.getElementById('sign-in');
const said = document.getElementById('said');
const buttons = box.querySelectorAll('button[data-with]');
const NAMES = { google: 'Google', github: 'GitHub' };
const WITH = 'signing-in-with';

function say(text, wrong = false) {
  said.textContent = text;
  said.className = wrong ? 'alert' : 'soft';
}

function forget() {
  for (const key of Object.keys(sessionStorage)) {
    if (key === WITH || key.startsWith('firebase:')) sessionStorage.removeItem(key);
  }
}

if (box.dataset.key !== undefined) {
  const ready = (async () => {
    const [app, sdk] = await Promise.all([import('${FIREBASE}/firebase-app.js'), import('${FIREBASE}/firebase-auth.js')]);
    const auth = sdk.initializeAuth(app.initializeApp({ apiKey: box.dataset.key, authDomain: box.dataset.domain }), {
      // Our own cookie is the session. Firebase keeps nothing here.
      persistence: sdk.inMemoryPersistence,
      popupRedirectResolver: sdk.browserPopupRedirectResolver,
    });
    return { sdk, auth };
  })();
  ready.catch(() => {});

  function providerOf(sdk, name) {
    if (name === 'google') return new sdk.GoogleAuthProvider();
    const github = new sdk.GithubAuthProvider();
    github.addScope('user:email');
    return github;
  }

  async function exchange({ sdk, auth }, result) {
    const { user } = result;
    for (const button of buttons) button.disabled = true;
    say('Signing you in.');
    const idToken = await user.getIdToken();
    // To ask GitHub whether the address is really theirs. The server does not keep it.
    const githubToken = result.providerId === 'github.com' ? sdk.GithubAuthProvider.credentialFromResult(result)?.accessToken : undefined;
    const response = await fetch('/login/firebase', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken, githubToken, next: box.dataset.next }) });
    const { next, error } = await response.json().catch(() => ({}));
    await sdk.signOut(auth).catch(() => {});
    forget();
    if (response.ok && next) return location.assign(next);
    throw Object.assign(new Error(error ?? 'The server could not sign you in. Try again in a minute.'), { ours: true });
  }

  function explain(error, name) {
    for (const button of buttons) button.disabled = false;
    if (error.code === 'auth/cancelled-popup-request') return;
    if (error.ours) return say(error.message, true);
    if (error.code === 'auth/popup-closed-by-user' || error.code === 'auth/user-cancelled') return say('The window was closed before you were signed in. You can try again.');
    if (error.code === 'auth/account-exists-with-different-credential') {
      const other = NAMES[name === 'google' ? 'github' : 'google'];
      const email = error.customData?.email;
      box.querySelector('[data-with=' + (name === 'google' ? 'github' : 'google') + ']').focus();
      return say((email ? email + ' already has an account here' : 'You already have an account here') + ', made with ' + other + '. Continue with ' + other + '.', true);
    }
    if (error.code === 'auth/user-disabled') return say('This account was turned off.', true);
    if (!navigator.onLine || error.code === 'auth/network-request-failed' || error instanceof TypeError) {
      return say(navigator.onLine ? 'Could not reach the sign-in service. A blocker or a company network may be in the way. Reload the page to try again.' : 'You are offline. Try again when you are connected.', true);
    }
    say('Signing in with ' + NAMES[name] + ' did not work. Try again, or use the other button.' + (error.code ? ' (' + error.code + ')' : ''), true);
  }

  async function begin(name) {
    say('Finish signing in with ' + NAMES[name] + ' in the window that opens.');
    try {
      const loaded = await ready;
      const { sdk, auth } = loaded;
      try {
        await exchange(loaded, await sdk.signInWithPopup(auth, providerOf(sdk, name)));
      } catch (error) {
        if (error.code !== 'auth/popup-blocked' && error.code !== 'auth/operation-not-supported-in-this-environment') throw error;
        say('The window was blocked, so this page goes to ' + NAMES[name] + '.');
        sessionStorage.setItem(WITH, name);
        await sdk.signInWithRedirect(auth, providerOf(sdk, name));
      }
    } catch (error) {
      explain(error, name);
    }
  }
  for (const button of buttons) button.addEventListener('click', () => begin(button.dataset.with));

  // Back from the provider, when the popup was blocked.
  const name = sessionStorage.getItem(WITH);
  if (name) {
    say('Signing you in.');
    (async () => {
      const loaded = await ready;
      const result = await loaded.sdk.getRedirectResult(loaded.auth);
      if (result) return exchange(loaded, result);
      forget();
      say('You were not signed in. You can try again.');
    })().catch((error) => { forget(); explain(error, name); });
  }
}
`;

export type PageName = 'plain' | 'signIn' | 'copy';

export const SCRIPTS: Record<PageName, Script[]> = {
  plain: [{ text: ONCE }],
  signIn: [{ type: 'importmap', text: JSON.stringify({ integrity: FIREBASE_FILES }) }, { type: 'module', text: SIGN_IN }],
  copy: [{ text: ONCE }, { text: COPY }],
};
