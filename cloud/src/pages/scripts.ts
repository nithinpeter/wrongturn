/** The pages' scripts. The policy of a page allows its own by their content. */

interface Script {
  type?: 'module' | 'importmap' | 'speculationrules';
  text: string;
}

const COPY = `
const said = document.body.appendChild(Object.assign(document.createElement('span'), { className: 'sr', role: 'status' }));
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
    said.textContent = button.textContent;
    setTimeout(() => { said.textContent = ''; button.textContent = 'Copy'; button.setAttribute('aria-label', label); }, 2000);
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

/**
 * From a list to a conversation and back, its title moves to where it will be. Nothing else does: what moved with the whole
 * page could not be clicked meanwhile. It is in the head, because the browser asks before the rest of the page is there.
 */
export const MORPH = `
(() => {
  const isTalk = (url) => url.pathname.includes('/c/');
  const pair = (other, transition) => {
    if (!other || isTalk(new URL(other)) === isTalk(location)) return false;
    const { pathname, search } = new URL(other);
    const found = isTalk(location) ? document.querySelector('h1') : document.querySelector('.talk[href="' + CSS.escape(pathname + search) + '"] b');
    const box = found?.getBoundingClientRect();
    if (!box || box.bottom < 0 || box.top > innerHeight) return false;
    found.style.viewTransitionName = 'title';
    transition.finished.catch(() => {}).then(() => { found.style.viewTransitionName = ''; });
    return true;
  };
  // One that is given up is nothing to report: the page is there all the same.
  const quiet = ({ ready, finished, updateCallbackDone }) => { for (const one of [ready, finished, updateCallbackDone]) one?.catch(() => {}); };
  addEventListener('pageswap', ({ viewTransition, activation }) => {
    if (!viewTransition) return;
    quiet(viewTransition);
    if (!pair(activation?.entry?.url, viewTransition)) viewTransition.skipTransition();
  });
  addEventListener('pagereveal', ({ viewTransition }) => {
    if (!viewTransition) return;
    quiet(viewTransition);
    pair(window.navigation?.activation?.from?.url, viewTransition);
  });
})();
`;

/**
 * A page is made ready when someone is about to press its link. Only pages that change nothing when they are read.
 * Browsers that do not know this skip it.
 */
const AHEAD = JSON.stringify({
  prerender: [{ where: { and: [{ href_matches: '/p/*' }, { not: { href_matches: '/p/*/(connect|settings)' } }] }, eagerness: 'moderate' }],
});
/** The next conversation, before anyone asks for it. */
export const NEXT = JSON.stringify({ prerender: [{ where: { selector_matches: '.pager a[rel=next]' }, eagerness: 'immediate' }] });
/** Once this page is on the screen: making the next one ready at the same time made this one late. */
const SOON = `
const ahead = () => setTimeout(() => {
  const script = document.createElement('script');
  script.type = 'speculationrules';
  script.textContent = ${JSON.stringify(NEXT)};
  document.head.append(script);
}, 200);
if (document.prerendering) document.addEventListener('prerenderingchange', ahead, { once: true }); else ahead();
`;

/** The arrow keys go to the one before and the one after, unless they are needed to move in something. */
const ARROWS = `
addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const rel = { ArrowLeft: 'prev', ArrowRight: 'next' }[event.key];
  if (!rel || event.target.closest('input, select, textarea, pre, .chips, [popover]')) return;
  document.querySelector('.pager a[rel=' + rel + ']')?.click();
});
`;

/** A day under the mouse is shown over all rules at once. A finger on the bars chooses one, and the link below opens it. */
const BOARD = `
const board = document.getElementById('board');
const bars = board.querySelector('.bars');
const days = [...bars.children];
const at = board.querySelector('.at');
const text = at.firstElementChild;
const pick = board.querySelector('.pick');
let box, x, line, frame = 0;
const nameOf = (line) => { const name = line.querySelector('.name > *').textContent; return name.length > 40 ? name.slice(0, 39) + '…' : name; };
const measure = () => { box = bars.getBoundingClientRect(); board.style.setProperty('--day', box.width / days.length + 'px'); };
const hide = () => { cancelAnimationFrame(frame); frame = 0; at.classList.remove('on'); };
function draw() {
  frame = 0;
  const index = Math.floor((x - box.left) / box.width * days.length);
  const day = days[index];
  if (!day) return hide();
  const rule = line?.dataset.days?.split('|')[index];
  text.textContent = rule ? day.dataset.say.split(':')[0] + ', ' + nameOf(line) + ': ' + rule : day.dataset.say;
  // Beside the row under the mouse, because the top of the board may be far off the screen.
  at.style.setProperty('--top', rule ? line.getBoundingClientRect().top - board.getBoundingClientRect().top + 'px' : '0px');
  at.style.transform = 'translateX(' + (box.left - board.getBoundingClientRect().left + (index + .5) * box.width / days.length) + 'px)';
  at.style.setProperty('--shift', index > days.length - 7 ? 'calc(-100% + var(--day) / 2)' : index < 6 ? 'calc(var(--day) / -2)' : '-50%');
  at.classList.add('on');
  return day;
}
addEventListener('resize', () => { box = undefined; hide(); });
board.addEventListener('pointermove', (event) => {
  if (event.pointerType !== 'mouse') return;
  if (!box) measure();
  x = event.clientX;
  line = event.target.closest('.line');
  frame ||= requestAnimationFrame(draw);
});
board.addEventListener('pointerleave', hide);
const first = bars.querySelector('.on');
const rows = [...board.querySelectorAll('[data-days]')].map((row) => {
  const link = row.querySelector('.now a');
  return { row, wrong: row.dataset.wrong, days: row.dataset.days.split('|'), link, href: link.href, text: link.textContent, isWrong: link.parentElement.classList.contains('wrong') };
});
function choose(event) {
  if (!box) measure();
  x = Math.min(Math.max(event.clientX, box.left), box.right - 1);
  line = undefined;
  const day = draw();
  if (!pick || !day) return;
  pick.firstElementChild.textContent = day.dataset.say;
  if (day.hasAttribute('href')) pick.href = day.href; else pick.removeAttribute('href');
  for (const one of days) one.classList.toggle('on', one === day);
  // And what every rule said on that day.
  const name = day.dataset.say.split(':')[0];
  board.classList.toggle('chosen', day !== first);
  for (const { row, wrong, days: said, link, href, text, isWrong } of rows) {
    const rule = said[days.indexOf(day)];
    link.textContent = day === first ? text : name + ': ' + rule;
    // Where it broke, its mark on the road knows the way. Where it held, the whole day is shown.
    const broke = day.href && row.querySelector('.day[href*="' + new URL(day.href).pathname + '"]');
    if (day === first) link.href = href;
    else if (day.href) link.href = broke ? broke.href : day.href + '?agent=' + encodeURIComponent(new URL(href).searchParams.get('agent'));
    else link.removeAttribute('href');
    link.parentElement.classList.toggle('wrong', day === first ? isWrong : wrong[days.indexOf(day)] === '1');
  }
}
// A finger that only scrolls past chooses nothing.
let isTouch = false, from;
bars.addEventListener('pointerdown', (event) => { isTouch = event.pointerType !== 'mouse'; from = isTouch ? event : undefined; });
bars.addEventListener('pointermove', (event) => { if (from && Math.abs(event.clientX - from.clientX) > 6) choose(event); });
bars.addEventListener('pointercancel', () => { from = undefined; hide(); });
bars.addEventListener('pointerup', (event) => { if (from) choose(event); from = undefined; hide(); });
bars.addEventListener('click', (event) => { if (isTouch) event.preventDefault(); });
// Anywhere on a road opens its day.
board.addEventListener('click', (event) => {
  if (isTouch || !box || event.target.closest('a') || !event.target.closest('.days')) return;
  const day = days[Math.floor((event.clientX - box.left) / box.width * days.length)];
  if (day?.hasAttribute('href')) location.assign(day.href);
});
`;

/** Until the first traces arrive. Asks for this page again, and shows it once it says something else. */
const WAIT = `
const said = document.getElementById('waits');
async function look() {
  if (document.visibilityState === 'visible') {
    const page = await fetch(location.pathname, { headers: { accept: 'text/html' } }).then((answer) => answer.ok && !answer.redirected ? answer.text() : '').catch(() => '');
    if (page && !new DOMParser().parseFromString(page, 'text/html').getElementById('waits')) return location.reload();
  }
  setTimeout(look, 4000);
}
if (said) setTimeout(look, 4000);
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

export type PageName = 'plain' | 'signIn' | 'copy' | 'connect' | 'board' | 'talk';

const ahead: Script = { type: 'speculationrules', text: AHEAD };
/** Each in its own scope. */
const inside = (...texts: string[]): Script => ({ text: texts.map((text) => `{${text}}`).join('\n') });

export const SCRIPTS: Record<PageName, Script[]> = {
  plain: [ahead, inside(ONCE, ARROWS)],
  signIn: [{ type: 'importmap', text: JSON.stringify({ integrity: FIREBASE_FILES }) }, { type: 'module', text: SIGN_IN }],
  copy: [ahead, inside(ONCE, COPY)],
  connect: [ahead, inside(ONCE, COPY, WAIT)],
  board: [ahead, inside(ONCE, BOARD)],
  talk: [ahead, inside(ONCE, COPY, ARROWS, SOON)],
};
