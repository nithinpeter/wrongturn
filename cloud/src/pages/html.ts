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

/** Orange means wrong. Focus, links and buttons that delete are not wrong, so they have no color. */
const STYLE = `
:root { color-scheme: light dark; --paper: light-dark(#fbfaf7, #0c0a09); --raised: light-dark(#f3f0eb, #1b1815); --line: light-dark(#d9d4cb, #37322d); --field: light-dark(#817a71, #817a71); --ink: light-dark(#0c0a09, #f4efe7); --soft: light-dark(#5d5750, #b0a99f); --wrong: light-dark(#b04508, #ff9354); --gutter: clamp(1rem, 4vw, 3rem); --mono: 'Overpass Mono', ui-monospace, Menlo, Consolas, monospace; }
* { box-sizing: border-box; }
html { scroll-padding-top: 1.5rem; -webkit-text-size-adjust: 100%; }
body { margin: 0; min-height: 100vh; display: flex; flex-direction: column; background: var(--paper); color: var(--ink); font: 16px/1.5 Overpass, 'Helvetica Neue', Arial, sans-serif; }
a { color: inherit; text-underline-offset: .2em; text-decoration-thickness: 1px; }
a:hover { text-decoration-thickness: 2px; }
:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.skip { position: absolute; left: -999px; }
.skip:focus { left: var(--gutter); top: .5rem; background: var(--paper); padding: .5rem; z-index: 1; }

header.top { padding: .6rem var(--gutter); border-bottom: 1px solid var(--line); display: flex; gap: .25rem .6rem; align-items: center; min-height: 4.15rem; }
header.top a { text-decoration: none; }
header.top a:hover { text-decoration: underline; }
header.top .home svg { display: block; height: 2.9rem; width: 8.46rem; }
.crumbs { display: flex; flex-wrap: wrap; gap: .1rem .6rem; align-items: center; min-width: 0; }
.crumb { display: flex; gap: .6rem; align-items: center; min-width: 0; }
.crumb > * { overflow-wrap: anywhere; min-width: 0; }
.crumb > button { flex: none; }
.end { margin-left: auto; display: flex; gap: 1rem; align-items: center; flex: none; }
button.chevron { background: none; border: 1px solid transparent; color: var(--soft); padding: .15rem .3rem; line-height: 0; margin-left: -.45rem; }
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

main { flex: 1; width: 100%; padding: clamp(1.5rem, 4vw, 2.5rem) var(--gutter) 5rem; max-width: 90rem; }
main:focus { outline: none; }
h1 { font-size: clamp(1.7rem, 3vw, 2.1rem); line-height: 1.15; letter-spacing: -.02em; margin: 0 0 .75rem;  overflow-wrap: anywhere; text-wrap: balance; }
h2 { font-size: 1.15rem; line-height: 1.3; margin: 0 0 .5rem; }
h3 { font-size: 1rem; margin: 1.5rem 0 .4rem; }
p { margin: 0 0 .8rem; max-width: 62ch; overflow-wrap: break-word; }
.soft { color: var(--soft); }
.wrong { color: var(--wrong); }
.small { font-size: .875rem; }
code, pre { font-family: var(--mono); font-size: .875em; }
:not(pre) > code { overflow-wrap: anywhere; }
pre { margin: 0; white-space: pre; overflow-x: auto; }
.alert { border-left: 4px solid var(--wrong); padding: .3rem 0 .3rem .9rem; margin: 0 0 1.5rem; color: var(--wrong); }
.label { border: 1px solid var(--line); border-radius: 4px; padding: 0 .4rem; font-size: .8125rem; font-weight: 400; color: var(--soft); white-space: nowrap; }

table { border-collapse: collapse; width: 100%; }
th { text-align: left; color: var(--soft); font-size: .875rem; }
th, td { padding: .6rem 1.25rem .6rem 0; border-bottom: 1px solid var(--line); vertical-align: top; }
th:last-child, td:last-child { padding-right: 0; }
td form { margin: 0; }
td.act { text-align: right; white-space: nowrap; }
.any { overflow-wrap: anywhere; min-width: 9rem; }
.scroll { overflow-x: auto; }
.nowrap { white-space: nowrap; }

form.row { display: flex; flex-wrap: wrap; gap: .75rem; align-items: end; margin: 1rem 0 0; }
form.stack { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.25rem; justify-items: start; margin: 1.5rem 0 0; }
label { display: grid; grid-template-columns: minmax(0, 1fr); gap: .25rem; font-weight: 600; max-width: 100%; }
label > span { font-weight: 400; color: var(--soft); font-size: .875rem; max-width: 52ch; }
input, select, textarea { font: inherit; font-weight: 400; color: inherit; background: var(--paper); border: 1px solid var(--field); border-radius: 4px; padding: .5rem .7rem; width: 20rem; max-width: 100%; }
textarea { width: 36rem; min-height: 6rem; resize: vertical; }
::placeholder { color: var(--soft); opacity: 1; }
select { width: auto; }
label.check { display: grid; grid-template-columns: auto 1fr; gap: 0 .6rem; font-weight: 400; }
label.check input { width: 1.1rem; height: 1.1rem; margin: .2rem 0 0; accent-color: var(--ink); }
label.check span { grid-column: 2; }
fieldset { border: 0; margin: 0; padding: 0; display: grid; gap: .6rem; min-width: 0; }
legend { padding: 0; font-weight: 600; margin-bottom: .4rem; }
button, a.button { font: inherit; display: inline-block; color: var(--paper); background: var(--ink); border: 1px solid var(--ink); border-radius: 4px; padding: .5rem 1rem; cursor: pointer; text-decoration: none; }
button:hover, a.button:hover { opacity: .85; }
button:disabled { opacity: .5; cursor: default; }
button.outline, a.outline { color: inherit; background: none; border-color: var(--field); }
button.link { color: inherit; background: none; border: 0; padding: 0; text-decoration: underline; text-underline-offset: .2em; }

/* One thing to change: what it is on the left, how on the right. */
.set { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); gap: 1rem 3rem; padding: 2rem 0; border-top: 1px solid var(--line); }
h1 + .set { margin-top: 1.75rem; }
.set > * { min-width: 0; }
.set > :first-child p { color: var(--soft); font-size: .9375rem; }
.set form.row:first-child, .set form.stack:first-child { margin-top: 0; }
.set details { margin-top: 1.25rem; }
summary { cursor: pointer; font-weight: 600; }
details > div { padding: 1rem 0 0; }

/* Something to copy. */
.copy { display: flex; align-items: stretch; border: 1px solid var(--line); border-radius: 4px; background: var(--raised); margin: .75rem 0 1rem; overflow: hidden; }
.copy pre { flex: 1; min-width: 0; padding: .75rem .9rem; }
.copy pre:focus-visible { outline-offset: -2px; }
.copy button { flex: none; width: 5.5rem; padding: .4rem 0; border: 0; border-left: 1px solid var(--line); border-radius: 0; background: none; color: inherit; font-size: .9375rem; }
.copy button:hover { background: var(--line); opacity: 1; }

/* Beside a page with one thing to do: a line, and one that leaves it. */
.beside { display: grid; grid-template-columns: minmax(0, 30rem) minmax(0, 1fr); gap: 3rem; max-width: none; }
.beside > svg { justify-self: end; width: 100%; max-width: 30rem; height: 26rem; }
footer { padding: 1.25rem var(--gutter); border-top: 1px solid var(--line); display: flex; flex-wrap: wrap; gap: .4rem 1.5rem; color: var(--soft); font-size: .875rem; }

@media (max-width: 56rem) { .beside { grid-template-columns: minmax(0, 1fr); } .beside > svg { display: none; } }
@media (max-width: 44rem) {
  header.top { flex-wrap: wrap; }
  .crumbs:not(:empty) { order: 1; flex-basis: 100%; }
  .menu { top: 7.5rem; }
  .set { grid-template-columns: minmax(0, 1fr); padding: 1.5rem 0; }
  th, td { padding-right: .8rem; }
  form:not(.row) > label, form.row > label:has(input) { width: 100%; }
  input:not([type=checkbox]), textarea { width: 100%; }
}
/* Next to the button that opened it, where the browser can do that. */
@supports (position-area: bottom) { .menu { inset: auto; margin: .35rem 0; position-area: bottom span-right; position-try-fallbacks: flip-inline; } .menu.right { inset: auto; position-area: bottom span-left; } }
@media (prefers-reduced-motion: no-preference) { .waiting::before { animation: wait 1.6s ease-in-out infinite; } @keyframes wait { 50% { opacity: .25; } } }
`;

