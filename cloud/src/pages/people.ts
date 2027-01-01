/** Everything around a project: making one, its settings, invites, and accounts. */
import type { Limits } from '../limits.js';
import type { Key, KeyKind, Member, Person, Project, Role } from '../store.js';
import type { NewKeys } from './connect.js';
import { ago, beside, copyable, home, html, type Html, main, page, type Place, set, sure } from './html.js';

export const messagePage = (place: Place, title: string, text: string, back?: string): string =>
  page('plain', title, place, main(html`<h1>${title}</h1><p style="margin-top:.6rem">${text}</p><p>${back ? html`<a href="${back}">Back to settings</a>` : html`<a href="/">Go to your projects</a>`}</p>`));

export const newProjectPage = (place: Place): string =>
  page('plain', 'New project', place, main(html`<h1>New project</h1>
<p class="soft" style="margin-top:.5rem">Everyone in a project can read all its conversations.</p>
<form class="stack" method="post" action="/new">
<label>Name <input name="name" maxlength="60" placeholder="Support" required autofocus autocomplete="off"></label>
<button>Create project</button>
</form>`));

export const accountPage = (place: Place): string =>
  page('plain', 'Account', place, main(html`<h1>Account</h1>
${set('who', 'You', undefined, html`<p>${place.person!.name}<br><span class="soft">${place.person!.email}</span></p>
<p class="soft small">From your Google or GitHub account.</p>`)}
${set('sessions', 'Sessions', undefined, html`<form method="post" action="/account/sign-out"><button class="outline">Sign out everywhere</button></form>`)}
${set('delete', 'Delete account', html`<p>Also deletes the keys you created, and projects nobody else is in.</p>`, sure({ id: 'sure-delete', name: 'Delete account', kind: 'danger', side: 'left', text: 'This cannot be undone.', action: '/account/delete', does: 'Delete for good' }))}`));

export const invitePage = (place: Place, project: Project, token: string, isMember: boolean): string => {
  const { person } = place;
  const path = `/invite/${token}`;
  return page('plain', `Join ${project.name}`, place, beside(isMember ? html`<h1>You are in ${project.name}</h1>
<p>This invite is for someone else, and still works. Send them the address of this page.</p><p style="margin-top:1.5rem"><a class="button" href="${home(project)}">Open ${project.name}</a></p>` : html`<h1>Join ${project.name}</h1>
<p>You can read every conversation in it. The others see your name and email address.</p>
${person
    ? html`<form class="stack" method="post" action="${path}"><button>Join as ${person.email || person.name}</button></form>`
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

const megabytes = (bytes: number) => (bytes > 0 && bytes < 1_000_000 ? 'Less than 1' : Math.round(bytes / 1_000_000).toLocaleString('en'));

export function settingsPage(place: Place, project: Project, { person, role, limits, invite, keys, newKeys, members, bytes }: Settings): string {
  const at = `${home(project)}/settings`;
  const isOwner = role === 'owner';
  const fresh = (Object.entries(newKeys) as [KeyKind, string][]).map(([kind, key]) => html`<p>New key to ${KIND_NAMES[kind].toLowerCase()}. Copy it now, as it is not shown again.</p>${copyable(key, 'key')}`);

  const keyList = html`${fresh}<div class="scroll"><table class="cards"><thead><tr><th>Key</th><th>For</th><th>Created by</th><th>Last used</th><th><span class="sr">Actions</span></th></tr></thead><tbody>
${keys.map(({ id, kind, prefix, by, lastUsedAt }) => html`<tr><td class="nowrap"><code>${prefix}…</code></td><td>${KIND_NAMES[kind]}</td><td><span class="narrow">Created by </span>${by}</td><td><span class="narrow">Last used: </span>${lastUsedAt ? ago(lastUsedAt) : html`<span class="soft">never</span>`}</td>
<td class="act">${sure({ id: `revoke-${id}`, name: 'Revoke', text: kind === 'send' ? 'Agents that use this key can no longer send traces.' : 'Checks that use this key stop working.', action: `${at}/keys/${id}/revoke`, does: 'Revoke key' })}</td></tr>`)}
</tbody></table></div>
<form class="row" method="post" action="${at}/keys"><label>New key <select name="kind"><option value="send">Send traces</option><option value="check">Run checks</option></select></label><button class="outline">Create key</button></form>`;

  const actions = (member: Member): Html | false => {
    const isMe = member.id === person.id;
    if (!isOwner && !isMe) return false;
    // The last owner stays, and can only delete the project.
    if (isMe && isOwner && members.filter(({ role }) => role === 'owner').length === 1) return false;
    const path = `${at}/members/${member.id}`;
    return html`${isOwner && !isMe && member.role === 'member' && sure({ id: `owner-${member.id}`, name: 'Make owner', text: `${member.name} will be able to remove people and delete the project.`, action: `${path}/owner`, does: 'Make owner' })}
${sure({ id: `remove-${member.id}`, name: isMe ? 'Leave' : 'Remove', text: `${isMe ? 'You lose' : `${member.name} loses`} access, and the keys ${isMe ? 'you' : 'they'} created stop working.`, action: `${path}/remove`, does: isMe ? 'Leave project' : 'Remove' })}`;
  };
  const memberList = html`<div class="scroll"><table class="cards"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th><span class="sr">Actions</span></th></tr></thead><tbody>
${members.map((member) => html`<tr><td>${member.name}</td><td class="any">${member.email || html`<span class="soft">private</span>`}${!member.emailVerified && member.email && html` <span class="wrong small nowrap">not verified</span>`}</td><td>${member.role}</td><td class="act">${actions(member)}</td></tr>`)}
</tbody></table></div>
${invite ? html`<p style="margin-top:1rem">Send this to one person. It works once, for ${limits.inviteDays} days.</p>${copyable(invite, 'invite')}` : isOwner && html`<form class="row" method="post" action="${at}/invites"><button class="outline">Invite someone</button></form>`}`;

  return page('copy', `Settings of ${project.name}`, { ...place, here: 'settings' }, main(html`<h1>Settings</h1>
${set('keys', 'Keys', html`<p>Your agent sends traces with one, and cannot read anything with it. Your CI runs checks with the other.</p>`, keyList)}
${set('people', 'People', html`<p>Everyone here can read every conversation.</p>`, memberList)}
${set('storage', 'Storage', html`<p>Conversations are deleted after ${limits.keepDays} days.</p>`, html`<p>${megabytes(bytes)} of ${megabytes(limits.bytes)} MB</p>`)}
${isOwner && set('name', 'Project name', undefined, html`<form class="row" method="post" action="${at}/name"><input name="name" aria-labelledby="name-title" value="${project.name}" maxlength="60" required autocomplete="off"><button class="outline">Rename</button></form>`)}
${isOwner && set('delete', 'Delete project', html`<p>Also deletes every conversation in it. This cannot be undone.</p>`, html`<form class="row" method="post" action="${at}/delete"><label>Type “${project.name}” to confirm <input name="name" required autocomplete="off"></label><button class="danger">Delete for good</button></form>`)}`));
}
