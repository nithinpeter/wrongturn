/** Everything around a project: making one, its settings, invites, and accounts. */
import type { Limits } from '../limits.js';
import type { Key, KeyKind, Member, Person, Project, Role } from '../store.js';
import type { NewKeys } from './connect.js';
import { ago, beside, copyable, home, html, type Html, main, page, type Place, set } from './html.js';

export const messagePage = (title: string, text: string): string =>
  page('plain', title, {}, beside(html`<h1>${title}</h1><p>${text}</p><p><a href="/">Go to your projects</a></p>`));

export const newProjectPage = (place: Place): string =>
  page('plain', 'New project', { ...place, here: 'New project' }, beside(html`<h1>${place.projects?.length ? 'New project' : 'Your first project'}</h1>
<p>A project holds the conversations of one or more agents, and everyone in it can read them.</p>
<form class="stack" method="post" action="/new">
<label>Name <input name="name" maxlength="60" placeholder="Support" required autofocus autocomplete="off"></label>
<button>Make project</button>
</form>`));

export const accountPage = (place: Place): string =>
  page('plain', 'Account', { ...place, here: 'Account' }, main(html`<h1>Account</h1>
${set('who', 'You', undefined, html`<p>${place.person!.name}<br><span class="soft">${place.person!.email}</span></p>
<p class="soft small">From Google or GitHub, each time you sign in.</p>`)}
${set('sessions', 'Signed in', html`<p>A session lasts 30 days.</p>`, html`<form method="post" action="/account/sign-out"><button class="outline">Sign out everywhere</button></form>`)}
${set('delete', 'Delete your account', html`<p>With the keys you made, and the projects nobody else is in. This cannot be undone.</p>`, html`<details><summary>Delete my account</summary><div><form method="post" action="/account/delete"><button>Delete it for good</button></form></div></details>`)}`));

export const invitePage = (project: Project, token: string, person: Person | undefined): string => {
  const path = `/invite/${token}`;
  return page('plain', `Join ${project.name}`, {}, beside(html`<h1>Join ${project.name}</h1>
<p>You will see every conversation in it, and can make keys. The others in it see your name and email address.</p>
${person
    ? html`<form class="stack" method="post" action="${path}"><button>Join</button></form><p class="soft small" style="margin-top:1rem">You are signed in as ${person.email || person.name}.</p>`
    : html`<p style="margin-top:1.5rem"><a class="button" href="/login?next=${encodeURIComponent(path)}">Sign in to join</a></p>`}`));
};

export const KIND_NAMES: Record<KeyKind, string> = { send: 'Send traces', check: 'Run checks' };

export interface Settings {
  person: Person;
  role: Role;
  limits: Limits;
  /** The address of an invite that was just made. */
  invite?: string;
  keys: Key[];
  newKeys: NewKeys;
  members: Member[];
  bytes: number;
}

const megabytes = (bytes: number) => (bytes > 0 && bytes < 1_000_000 ? 'less than 1' : Math.round(bytes / 1_000_000).toLocaleString('en'));

export function settingsPage(place: Place, project: Project, { person, role, limits, invite, keys, newKeys, members, bytes }: Settings): string {
  const at = `${home(project)}/settings`;
  const isOwner = role === 'owner';
  const fresh = (Object.entries(newKeys) as [KeyKind, string][]).map(([kind, key]) => html`<p><b>${KIND_NAMES[kind]}</b>. Copy it now. It is not shown again.</p>${copyable(key, 'key')}`);

  const keyList = html`${fresh}<div class="scroll"><table><thead><tr><th>Key</th><th>For</th><th>Made by</th><th>Last used</th><th></th></tr></thead><tbody>
${keys.map(({ id, kind, prefix, by, lastUsedAt }) => html`<tr><td><code>${prefix}…</code></td><td>${KIND_NAMES[kind]}</td><td>${by}</td><td>${lastUsedAt ? ago(lastUsedAt) : html`<span class="soft">never</span>`}</td>
<td class="act"><form method="post" action="${at}/keys/${id}/revoke"><button class="link">Revoke</button></form></td></tr>`)}
</tbody></table></div>
<form class="row" method="post" action="${at}/keys"><label>New key <select name="kind"><option value="send">Send traces</option><option value="check">Run checks</option></select></label><button class="outline">Make key</button></form>`;

  const actions = (member: Member): Html | false => {
    const isMe = member.id === person.id;
    if (!isOwner && !isMe) return false;
    return html`${isOwner && !isMe && member.role === 'member' && html`<form method="post" action="${at}/members/${member.id}/owner" style="display:inline"><button class="link">Make owner</button></form> &nbsp; `}<form method="post" action="${at}/members/${member.id}/remove" style="display:inline"><button class="link">${isMe ? 'Leave' : 'Remove'}</button></form>`;
  };
  const memberList = html`<div class="scroll"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th></th></tr></thead><tbody>
${members.map((member) => html`<tr><td>${member.name}</td><td class="any">${member.email || html`<span class="soft">private</span>`}${!member.emailVerified && member.email && html` <span class="label">not checked</span>`}</td><td>${member.role}</td><td class="act">${actions(member)}</td></tr>`)}
</tbody></table></div>
${invite ? html`<p style="margin-top:1rem">Send this to one person. It works once, for ${limits.inviteDays} days.</p>${copyable(invite, 'invite')}` : isOwner && html`<form class="row" method="post" action="${at}/invites"><button class="outline">Invite someone</button></form>`}`;

  return page('copy', `Settings of ${project.name}`, { ...place, here: 'Settings' }, main(html`<h1>Settings</h1>
${set('keys', 'Keys', html`<p>Your agent has one to send traces. It can read nothing. Your CI has the other, to read a day and report what it found.</p>`, keyList)}
${set('people', 'People', html`<p>Everyone here reads every conversation.</p>`, memberList)}
${set('storage', 'Storage', html`<p>Conversations are deleted after ${limits.keepDays} days.</p>`, html`<p>${megabytes(bytes)} of ${megabytes(limits.bytes)} MB</p>`)}
${isOwner && set('name', 'Name', undefined, html`<form class="row" method="post" action="${at}/name"><label>Name <input name="name" value="${project.name}" maxlength="60" required autocomplete="off"></label><button class="outline">Rename</button></form>`)}
${isOwner && set('delete', 'Delete this project', html`<p>With every conversation in it. This cannot be undone.</p>`, html`<details><summary>Delete ${project.name}</summary><div><form class="row" method="post" action="${at}/delete"><label>Type its name <input name="name" required autocomplete="off"></label><button>Delete it for good</button></form></div></details>`)}`));
}
