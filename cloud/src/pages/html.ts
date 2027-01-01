/** What every page is made of: escaping, the header, and the parts that several share. */
import { readFileSync } from 'node:fs';

import type { Person, Project } from '../store.js';
import { FONT_FILE, STYLE } from './files.js';
import { MORPH, type PageName, SCRIPTS } from './scripts.js';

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

const picture = raw('<svg viewBox="0 0 480 416" fill="none" stroke-width="7" aria-hidden="true" preserveAspectRatio="xMaxYMin meet"><path stroke="currentColor" d="M150 416V0"/><path stroke="var(--mark)" d="M150 262L262 118H480"/><g fill="var(--paper)" stroke-width="5"><g stroke="currentColor"><circle cx="150" cy="358" r="10"/><circle cx="150" cy="284" r="10"/><circle cx="150" cy="112" r="10"/><circle cx="150" cy="38" r="10"/></g><g stroke="var(--mark)"><circle cx="318" cy="118" r="10"/><circle cx="420" cy="118" r="10"/></g></g></svg>');

const LINKS = html`<footer><div class="in"><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="${SITE}/">Docs</a><a href="https://github.com/nithinpeter/wrongturn">GitHub</a></div></footer>`;

export interface Place {
  person?: Person;
  /** Theirs, to switch between. */
  projects?: Project[];
  project?: Project;
  /** The link in the header that leads to this very page. */
  here?: 'connect' | 'settings' | 'sign-in';
}

export const home = ({ slug }: Project) => `/p/${slug}`;
/** The logo's own fork, where there is no room for the name. */
const FORK = raw('<svg class="fork" width="40" height="44" viewBox="0 0 22 24" fill="none" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path stroke="currentColor" d="M6 22V2"/><path stroke="var(--mark)" d="M6 16l6-8h8"/></svg>');
const CHEVRON = raw('<svg width="10" height="14" viewBox="0 0 12 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2.5 6L6 2.5 9.5 6M2.5 10L6 13.5 9.5 10"/></svg>');

function header({ person, projects = [], project, here }: Place): Html {
  const current = (one: Place['here']) => one === here && html` aria-current="page"`;
  const links = (kind: string) => project && person && html`<a class="${kind}" href="${home(project)}/connect"${current('connect')}>Connect</a><a class="${kind}" href="${home(project)}/settings"${current('settings')}>Settings</a>`;
  const switcher = person && (project || projects.length > 0) && html`<button type="button" class="chevron" popovertarget="projects"${project && html` aria-label="Switch project"`}>${!project && 'Projects'}${CHEVRON}</button>
<div class="menu" id="projects" popover>${projects.map((one) => html`<a href="${home(one)}"${one.slug === project?.slug && html` aria-current="true"`}>${one.name}</a>`)}<hr><a href="/new">New project</a></div>`;
  const account = person && html`<button type="button" class="me" popovertarget="me" aria-label="${project ? 'Menu and your account' : 'Your account'}, ${person.name}">${[...person.name.trim()][0]?.toUpperCase() ?? '?'}</button>
<div class="menu right" id="me" popover>${project && html`${links('narrow')}<hr class="narrow">`}<p><b>${person.name}</b><br><span class="soft">${person.email}</span></p><hr><a href="/account">Account</a><form method="post" action="/logout"><button>Sign out</button></form></div>`;
  return html`<header class="top"><div class="in"><a class="home" href="/" aria-label="wrongturn"><span class="logo">${raw(LOGO)}</span>${FORK}</a>
${(project || switcher) && html`<nav class="crumb" aria-label="Project">${project && html`<a href="${home(project)}">${project.name}</a>`}${switcher}</nav>`}
<div class="end">${links('wide')}${!person && here !== 'sign-in' && html`<a href="/login">Sign in</a>`}${account}</div></div></header>`;
}

/** `name` is the function's name, which decides the script and with it the policy. */
export function page(name: PageName, title: string, place: Place, body: Html): string {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#fbfaf7" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0e0c0a" media="(prefers-color-scheme: dark)">
<title>${title} · wrongturn</title>
${raw(ICON)}
<link rel="preload" as="font" type="font/woff2" href="${FONT_FILE}" crossorigin>
<style>${raw(STYLE)}</style>
<script>${raw(MORPH)}</script>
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

export const main = (body: Html, kind = '') => html`<main id="main" tabindex="-1" class="in ${kind}">${body}</main>`;
/** For signing in, and for an invite. */
export const beside = (body: Html) => main(html`<div>${body}</div>${picture}`, 'beside');

export const problem = (text: string | undefined) => text && html`<p class="alert" role="alert">${text}</p>`;

/** As in the docs: names are strong, notes are soft, and nothing has a color. */
const inked = (text: string) => text.split('\n').map((line, index) => {
  const [, before, name, after] = /^(\s*(?:- )?)([\w-]+)(:(?: .*)?)$/.exec(line) ?? [];
  return html`${index > 0 && '\n'}${/^\s*#/.test(line) ? html`<span class="code-note">${line}</span>` : name ? html`${before}<span class="code-key">${name}</span>${after}` : line}`;
});

/** The pre can be reached with the keyboard, because it scrolls sideways. */
export const copyable = (text: string, label: string) =>
  html`<div class="copy"><pre tabindex="0" role="region" aria-label="${label}"><code>${inked(text)}</code></pre><button type="button" data-copy aria-label="Copy ${label}">Copy</button></div>`;

export const set = (id: string, title: string, about: Html | undefined, body: Html) =>
  html`<section class="set" id="${id}" aria-labelledby="${id}-title"><div><h2 id="${id}-title">${title}</h2>${about}</div><div>${body}</div></section>`;

/** A button that asks once more before it does something that cannot be undone. */
export const sure = ({ id, name, kind = 'link', side = 'right', text, action, does }: { id: string; name: string; kind?: 'link' | 'danger'; side?: 'left' | 'right'; text: string; action: string; does: string }) =>
  html`<button type="button" class="${kind}" popovertarget="${id}">${name}</button><div class="menu ${side} sure" id="${id}" popover role="dialog" aria-labelledby="${id}-text"><p id="${id}-text">${text}</p><form method="post" action="${action}"><button class="danger">${does}</button><button type="button" popovertarget="${id}" popovertargetaction="hide" autofocus>Cancel</button></form></div>`;

export const plural = (count: number, word: string) => `${count.toLocaleString('en')} ${word}${count === 1 ? '' : 's'}`;

/** Making one takes longer than using it a thousand times. */
export const dates = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' });
  return (day: string | Date) => format.format(new Date(day));
};
const day = dates({ day: 'numeric', month: 'short', year: 'numeric' });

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