export const road = raw('<svg viewBox="0 0 480 416" fill="none" stroke-width="7" aria-hidden="true" preserveAspectRatio="xMaxYMin meet"><path stroke="currentColor" d="M150 416V0"/><path stroke="var(--wrong)" d="M150 262L262 118H480"/><g fill="var(--paper)" stroke-width="5"><g stroke="currentColor"><circle cx="150" cy="358" r="10"/><circle cx="150" cy="284" r="10"/><circle cx="150" cy="112" r="10"/><circle cx="150" cy="38" r="10"/></g><g stroke="var(--wrong)"><circle cx="318" cy="118" r="10"/><circle cx="420" cy="118" r="10"/></g></g></svg>');

const LINKS = html`<footer><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="${SITE}/">Docs</a><a href="https://github.com/nithinpeter/wrongturn">GitHub</a></footer>`;

export interface Place {
  person?: Person;
  /** Theirs, to switch between. */
  projects?: Project[];
  project?: Project;
  /** The last crumb, when the page is not the project itself. */
  here?: string;
  style?: string;
}

const slash = html`<span class="soft" aria-hidden="true">/</span>`;
export const home = ({ slug }: Project) => `/p/${slug}`;

function header({ person, projects = [], project, here }: Place): Html {
  const switcher = person && html`<button type="button" class="chevron" popovertarget="projects" aria-label="Switch project"><svg width="12" height="16" viewBox="0 0 12 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2.5 6L6 2.5 9.5 6M2.5 10L6 13.5 9.5 10"/></svg></button>
<div class="menu" id="projects" popover>${projects.map((one) => html`<a href="${home(one)}"${one.slug === project?.slug && html` aria-current="true"`}>${one.name}</a>`)}<hr><a href="/new">New project</a></div>`;
  const account = person && html`<button type="button" class="me" popovertarget="me" aria-label="Your account, ${person.name}">${[...person.name.trim()][0]?.toUpperCase() ?? '?'}</button>
<div class="menu right" id="me" popover><p><b>${person.name}</b><br><span class="soft">${person.email}</span></p><hr><a href="/account">Account</a><form method="post" action="/logout"><button>Sign out</button></form></div>`;
  return html`<header class="top"><a class="home" href="/" aria-label="wrongturn">${raw(LOGO)}</a>
<nav class="crumbs" aria-label="Where you are">${project && html`<span class="crumb">${slash}<a href="${home(project)}">${project.name}</a>${switcher}</span>`}${here && html`<span class="crumb">${slash}<span aria-current="page">${here}</span></span>`}</nav>
<div class="end">${project && person && html`<a href="${home(project)}/connect">Connect</a><a href="${home(project)}/settings">Settings</a>`}${!person && here !== 'Sign in' && html`<a href="/login">Sign in</a>`}${account}</div></header>`;
}

