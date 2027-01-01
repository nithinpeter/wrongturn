/** One conversation, as it went: what was asked, what the agent did, what it answered. */
import type { CaseResult, Conversation, PathStop } from 'wrongturn/spans';

import type { Project } from '../store.js';
import { type Day, titleOf } from '../traces.js';
import { duration, shortDay } from './dashboard.js';
import { copyable, home, html, type Html, main, page, type Place, plural } from './html.js';

/** Of one input or answer of a tool. */
const MOST_TEXT = 50_000;

const STYLE = `
main { max-width: 62rem; }
.facts { color: var(--soft); display: flex; flex-wrap: wrap; gap: .2rem 1.5rem; margin: 0 0 2rem; }
.broke { border-left: 4px solid var(--wrong); padding: .1rem 0 .1rem 1rem; margin: 0 0 2rem; }
.broke p { margin: .35rem 0; max-width: 75ch; overflow-wrap: anywhere; }
.turn { border-top: 1px solid var(--line); padding: 1.5rem 0 .5rem; }
.said { white-space: pre-wrap; overflow-wrap: anywhere; max-width: 70ch; margin: 0 0 1.25rem; }
.who { color: var(--soft); font-size: .875rem; margin: 0 0 .15rem; }
.asked { background: var(--raised); border-radius: 4px; padding: .7rem 1rem; width: fit-content; max-width: 70ch; }
/* The path: a line with a stop for each call. */
.path { list-style: none; margin: 0 0 1.25rem; padding: 0; }
.path li { position: relative; padding: 0 0 .5rem 1.6rem; }
.path li::before { content: ''; position: absolute; left: .32rem; top: 1rem; bottom: -.6rem; border-left: 2px solid var(--line); }
.path li:last-child::before { display: none; }
.path li::after { content: ''; position: absolute; left: 0; top: .42rem; width: .75rem; height: .75rem; border: 2px solid var(--soft); border-radius: 50%; background: var(--paper); }
.path li.failed::after { border-color: var(--wrong); background: var(--wrong); }
.path summary { font-weight: 400; overflow-wrap: anywhere; }
.path summary code { font-weight: 600; }
.path details > div { padding: .5rem 0 .75rem; }
.path pre { background: var(--raised); border-radius: 4px; padding: .7rem .9rem; margin: .2rem 0 .8rem; max-height: 24rem; overflow: auto; }
`;

const textOf = (value: unknown) => {
  const text = typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? '');
  return text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT)}\n… and ${(text.length - MOST_TEXT).toLocaleString('en')} characters more` : text;
};
const inShort = (value: unknown) => {
  const text = value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 90 ? `${text.slice(0, 89)}…` : text;
};

const stop = ({ name, input, output, error, durationMs }: PathStop): Html => html`<li${error !== undefined && html` class="failed"`}><details><summary><code>${name}</code> <span class="soft">${inShort(input)}</span>${error !== undefined && html` <span class="wrong">failed</span>`}</summary><div>
<p class="who">Sent</p><pre tabindex="0">${textOf(input ?? 'nothing')}</pre>
${error !== undefined ? html`<p class="who">Error</p><pre tabindex="0">${textOf(error)}</pre>` : html`<p class="who">Returned</p><pre tabindex="0">${output === undefined ? 'The trace does not say.' : textOf(output)}</pre>`}
${durationMs !== undefined && html`<p class="who">${duration(durationMs)}</p>`}</div></details></li>`;

export interface Shown {
  agent: string;
  day: string;
  one: CaseResult;
  reports: Day['reports'];
  link: string;
}

export function conversationPage(place: Place, project: Project, { agent, day, one, reports, link }: Shown): string {
  const [run] = one.runs;
  const turns = ((run?.output ?? {}) as Partial<Conversation>).turns ?? [];
  const calls = run?.trace?.calls ?? [];
  const usage = run?.trace?.usage;
  const report = reports.find((found) => found.agent === agent);
  const broke = (report?.rules ?? []).flatMap(({ name, broken }) => broken.filter(({ traceId }) => traceId === one.traceId).map(({ reason }) => ({ name, reason })));
  if (run?.error !== undefined && broke.length === 0) broke.push({ name: 'Ran without an error', reason: run.error });
  const several = turns.filter(({ asked }) => asked).length > 1;

  let before = 0;
  const shown = turns.map(({ asked, step, text }, index) => {
    // Calls after the last answer belong to the last message too.
    const mine = calls.filter((call) => call.step > before && (call.step <= step || index === turns.length - 1));
    before = step;
    return html`<section class="turn">
${asked && html`<p class="who">User</p><div class="said asked">${asked}</div>`}
${mine.length > 0 && html`<ol class="path" aria-label="What it did">${mine.map(stop)}</ol>`}
<p class="who">${agent}</p><div class="said">${text || html`<span class="soft">No reply.</span>`}</div></section>`;
  });

  return page('copy', titleOf(one), { ...place, here: shortDay(day), style: STYLE }, main(html`<h1>${titleOf(one)}</h1>
<p class="facts"><span>${agent}</span><a href="${home(project)}/day/${day}">${shortDay(day)}</a><span>${plural(calls.length, 'tool call')}</span><span>${duration(run?.durationMs ?? 0)}</span>${run?.trace?.modelId && html`<span>${run.trace.modelId}</span>`}${usage && usage.inputTokens + usage.outputTokens > 0 && html`<span>${(usage.inputTokens + usage.outputTokens).toLocaleString('en')} tokens</span>`}</p>
${broke.length > 0 ? html`<div class="broke">${broke.map(({ name, reason }) => html`<p><b class="wrong">✗ ${name}</b><br>${reason}</p>`)}</div>` : html`<p class="soft">${report ? '✓ It broke no rule.' : 'Not checked yet.'}</p>`}
${shown}
<section class="turn"><h2>Make it a case</h2><p>So that it cannot go wrong again without you noticing. In your repository, with your key to run checks:</p>
${copyable(`npx wrongturn add-case ${link}${several ? ' --turn 1' : ''}`, 'command')}
<p class="soft small">${several ? 'A case is one message, so say which with --turn. ' : ''}It adds the message to your golden dataset. You write what the answer should have been.</p></section>`));
}
