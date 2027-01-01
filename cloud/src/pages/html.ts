/** What every page is made of: escaping, the look, and the header. */
import { readFileSync } from 'node:fs';

import type { Person, Project } from '../store.js';
import { type PageName, SCRIPTS } from './scripts.js';

class Html {
  constructor(readonly text: string) {}
}
export type { Html };

function escape(value: unknown): string {
  if (value instanceof Html) return value.text;
  if (Array.isArray(value)) return value.map(escape).join('');
  if (value === undefined || value === null || value === false) return '';
  return String(value).replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

/** Values are escaped, unless they are `html` themselves. */
export function html(parts: TemplateStringsArray, ...values: unknown[]): Html {
  return new Html(parts.reduce((text, part, index) => text + escape(values[index - 1]) + part));
}
/** Only for text written in this directory. */
export const raw = (text: string) => new Html(text);

const LOGO = readFileSync(new URL('logo.svg', import.meta.url), 'utf8').trim();
const ICON = `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><rect width="32" height="32" rx="6" fill="#0c0a09"/><path stroke="#e7e2da" d="M12 26V6"/><path stroke="#fb7d32" d="M12 19l5-6h6"/></svg>')}">`;

/** The docs. */
export const SITE = 'https://wrongturn.westringia.com';

/** Orange means that something is wrong, or cannot be undone. Nothing else has a color. */
const STYLE = `
:root { color-scheme: light dark; --paper: light-dark(#fbfaf7, #0c0a09); --raised: light-dark(#f3f0eb, #1b1815); --line: light-dark(#d9d4cb, #37322d); --field: light-dark(#817a71, #817a71); --ink: light-dark(#0c0a09, #f4efe7); --soft: light-dark(#5d5750, #b0a99f); --wrong: light-dark(#b04508, #ff9354); --gutter: clamp(1rem, 4vw, 3rem); --mono: 'Overpass Mono', ui-monospace, Menlo, Consolas, monospace; }
* { box-sizing: border-box; }
html { scroll-padding-top: 1.5rem; -webkit-text-size-adjust: 100%; }
body { margin: 0; min-height: 100vh; min-height: 100svh; display: flex; flex-direction: column; background: var(--paper); color: var(--ink); font: 16px/1.5 Overpass, 'Helvetica Neue', Arial, sans-serif; }
a { color: inherit; text-underline-offset: .2em; text-decoration-thickness: 1px; }
a:hover { text-decoration-thickness: 2px; }
:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.skip { position: absolute; left: -999px; }
.skip:focus { left: var(--gutter); top: .5rem; background: var(--paper); padding: .5rem; z-index: 1; }

header.top { padding: .6rem var(--gutter); border-bottom: 1px solid var(--line); display: flex; gap: .25rem .6rem; align-items: center; min-height: 4.15rem; }
header.top a { text-decoration: none; }
header.top a:hover, header.top .end a[aria-current] { text-decoration: underline; }
header.top .home svg { display: block; height: 2.9rem; width: 8.46rem; }
.crumbs { display: flex; flex-wrap: wrap; gap: .1rem .6rem; align-items: center; min-width: 0; }
.crumb { display: flex; gap: .6rem; align-items: center; min-width: 0; }
.crumb > * { overflow-wrap: anywhere; min-width: 0; }
.crumb > button { flex: none; }
.end { margin-left: auto; display: flex; gap: 1rem; align-items: center; flex: none; }
button.chevron { background: none; border: 1px solid transparent; color: var(--soft); padding: .15rem .3rem; line-height: 0; margin-left: -.45rem; }
button.chevron.named { display: inline-flex; gap: .4rem; align-items: center; color: inherit; line-height: inherit; margin-left: -.3rem; }
button.chevron:hover, button.chevron:focus-visible { border-color: var(--line); color: var(--ink); }
button.me { background: none; color: var(--ink); border: 1px solid var(--field); width: 2.1rem; height: 2.1rem; padding: 0; font-weight: 600; line-height: 1; }
button.me:hover { background: var(--raised); }
/* On top of everything, closed by Escape or a click beside it, without a script. */
.menu { position: absolute; inset: 4.4rem auto auto var(--gutter); margin: 0; width: 17rem; max-width: calc(100vw - 2 * var(--gutter)); max-height: 70vh; overflow-y: auto; padding: .4rem; border: 1px solid var(--field); border-radius: 4px; background: var(--paper); color: var(--ink); }
.menu.right { inset: 3.7rem var(--gutter) auto auto; }
.menu a, .menu button { display: block; width: 100%; text-align: left; padding: .45rem .6rem; border: 0; border-radius: 2px; background: none; color: inherit; text-decoration: none; overflow-wrap: anywhere; }
.menu a:hover, .menu button:hover { background: var(--raised); }
.menu a[aria-current] { font-weight: 600; }
.menu p { padding: .45rem .6rem; margin: 0; overflow-wrap: anywhere; font-size: .875rem; }
.menu hr { border: 0; border-top: 1px solid var(--line); margin: .4rem 0; }
.menu form { margin: 0; }
/* Asks once more, beside the button that was pressed. */
.menu.sure { inset: 0; margin: auto; height: fit-content; padding: 1rem; text-align: left; white-space: normal; }
.sure p { padding: 0; margin: 0 0 .9rem; }
.sure button { width: auto; text-align: center; border: 1px solid; border-radius: 4px; padding: .5rem 1rem; color: var(--wrong); }

main { flex: 1; width: 100%; padding: clamp(1.5rem, 4vw, 2.5rem) var(--gutter) 5rem; max-width: 90rem; }
main:focus { outline: none; }
h1 { font-size: clamp(1.7rem, 3vw, 2.1rem); line-height: 1.15; letter-spacing: -.02em; margin: 0 0 .75rem;  overflow-wrap: anywhere; text-wrap: balance; }
h2 { font-size: 1.15rem; line-height: 1.3; margin: 0 0 .5rem; }
p { margin: 0 0 .8rem; max-width: 62ch; overflow-wrap: break-word; }
.soft { color: var(--soft); }
.wrong { color: var(--wrong); }
.small { font-size: .875rem; }
code, pre { font-family: var(--mono); font-size: .875em; }
:not(pre) > code { overflow-wrap: anywhere; }
pre { margin: 0; white-space: pre; overflow-x: auto; }
.alert { background: var(--raised); border-radius: 4px; padding: .7rem 1rem; margin: 0 0 1.5rem; color: var(--wrong); width: fit-content; }

table { border-collapse: collapse; width: 100%; }
th { text-align: left; color: var(--soft); font-size: .875rem; }
th, td { padding: .6rem 1.25rem .6rem 0; border-bottom: 1px solid var(--line); vertical-align: top; }
th:last-child, td:last-child { padding-right: 0; }
td form { margin: 0; }
td.act { text-align: right; white-space: nowrap; }
td.act > button ~ button { margin-left: 1rem; }
.any { overflow-wrap: anywhere; min-width: 9rem; }
.scroll { overflow-x: auto; }
.nowrap { white-space: nowrap; }

form.row { display: flex; flex-wrap: wrap; gap: .75rem; align-items: end; margin: 1rem 0 0; }
form.stack { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.25rem; justify-items: start; margin: 1.5rem 0 0; }
label { display: grid; grid-template-columns: minmax(0, 1fr); gap: .25rem; font-weight: 600; max-width: 100%; }
input, select { font: inherit; font-weight: 400; color: inherit; background: var(--paper); border: 1px solid var(--field); border-radius: 4px; padding: .5rem .7rem; width: 20rem; max-width: 100%; }
::placeholder { color: var(--soft); opacity: 1; }
/* Drawn by us, because Safari ignores the height of its own. */
select { appearance: none; width: auto; padding-right: 2.2rem; background: var(--paper) url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 16" fill="none" stroke="#817a71" stroke-width="1.6"><path d="M2.5 6L6 2.5 9.5 6M2.5 10L6 13.5 9.5 10"/></svg>')}") no-repeat right .75rem center / .75rem 1rem; }
button, a.button { font: inherit; display: inline-block; color: var(--paper); background: var(--ink); border: 1px solid var(--ink); border-radius: 4px; padding: .5rem 1rem; cursor: pointer; text-decoration: none; }
button:hover, a.button:hover { opacity: .85; }
button:disabled { opacity: .5; cursor: default; }
button.outline { color: inherit; background: none; border-color: var(--field); }
button.danger { color: var(--wrong); background: none; border-color: currentColor; }
button.outline:hover, button.danger:hover { background: var(--raised); opacity: 1; }
button.link { color: inherit; background: none; border: 0; padding: 0; text-decoration: underline; text-underline-offset: .2em; }

/* One thing to change: what it is on the left, how on the right. */
.set { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); gap: 1rem 3rem; padding: 2rem 0; border-top: 1px solid var(--line); }
h1 + .set { margin-top: 1.75rem; }
.set > * { min-width: 0; }
.set > :first-child p { color: var(--soft); font-size: .9375rem; }
.set form.row:first-child, .set form.stack:first-child { margin-top: 0; }
summary { cursor: pointer; font-weight: 600; }
details > div { padding: 1rem 0 0; }

/* Something to copy. */
.copy { display: flex; align-items: stretch; border: 1px solid var(--line); border-radius: 4px; background: var(--raised); margin: .75rem 0 1rem; overflow: hidden; }
.copy pre { flex: 1; min-width: 0; padding: .75rem .9rem; }
.copy pre:focus-visible { outline-offset: -2px; }
.copy button { flex: none; width: 5.5rem; padding: .6rem 0; align-self: flex-start; border: 0; background: none; color: inherit; font-size: .9375rem; text-decoration: underline; text-underline-offset: .2em; }
.copy button:hover { text-decoration-thickness: 2px; opacity: 1; }

/* Beside the way in: a line, and one that leaves it. */
.beside { display: grid; grid-template-columns: minmax(0, 30rem) minmax(0, 1fr); gap: 3rem; max-width: none; }
.beside > svg { justify-self: end; width: 100%; max-width: 30rem; height: 26rem; }
footer { padding: 1.25rem var(--gutter); border-top: 1px solid var(--line); display: flex; flex-wrap: wrap; gap: .4rem 1.5rem; color: var(--soft); font-size: .875rem; }

.narrow { display: none; }
@media (max-width: 56rem) {
  .beside { grid-template-columns: minmax(0, 1fr); } .beside > svg { display: none; }
  /* A table with something to press becomes a list: what it is on the left, the buttons on the right. */
  .cards thead { display: none; } .cards, .cards tbody { display: block; }
  .cards tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 1rem; padding: .75rem 0; border-bottom: 1px solid var(--line); }
  .cards tr:first-child { border-top: 1px solid var(--line); }
  .cards td { grid-column: 1; border: 0; padding: 0; min-width: 0; } .cards td:not(:first-child) { color: var(--soft); font-size: .875rem; }
  .cards td.act { grid-area: 1 / 2 / span 9; align-self: center; display: grid; justify-items: end; gap: .25rem; color: inherit; font-size: 1rem; } .cards td.act > button ~ button { margin: 0; }
  .cards .narrow { display: inline; }
}
@media (max-width: 44rem) {
  header.top { flex-wrap: wrap; }
  .crumbs:not(:empty) { order: 1; flex-basis: 100%; }
  .menu { top: 7.5rem; }
  .set { grid-template-columns: minmax(0, 1fr); padding: 1.5rem 0; }
  th, td { padding-right: .8rem; }
  .wide { display: none; }
  .narrow { display: inline; }
  /* The text gets the whole width, and the button is under the thumb. */
  .copy { flex-direction: column; } .copy button { align-self: stretch; width: auto; min-height: 2.75rem; border-top: 1px solid var(--line); border-radius: 0; }
  form:not(.row) > label, form.row > label:has(input) { width: 100%; }
  input { width: 100%; }
}
/* So that the logo and the links stay on one line. */
@media (max-width: 26rem) { header.top .home svg { height: 2.2rem; width: 6.42rem; } }
@media (max-width: 21.5rem) { header.top .home svg { height: 1.95rem; width: 5.69rem; } .end { gap: .6rem; } }
/* Large enough for a finger. What is between the lines is made larger without moving them. */
@media (max-width: 44rem), (pointer: coarse) {
  header.top .end > a, .crumb > a { padding: .65rem 0; } .crumb > a { min-width: 1.5rem; }
  button.chevron { min-width: 2.75rem; min-height: 2.75rem; display: inline-flex; align-items: center; justify-content: center; }
  button.me { width: 2.75rem; height: 2.75rem; }
  .menu a, .menu button { padding-block: .65rem; }
  button, a.button, input, select { min-height: 2.75rem; }
  td.act button.link { padding: .5rem 0; }
  footer { row-gap: 0; } footer a { padding: .7rem 0; }
  summary { padding: .6rem 0; margin: -.6rem 0; }
}
/* Next to the button that opened it, where the browser can do that. */
@supports (position-area: bottom) { .menu { inset: auto; margin: .35rem 0; position-area: bottom span-right; position-try-fallbacks: flip-inline; } .menu.right { inset: auto; position-area: bottom span-left; } .menu.sure { inset: auto; margin: .35rem 0; }
  /* The name before the button can be long, and then neither side has the room. */
  @media (max-width: 44rem) { #projects { position-area: bottom span-all; justify-self: start; margin-inline: var(--gutter); } } }
`;

export const road = raw('<svg viewBox="0 0 480 416" fill="none" stroke-width="7" aria-hidden="true" preserveAspectRatio="xMaxYMin meet"><path stroke="currentColor" d="M150 416V0"/><path stroke="var(--wrong)" d="M150 262L262 118H480"/><g fill="var(--paper)" stroke-width="5"><g stroke="currentColor"><circle cx="150" cy="358" r="10"/><circle cx="150" cy="284" r="10"/><circle cx="150" cy="112" r="10"/><circle cx="150" cy="38" r="10"/></g><g stroke="var(--wrong)"><circle cx="318" cy="118" r="10"/><circle cx="420" cy="118" r="10"/></g></g></svg>');

const LINKS = html`<footer><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="${SITE}/">Docs</a><a href="https://github.com/nithinpeter/wrongturn">GitHub</a></footer>`;

export interface Place {
  person?: Person;
  /** Theirs, to switch between. */
  projects?: Project[];
  project?: Project;
  /** A day of the project, to go back to. */
  day?: { name: string; link: string };
  /** The link in the header that leads to this very page. */
  here?: 'connect' | 'settings' | 'sign-in';
  style?: string;
}

const slash = html`<span class="soft" aria-hidden="true">/</span>`;
export const home = ({ slug }: Project) => `/p/${slug}`;

function header({ person, projects = [], project, day, here }: Place): Html {
  const current = (one: Place['here']) => one === here && html` aria-current="page"`;
  const switcher = person && (project || projects.length > 0) && html`<button type="button" class="chevron${!project && ' named'}" popovertarget="projects"${project && html` aria-label="Switch project"`}>${!project && 'Projects'}<svg width="12" height="16" viewBox="0 0 12 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2.5 6L6 2.5 9.5 6M2.5 10L6 13.5 9.5 10"/></svg></button>
<div class="menu" id="projects" popover>${projects.map((one) => html`<a href="${home(one)}"${one.slug === project?.slug && html` aria-current="true"`}>${one.name}</a>`)}<hr><a href="/new">New project</a></div>`;
  const account = person && html`<button type="button" class="me" popovertarget="me" aria-label="Your account, ${person.name}">${[...person.name.trim()][0]?.toUpperCase() ?? '?'}</button>
<div class="menu right" id="me" popover><p><b>${person.name}</b><br><span class="soft">${person.email}</span></p><hr><a href="/account">Account</a><form method="post" action="/logout"><button>Sign out</button></form></div>`;
  return html`<header class="top"><a class="home" href="/" aria-label="wrongturn">${raw(LOGO)}</a>
<nav class="crumbs" aria-label="Where you are">${project ? html`<span class="crumb">${slash}<a href="${home(project)}">${project.name}</a>${switcher}</span>` : switcher && html`<span class="crumb">${slash}${switcher}</span>`}${day && html`<span class="crumb">${slash}<a href="${day.link}">${day.name}</a></span>`}</nav>
<div class="end">${project && person && html`<a href="${home(project)}/connect"${current('connect')}>Connect</a><a href="${home(project)}/settings"${current('settings')}>Settings</a>`}${!person && here !== 'sign-in' && html`<a href="/login">Sign in</a>`}${account}</div></header>`;
}

/** `name` is the function's name, which decides the script and with it the policy. */
export function page(name: PageName, title: string, place: Place, body: Html): string {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#fbfaf7" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0c0a09" media="(prefers-color-scheme: dark)">
<title>${title} · wrongturn</title>
${raw(ICON)}
<style>${raw(STYLE + (place.style ?? ''))}</style>
<noscript><style>[data-copy], .live { display: none !important; }</style></noscript>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
${header(place)}
${body}
${LINKS}
${(SCRIPTS[name] ?? []).map(({ type, text }) => html`<script${type && html` type="${type}"`}>${raw(text)}</script>`)}
</body>
</html>`.text;
}

export const main = (body: Html, kind = '') => html`<main id="main" tabindex="-1" class="${kind}">${body}</main>`;
/** For signing in, and for an invite. */
export const beside = (body: Html) => main(html`<div>${body}</div>${road}`, 'beside');

export const problem = (text: string | undefined) => text && html`<p class="alert" role="alert">${text}</p>`;

/** The pre can be reached with the keyboard, because it scrolls sideways. */
export const copyable = (text: string, label: string) =>
  html`<div class="copy"><pre tabindex="0" role="region" aria-label="${label}"><code>${text}</code></pre><button type="button" data-copy aria-label="Copy ${label}">Copy</button></div>`;

export const set = (id: string, title: string, about: Html | undefined, body: Html) =>
  html`<section class="set" id="${id}" aria-labelledby="${id}-title"><div><h2 id="${id}-title">${title}</h2>${about}</div><div>${body}</div></section>`;

/** A button that asks once more before it does something that cannot be undone. */
export const sure = ({ id, name, kind = 'link', text, action, does }: { id: string; name: string; kind?: 'link' | 'danger'; text: string; action: string; does: string }) =>
  html`<button type="button" class="${kind}" popovertarget="${id}">${name}</button><div class="menu right sure" id="${id}" popover><p>${text}</p><form method="post" action="${action}"><button>${does}</button></form></div>`;

export const plural = (count: number, word: string) => `${count.toLocaleString('en')} ${word}${count === 1 ? '' : 's'}`;

const day = (date: Date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** As it was when the page was made. The exact time is in the title. */
export function ago(date: Date): Html {
  const minutes = Math.floor((Date.now() - date.getTime()) / 60_000);
  const text =
    minutes < 1 ? 'just now'
    : minutes < 60 ? `${plural(minutes, 'minute')} ago`
    : minutes < 24 * 60 ? `${plural(Math.floor(minutes / 60), 'hour')} ago`
    : minutes < 30 * 24 * 60 ? `${plural(Math.floor(minutes / 60 / 24), 'day')} ago`
    : day(date);
  return html`<time datetime="${date.toISOString()}" title="${date.toISOString().slice(0, 16).replace('T', ' ')} UTC" class="nowrap">${text}</time>`;
}