/** `name` is the function's name, which decides the script and with it the policy. */
export function page(name: PageName, title: string, place: Place, body: Html): string {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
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
/** For a page with one thing to do. */
export const beside = (body: Html) => main(html`<div>${body}</div>${road}`, 'beside');

export const problem = (text: string | undefined) => text && html`<p class="alert" role="alert">${text}</p>`;

/** The pre can be reached with the keyboard, because it scrolls sideways. */
export const copyable = (text: string, label: string) =>
  html`<div class="copy"><pre tabindex="0" role="region" aria-label="${label}"><code>${text}</code></pre><button type="button" data-copy aria-label="Copy ${label}">Copy</button></div>`;

export const set = (id: string, title: string, about: Html | undefined, body: Html) =>
  html`<section class="set" id="${id}" aria-labelledby="${id}-title"><div><h2 id="${id}-title">${title}</h2>${about}</div><div>${body}</div></section>`;

export const plural = (count: number, word: string) => `${count.toLocaleString('en')} ${word}${count === 1 ? '' : 's'}`;
/** `a, b and c` */
export const listed = (names: string[]) => new Intl.ListFormat('en-GB').format(names);

const day = (date: Date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const on = (date: Date) => html`<time datetime="${date.toISOString()}" class="nowrap">${day(date)}</time>`;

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
