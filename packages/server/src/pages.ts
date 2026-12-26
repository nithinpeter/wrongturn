/** The pages around the viewer: signing in, projects and their settings. */
import { LOGO } from 'wrongturn/viewer';

import type { Activity, ApiKey, Member, Project, Session } from './db.js';

class Html {
  constructor(readonly text: string) {}
}

function escape(value: unknown): string {
  if (value instanceof Html) return value.text;
  if (Array.isArray(value)) return value.map(escape).join('');
  if (value === undefined || value === null || value === false) return '';
  return String(value).replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

/** Values are escaped, unless they are `html` themselves. */
function html(parts: TemplateStringsArray, ...values: unknown[]): Html {
  return new Html(parts.reduce((text, part, index) => text + escape(values[index - 1]) + part));
}

const STYLE = `
:root { color-scheme: light dark; --paper: light-dark(#fbfaf7, #0c0a09); --raised: light-dark(#f3f0eb, #1b1815); --line: light-dark(#d9d4cb, #37322d); --field: light-dark(#817a71, #817a71); --ink: light-dark(#0c0a09, #f4efe7); --soft: light-dark(#5d5750, #b0a99f); --wrong: light-dark(#b04508, #ff9354); }
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 16px/1.5 Overpass, 'Helvetica Neue', Arial, sans-serif; }
a { color: inherit; text-underline-offset: .2em; }
:focus-visible { outline: 2px solid var(--wrong); outline-offset: 2px; }
header { padding: .6rem clamp(1rem, 4vw, 3rem); border-bottom: 1px solid var(--line); display: flex; flex-wrap: wrap; gap: .25rem .6rem; align-items: center; }
header a { text-decoration: none; }
header a:hover { text-decoration: underline; }
header .home svg { display: block; height: 2.9rem; }
header form { margin: 0 0 0 auto; }
main { padding: 1.5rem clamp(1rem, 4vw, 3rem) 5rem; max-width: 60rem; }
h1 { font-size: 1.7rem; line-height: 1.2; margin: 0 0 1rem; }
h2 { font-size: 1.15rem; margin: 2.5rem 0 .5rem; }
p { margin: 0 0 .8rem; max-width: 65ch; }
.soft { color: var(--soft); }
.wrong { color: var(--wrong); }
table { border-collapse: collapse; width: 100%; }
th { text-align: left; color: var(--soft); font-size: .875rem; }
th, td { padding: .55rem 1.25rem .55rem 0; border-bottom: 1px solid var(--line); }
td form { margin: 0; }
code, pre { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: .875em; }
pre { background: var(--raised); border-radius: 4px; padding: .8rem; overflow-x: auto; user-select: all; }
form.row { display: flex; flex-wrap: wrap; gap: .75rem; align-items: end; margin: 1rem 0; }
label { display: grid; gap: .25rem; font-weight: 600; }
input, select { font: inherit; color: inherit; background: transparent; border: 1px solid var(--field); border-radius: 4px; padding: .5rem .7rem; width: 20rem; max-width: 100%; }
button { font: inherit; color: var(--paper); background: var(--ink); border: 1px solid var(--ink); border-radius: 4px; padding: .5rem 1rem; cursor: pointer; }
a.button { display: inline-block; color: var(--paper); background: var(--ink); border-radius: 4px; padding: .5rem 1rem; text-decoration: none; }
label.check { display: flex; gap: .5rem; align-items: center; font-weight: 400; align-self: flex-end; padding-bottom: .55rem; }
label select { width: auto; }
label.check input { width: 1.1rem; height: 1.1rem; }
button.quiet { color: inherit; background: none; border: 0; padding: 0; text-decoration: underline; text-underline-offset: .2em; }
button.danger { background: var(--wrong); border-color: var(--wrong); }
.scroll { overflow-x: auto; }
`;

function page(title: string, crumbs: Html | undefined, body: Html): string {
  const signOut = html`<form method="post" action="/logout"><button class="quiet">Sign out</button></form>`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${new Html(STYLE)}</style>
</head>
<body>
<header><a class="home" href="/">${new Html(LOGO)}</a>${crumbs}${crumbs && signOut}</header>
<main>${body}</main>
</body>
</html>`.text;
}

const problem = (text: string | undefined) => text && html`<p class="wrong" role="alert">${text}</p>`;
const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : 'never');

/** The form goes to the page's own address, so that `?next=` and the run after the `#` are not lost. */
export function loginPage({ error, password, sso }: { error?: string; password: boolean; sso?: string }): string {
  const withAccount = sso && html`<p><a class="button" href="${sso}">Sign in with your company account</a></p>`;
  return page('Sign in · wrongturn', undefined, html`<h1>Sign in</h1>
${problem(error)}
${withAccount}
${password && html`<form class="row" method="post">
<label>${sso ? 'Admin password' : 'Password'} <input type="password" name="password" autocomplete="current-password" required></label>
<button>Sign in</button>
</form>`}`);
}

export function projectsPage(projects: Project[], { error, admin }: { error?: string; admin: boolean }): string {
  const list = html`<div class="scroll"><table>
<thead><tr><th>Project</th><th>Runs</th><th>Latest</th></tr></thead>
<tbody>${projects.map(({ name, runs, latest }) => html`<tr><td><a href="/p/${name}/">${name}</a></td><td>${runs}</td><td>${day(latest)}</td></tr>`)}</tbody>
</table></div>`;

  return page('wrongturn', html``, html`<h1>Projects</h1>
${projects.length > 0 ? list : html`<p>A project holds the runs of one repository. Create one to start sending runs.</p>`}
<h2>New project</h2>
${problem(error)}
<form class="row" method="post" action="/projects">
<label>Name <input name="name" placeholder="support-agent" pattern="[a-z0-9]([a-z0-9\\-]*[a-z0-9])?" maxlength="60" title="Lowercase letters, numbers and dashes" autocapitalize="none" required></label>
<button>Create project</button>
</form>
${admin && html`<p><a href="/activity">Activity</a></p>`}`);
}

export interface NewKey {
  key: string;
  /** Where this server is, as the browser sees it. */
  origin: string;
}

export interface Settings {
  keys: ApiKey[];
  members: Member[];
  /** Ids of the runs that stay when old ones are deleted. */
  kept: string[];
  /** Whether people can sign in with an account, so that members mean anything. */
  sso: boolean;
  created?: NewKey;
  error?: string;
}

export function settingsPage(project: string, { keys, members, kept, sso, created, error }: Settings): string {
  const shown = created && html`<h2>Your new key</h2>
<p>Copy it now, because it is not shown again. Put it in <code>.env</code> next to <code>wrongturn.config.ts</code>, or in your CI's secrets:</p>
<pre>WRONGTURN_URL=${created.origin}
WRONGTURN_API_KEY=${created.key}</pre>
<p>Every <code>wrongturn run</code> is then sent here too, with its inputs and replies.</p>`;

  const list = html`<div class="scroll"><table>
<thead><tr><th>Name</th><th>Starts with</th><th>Can</th><th>Created</th><th>Expires</th><th>Last used</th><th></th></tr></thead>
<tbody>${keys.map((key) => html`<tr><td>${key.name}</td><td><code>${key.prefix}</code></td><td>${['send', key.canRead && 'read', key.makesBaselines && 'make baselines'].filter(Boolean).join(', ')}</td><td>${day(key.createdAt)}</td><td>${day(key.expiresAt)}</td><td>${day(key.lastUsedAt)}</td>
<td><form method="post" action="/p/${project}/keys/${key.id}/delete"><button class="quiet" aria-label="Revoke ${key.name}">Revoke</button></form></td></tr>`)}</tbody>
</table></div>`;

  const people = html`<h2>Members</h2>
<p>Only members and admins see this project. <code>@acme.com</code> lets in everyone with an address there. <code>group:evals</code> lets in a group of your provider. Managers can change these settings.</p>
${members.length > 0 && html`<div class="scroll"><table>
<thead><tr><th>Address</th><th>Can</th><th></th></tr></thead>
<tbody>${members.map(({ name, manages }) => html`<tr><td>${name}</td><td>${manages ? 'manage' : 'view'}</td>
<td><form method="post" action="/p/${project}/members/remove"><input type="hidden" name="name" value="${name}"><button class="quiet" aria-label="Remove ${name}">Remove</button></form></td></tr>`)}</tbody>
</table></div>`}
<form class="row" method="post" action="/p/${project}/members">
<label>Address <input name="name" placeholder="maya@acme.com" maxlength="200" autocapitalize="none" required></label>
<label class="check"><input type="checkbox" name="manages"> Can manage</label>
<button>Add member</button>
</form>`;

  return page(`Settings · ${project} · wrongturn`, html`<span class="soft">/</span><a href="/p/${project}/">${project}</a>`, html`<h1>Settings</h1>
${problem(error)}
${shown}
<h2>API keys</h2>
<p>A key can send runs to this project. CI also needs to read them, to compare a pull request with <code>server:main</code>.</p>
<p>As soon as one key makes baselines, only runs sent with such a key are compared with, so run the evals on your main branch once right after. Give it to the job on your main branch and to nothing else, so that a pull request cannot send the run it is compared with.</p>
${keys.length > 0 && list}
<form class="row" method="post" action="/p/${project}/keys">
<label>Name <input name="name" placeholder="CI" maxlength="60" required></label>
<label class="check"><input type="checkbox" name="read"> Can read runs</label>
<label class="check"><input type="checkbox" name="baselines"> Makes baselines</label>
<label>Expires <select name="days"><option value="">never</option><option value="90">in 90 days</option><option value="365">in a year</option></select></label>
<button>Create key</button>
</form>
${sso && people}
<h2>Keep a run</h2>
<p>A run you compare with every night, with <code>--compare server:&lt;its id&gt;</code>, should stay when the server deletes old ones.</p>
${kept.length > 0 && html`<table><tbody>${kept.map((id) => html`<tr><td><a href="/p/${project}/run/${id}"><code>${id}</code></a></td>
<td><form method="post" action="/p/${project}/runs/release"><input type="hidden" name="id" value="${id}"><button class="quiet" aria-label="Stop keeping ${id}">Stop keeping</button></form></td></tr>`)}</tbody></table>`}
<form class="row" method="post" action="/p/${project}/runs/keep">
<label>Its id, from the end of its address <input name="id" autocomplete="off" autocapitalize="none" required></label>
<button>Keep run</button>
</form>
<h2>Delete one run</h2>
<form class="row" method="post" action="/p/${project}/runs/delete">
<label>Its id, from the end of its address <input name="id" autocomplete="off" autocapitalize="none" required></label>
<button class="danger">Delete run</button>
</form>
<h2>Delete this project</h2>
<p>Deletes its runs and keys from this server, for good. Runs saved on your own machine stay.</p>
<form class="row" method="post" action="/p/${project}/delete">
<label>Type ${project} to confirm <input name="confirm" autocomplete="off" autocapitalize="none" required></label>
<button class="danger">Delete project</button>
</form>`);
}

export function messagePage(title: string, text: string): string {
  return page(`${title} · wrongturn`, undefined, html`<h1>${title}</h1><p>${text}</p><p><a href="/">All projects</a></p>`);
}

export function activityPage(activity: Activity[], sessions: Session[]): string {
  const minute = (at: Date) => at.toISOString().slice(0, 16).replace('T', ' ');
  return page('Activity · wrongturn', html``, html`<h1>Activity</h1>
<h2>Signed in now</h2>
<div class="scroll"><table>
<thead><tr><th>Who</th><th>Since</th><th>Until</th><th></th></tr></thead>
<tbody>${sessions.map(({ id, who, createdAt, expiresAt }) => html`<tr><td>${who}</td><td>${minute(createdAt)}</td><td>${minute(expiresAt)}</td>
<td><form method="post" action="/sessions/${id}/end"><button class="quiet" aria-label="Sign out ${who} everywhere">Sign out everywhere</button></form></td></tr>`)}</tbody>
</table></div>
<h2>What happened</h2>
<p>The latest ${activity.length} changes and sign-ins. Times are in UTC. The log of the server has them all, and who read which run.</p>
<div class="scroll"><table>
<thead><tr><th>When</th><th>Who</th><th>Project</th><th>What</th></tr></thead>
<tbody>${activity.map(({ at, who, project, what }) => html`<tr><td>${minute(at)}</td><td>${who}</td><td>${project}</td><td>${what}</td></tr>`)}</tbody>
</table></div>`);
}
