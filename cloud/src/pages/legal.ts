/*
 * Written to fit what the product does, not by a lawyer: one has to read both
 * before anyone pays. Add the postal address of the company once it has one.
 * Change the date with the text. What is said here about storage has to stay true:
 * change it together with `limits.ts` and the way it is hosted.
 */
import { html, main, page } from './html.js';

/**
 * Who runs the service: the company's name as the ABN register has it. It is
 * becoming Westringia Pty Ltd. Change it here once the register shows that.
 */
export const OPERATOR = 'A.C.N. 690 040 889 Pty Ltd (ABN 99 690 040 889)';
export const CONTACT = 'hello@westringia.com';
export const GOVERNING_LAW = 'New South Wales, Australia';
/** Where the database and the servers are, as Google Cloud names it. */
export const REGION = 'the United States (us-central1)';
/** How long Google Cloud keeps the log of requests, and backups of the database. */
export const LOG_RETENTION = '30';
export const BACKUP_RETENTION = '7';
export const LAST_CHANGED = '1 January 2027';

const STYLE = `main { max-width: 50rem; } main h2 { margin: 2.25rem 0 .5rem; } main li { margin-bottom: .4rem; max-width: 60ch; } main ul { padding-left: 1.2rem; }`;

export function termsPage(): string {
  return page('plain', 'Terms', { style: STYLE }, main(html`<h1>Terms</h1>
<p class="soft">Last changed ${LAST_CHANGED}</p>
<p>These are the terms for wrongturn cloud, the hosted service. ${OPERATOR}, a company in New South Wales, Australia, runs it. By using it you agree to them. If you use it for a company, you agree for the company and confirm that you may.</p>
<p>The wrongturn library is open source and has its own MIT license. These terms do not change that.</p>
<h2>It is a beta</h2>
<p>The service is free while it is in beta. It can change, lose data, be down, or end. There is no promise about availability, and no support agreement. Keep your own copy of conversations that matter.</p>
<p>If the service ends, we will say so on this site, and give you time to take your data with you where we can.</p>
<h2>Your data is yours</h2>
<p>You keep every right to what you send. You let us store it, process it and show it to the people you choose, only as far as running the service needs.</p>
<p>You are responsible for what is in your traces. Send personal data, or other people’s text, only if you are allowed to. Do not send health records, payment card numbers, passwords or other data that needs special protection.</p>
<h2>What is not allowed</h2>
<ul>
<li>Breaking the law, or anyone’s rights, with what you send or publish.</li>
<li>Trying to get at other people’s data, or getting around limits.</li>
<li>Overloading the service, or using it to store things that are not traces of agents.</li>
<li>Publishing malware, or content that is meant to harass or deceive people.</li>
</ul>
<p>We can remove content, or close an account that does this. Where we can, we tell you first and say why.</p>
<h2>If something here should be taken down</h2>
<p>Write to ${CONTACT} with the link, what is wrong with it, and how we can reach you. If it is about copyright, say which work is yours. We look at every request and remove what has to go. If your content was removed and you think that was a mistake, write to the same address.</p>
<h2>Limits and deletion</h2>
<p>Traces, and what was said about them, are deleted after 90 days. There are limits on storage, projects and requests, shown in the settings of a project or in the answer when you reach one. You can delete a day, a project or your account at any time.</p>
<h2>No guarantees</h2>
<p>The service is provided as it is, without warranties of any kind, as far as the law allows. As far as the law allows, ${OPERATOR} is not liable for indirect damage, lost profit or lost data that comes from using it or not being able to use it. Nothing here limits liability that the law does not let us limit.</p>
<h2>Changes, and which law applies</h2>
<p>We can change these terms. We change the date at the top, and announce changes that matter on this site before they apply. If you do not agree, stop using the service and delete your account.</p>
<p>The law of ${GOVERNING_LAW} applies. If you are a consumer, you keep the protection of the law where you live.</p>
<h2>Contact</h2>
<p>${OPERATOR}, ${CONTACT}</p>`));
}

export function privacyPage(): string {
  return page('plain', 'Privacy', { style: STYLE }, main(html`<h1>Privacy</h1>
<p class="soft">Last changed ${LAST_CHANGED}</p>
<p>What wrongturn cloud stores, why, where, and how to get rid of it. ${OPERATOR}, a company in New South Wales, Australia, is responsible for it.</p>
<h2>What is stored</h2>
<ul>
<li><b>Your account.</b> Your name, email address and an id, as Google or GitHub gives them when you sign in. We never see your password.</li>
<li><b>Your sessions.</b> When you signed in, so that you stay signed in for 30 days and can end it.</li>
<li><b>Projects.</b> Their names, members and invites. API keys are stored only as a hash, with the first characters so that you recognise them.</li>
<li><b>Traces.</b> What the users of your agent wrote, what it answered, and what its tools were sent and returned.</li>
<li><b>Reports.</b> What your rules and judges said about those conversations, with the reasons, when you send them with <code>wrongturn check --report</code>.</li>
<li><b>A log.</b> Requests, with the network address they came from, to keep the service working, and find misuse.</li>
</ul>
<h2>What it is used for</h2>
<p>To run the service: to let you in, show traces to the people who may see them, and stop misuse. In terms of European law, that is performing our agreement with you, and our legitimate interest in keeping the service safe. We do not sell data, show ads, or train models on your traces. No model reads them here: judges run where you start them. There are no analytics cookies or scripts, and nobody else’s tracking.</p>
<h2>Who can see it</h2>
<p>Members of a project see all its conversations, and each other’s name and email address. Nobody else does.</p>
<p>We look into your traces only when you ask us to, when the law demands it, or when it is needed to stop harm or repair the service.</p>
<h2>Who processes it for us</h2>
<ul>
<li><b>Google Cloud</b> runs the servers and the database, in ${REGION}.</li>
<li><b>Firebase Authentication</b>, also from Google, signs you in. It keeps your name, email address, picture and the id of your Google or GitHub account, and may process them in other countries, including the United States.</li>
</ul>
<p>When you sign in with Google or GitHub, their own privacy terms apply to that part.</p>
<h2>Cookies</h2>
<p>One, to keep you signed in. After you make a project or a key, another holds the new keys for up to five minutes, to show them to you. While you sign in, Google’s code runs on that one page and may set its own on its own address.</p>
<h2>How long</h2>
<ul>
<li>Traces and reports: 90 days, or until you delete them.</li>
<li>Your account and projects: until you delete them. Deleting your account also deletes it at Firebase, the keys you made, and projects nobody else is in.</li>
<li>The log: ${LOG_RETENTION} days. Backups: ${BACKUP_RETENTION} days, so something you delete is in them that much longer.</li>
</ul>
<h2>If you appear in someone’s conversation</h2>
<p>A company that checks its agent here decides what is in its traces, and we store them on its behalf. Ask that company first. If you cannot reach it, write to ${CONTACT}.</p>
<h2>Your rights</h2>
<p>You can delete days, projects and your account yourself. For a copy of your data, a correction, or an objection, write to ${CONTACT}. Depending on where you live, you can also complain to your data protection authority.</p>
<h2>Changes</h2>
<p>We change the date at the top, and announce changes that matter on this site before they apply.</p>`));
}
